import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { expect, it, vi } from "vitest";
import * as database from "../../src/lib/db.ts";
import { getOverview } from "../../src/lib/overview.ts";
import { lockAccountSession } from "../../src/lib/session.ts";
import type { SessionContext } from "../../src/lib/types.ts";
import { assertLatencyTarget, percentile } from "./latency-metrics.ts";
import { assertOverviewEmpty, overviewFixture } from "./overview-fixture.ts";
import { summarizeOverviewPlan } from "./overview-plan.ts";

type Statement = { category: string; sql: string; values: unknown[]; ms: number; rows: number };
type Sample = {
  variant: "baseline" | "candidate";
  payloadHash: string;
  profile: string;
  condition: string;
  sample: number;
  warmup: boolean;
  elapsedMs: number;
  jsonBytes: number;
  teams: number;
  works: number;
  statements: { category: string; sqlHash: string; ms: number; rows: number }[];
};
const categories = [
  "isolation",
  "timeout",
  "workspace_lock",
  "user_lock",
  "session_lock",
  "lead_policy",
  "spaces",
  "counts",
  "statistics",
  "works",
];
function category(sql: string) {
  if (sql.startsWith("SET TRANSACTION")) return "isolation";
  if (sql.startsWith("SET LOCAL")) return "timeout";
  if (sql.includes("FOR UPDATE")) return "workspace_lock";
  if (sql.includes("FROM users WHERE")) return "user_lock";
  if (sql.includes("FOR SHARE OF s")) return "session_lock";
  if (sql.includes("schema_migrations")) return "lead_policy";
  if (sql.includes("/* overview-spaces */")) return "spaces";
  if (sql.includes("count(*)::int AS all")) return "counts";
  if (sql.includes('AS "workCount"')) return "statistics";
  if (sql.includes('AS "openQuestions"')) return "works";
  throw new Error("Unexpected overview statement");
}
async function capture(
  ctx: SessionContext,
  params: URLSearchParams,
  reader: typeof getOverview = getOverview,
) {
  const statements: Statement[] = [];
  const original = database.transaction;
  const spy = vi.spyOn(database, "transaction").mockImplementation((work) =>
    original((client) =>
      work(
        new Proxy(client, {
          get(target, key) {
            if (key !== "query") return Reflect.get(target, key);
            return async (sql: string, values?: unknown[]) => {
              const start = performance.now();
              const result = await target.query(sql, values);
              statements.push({
                category: category(sql),
                sql,
                values: values ?? [],
                ms: performance.now() - start,
                rows: result.rowCount ?? 0,
              });
              return result;
            };
          },
        }),
      ),
    ),
  );
  try {
    const start = performance.now();
    const view = await reader(ctx, params);
    const elapsedMs = performance.now() - start;
    expect(statements.map((entry) => entry.category)).toEqual(categories);
    return { view, elapsedMs, statements };
  } finally {
    spy.mockRestore();
  }
}
async function plans(ctx: SessionContext, statements: Statement[]) {
  return database.transaction(async (db) => {
    await db.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    await db.query("SET LOCAL statement_timeout = '5s'");
    await lockAccountSession(db, ctx);
    const result = [];
    for (const statement of statements.slice(6)) {
      const explained = await db.query<{ "QUERY PLAN": unknown }>(
        "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + statement.sql,
        statement.values,
      );
      result.push({
        category: statement.category,
        sqlHash: createHash("sha256").update(statement.sql).digest("hex"),
        ...summarizeOverviewPlan(explained.rows[0]?.["QUERY PLAN"]),
      });
    }
    return result;
  });
}
const paired = process.env["GHOSTMANUAL_OVERVIEW_PAIRED"] === "true";
const provenance = [
  ...(paired ? ["src/lib/overview-measure-baseline.ts"] : []),
  "src/lib/overview.ts",
  "src/lib/db.ts",
  "src/lib/session.ts",
  "src/lib/team-lead.ts",
  "tests/performance/overview-probe.test.ts",
  "tests/performance/overview-fixture.ts",
  "tests/performance/overview-plan.ts",
  "tests/performance/latency-metrics.ts",
  "tests/performance/overview.config.ts",
  "tests/performance/setup-latency.ts",
];
it("measures authorized overview SQL without changing product queries", async () => {
  assertLatencyTarget(process.env);
  const rows: Sample[] = [];
  const explanations: {
    profile: string;
    condition: string;
    variant: "baseline" | "candidate";
    queries: Awaited<ReturnType<typeof plans>>;
  }[] = [];
  let fixture: Awaited<ReturnType<typeof overviewFixture>> | undefined;
  let completed = false;
  let cleanupVerified = false;
  let connectionsClosed = false;
  let phase = "preflight";
  let failureStage: string | null = null;
  let errorName: string | null = null;
  let failure: unknown;
  let migrationHash = "";
  try {
    database.pool.options.application_name = "ghostmanual-overview-probe";
    database.pool.options.statement_timeout = 5000;
    const names = (
      await database.pool.query<{ name: string }>(
        "SELECT name FROM schema_migrations ORDER BY name",
      )
    ).rows.map((row) => row.name);
    expect(names).toHaveLength(13);
    expect(names.every((name) => Number(name.slice(0, 3)) <= 13)).toBe(true);
    migrationHash = createHash("sha256").update(JSON.stringify(names)).digest("hex");
    await assertOverviewEmpty();
    const readers: { variant: "baseline" | "candidate"; read: typeof getOverview }[] = [
      { variant: "candidate", read: getOverview },
    ];
    if (paired) {
      const baselinePath = "../../src/lib/overview-measure-baseline.ts";
      const baseline: { getOverview: typeof getOverview } = await import(baselinePath);
      readers.unshift({ variant: "baseline", read: baseline.getOverview });
    }
    for (const [profile, teamCount, perTeam] of [
      ["small", 3, 12],
      ["paged", 25, 60],
    ] as const) {
      phase = "fixture_" + profile;
      fixture = await overviewFixture();
      const { actor, stranger } = fixture;
      const allowed = await fixture.addTeams(teamCount, true);
      const hidden = await fixture.addTeams(2, false);
      await fixture.seed(allowed, perTeam, allowed.at(-1) ?? null);
      await fixture.seed([actor.ctx.workspaceId], 12);
      await fixture.seed([...hidden, stranger.ctx.workspaceId], 12);
      if (process.env["GHOSTMANUAL_OVERVIEW_FAULT"] === "after_fixture") {
        phase = "injected_after_fixture";
        throw new Error("Injected overview fixture failure");
      }
      await database.pool.query(
        "ANALYZE workspaces,workspace_members,sources,source_revisions,manuals,manual_versions,revision_questions,users,sessions",
      );
      const first = await getOverview(actor.ctx);
      const expectedAll = teamCount * perTeam + 12;
      const counts = { all: expectedAll, todo: (expectedAll * 5) / 6, published: expectedAll / 3 };
      expect(first.counts).toEqual(counts);
      const firstTeam = first.teams[0];
      if (!firstTeam?.nextWorkCursor) throw new Error("Expected work page cursor");
      const cases = [
        { label: "first", params: {} },
        { label: "search", params: { query: "match" } },
        { label: "miss", params: { query: "no_such_synthetic_title" } },
        { label: "todo", params: { filter: "todo" } },
        { label: "published", params: { filter: "published" } },
        {
          label: "work_next",
          params: { workspaceId: firstTeam.id, afterWork: firstTeam.nextWorkCursor },
        },
        ...(first.nextTeamCursor
          ? [
              { label: "team_next", params: { afterTeam: first.nextTeamCursor } },
              { label: "late_search", params: { query: "late_only" } },
            ]
          : []),
      ];
      for (const condition of cases) {
        phase = profile + "_" + condition.label;
        const captured = new Map<string, Statement[]>();
        let expectedPayload: string | undefined;
        for (let sample = 0; sample <= 30; sample++) {
          for (const reader of sample % 2 ? [...readers].reverse() : readers) {
            const params = new URLSearchParams();
            for (const [key, value] of Object.entries(condition.params))
              if (value) params.set(key, value);
            const { view, elapsedMs, statements } = await capture(actor.ctx, params, reader.read);
            captured.set(reader.variant, statements);
            const payload = JSON.stringify(view);
            const payloadHash = createHash("sha256").update(payload).digest("hex");
            expectedPayload ??= payloadHash;
            expect(payloadHash, "Equivalent baseline/candidate response").toBe(expectedPayload);
            expect(view.counts).toEqual(counts);
            expect(view.teams.length).toBeLessThanOrEqual(20);
            expect(view.teams.every((team) => allowed.includes(team.id))).toBe(true);
            expect(view.teams.every((team) => !team.leadReady && !team.lead)).toBe(true);
            expect(view.personal?.id === actor.ctx.workspaceId || view.personal === null).toBe(
              true,
            );
            const groups = [...view.teams, ...(view.personal ? [view.personal] : [])];
            const works = groups.flatMap((team) => team.works);
            const expectedTeams =
              condition.label === "miss"
                ? 0
                : condition.label === "work_next" || condition.label === "late_search"
                  ? 1
                  : condition.label === "team_next"
                    ? 5
                    : Math.min(20, teamCount);
            const expectedWorks =
              condition.label === "miss"
                ? 0
                : condition.label === "work_next"
                  ? Math.min(10, perTeam - 10)
                  : condition.label === "late_search"
                    ? 1
                    : condition.label === "team_next"
                      ? 60
                      : condition.label === "search"
                        ? expectedTeams * Math.min(10, perTeam / 6) + 2
                        : condition.label === "published"
                          ? expectedTeams * Math.min(10, perTeam / 3) + 4
                          : expectedTeams * 10 + 10;
            expect(view.teams).toHaveLength(expectedTeams);
            expect(works).toHaveLength(expectedWorks);
            expect(groups.every((team) => team.works.length <= 10)).toBe(true);
            expect(view.personal?.works.every((work) => work.createdByName === null) ?? true).toBe(
              true,
            );
            const matching =
              condition.label === "search"
                ? perTeam / 6
                : condition.label === "todo"
                  ? (perTeam * 5) / 6
                  : condition.label === "published"
                    ? perTeam / 3
                    : perTeam;
            if (condition.label !== "miss" && condition.label !== "late_search")
              expect(
                view.teams.every(
                  (team) => team.workCount === perTeam && team.matchingCount === matching,
                ),
              ).toBe(true);
            if (condition.label === "miss") expect(works).toHaveLength(0);
            if (condition.label === "search")
              expect(works.every((work) => work.title.startsWith("MATCH"))).toBe(true);
            if (condition.label === "late_search") {
              expect(view.teams).toHaveLength(1);
              expect(view.teams[0]?.id === allowed.at(-1)).toBe(true);
              expect(works).toHaveLength(1);
            }
            if (condition.label === "team_next") {
              expect(view.teams).toHaveLength(5);
              expect(
                view.teams.every((team) => !first.teams.some((old) => old.id === team.id)),
              ).toBe(true);
            }
            if (condition.label === "work_next")
              expect(
                works.every((work) => !firstTeam.works.some((old) => old.id === work.id)),
              ).toBe(true);
            expect(statements[6]?.rows).toBeLessThanOrEqual(22);
            expect(statements[7]?.rows).toBe(1);
            expect(statements[8]?.rows).toBeLessThanOrEqual(21);
            expect(statements[9]?.rows).toBeLessThanOrEqual(231);
            rows.push({
              variant: reader.variant,
              payloadHash,
              profile,
              condition: condition.label,
              sample,
              warmup: sample === 0,
              elapsedMs,
              jsonBytes: Buffer.byteLength(payload),
              teams: view.teams.length,
              works: works.length,
              statements: statements.map(({ category, sql, ms, rows }) => ({
                category,
                sqlHash: createHash("sha256").update(sql).digest("hex"),
                ms,
                rows,
              })),
            });
          }
        }
        for (const reader of readers) {
          const statements = captured.get(reader.variant);
          if (!statements) throw new Error("Expected exact variant statements");
          const queries = await plans(actor.ctx, statements);
          explanations.push({
            profile,
            condition: condition.label,
            variant: reader.variant,
            queries,
          });
          if (
            reader.variant === "candidate" &&
            profile === "paged" &&
            condition.label === "first"
          ) {
            const revisions = await database.pool.query<{ n: number }>(
              "SELECT count(*)::int AS n FROM source_revisions",
            );
            const totalRevisions = revisions.rows[0]?.n;
            if (!totalRevisions) throw new Error("Expected seeded revisions");
            const fullScanVisits = queries
              .find((query) => query.category === "works")
              ?.nodes.filter(
                (node) => node.relation === "source_revisions" && node.type === "Seq Scan",
              )
              .reduce((sum, node) => sum + node.rowVisits + node.filteredVisits, 0);
            expect(fullScanVisits, "Bound repeated full revision scans").toBeDefined();
            expect(fullScanVisits).toBeLessThanOrEqual(totalRevisions * 2);
          }
        }
      }
      await fixture.cleanup();
      fixture = undefined;
      await assertOverviewEmpty();
    }
    completed = true;
  } catch (error) {
    failureStage = phase;
    errorName = error instanceof Error ? error.name : "Unknown";
    failure = error;
  } finally {
    try {
      if (fixture) await fixture.cleanup();
      await assertOverviewEmpty();
      const after = (
        await database.pool.query<{ name: string }>(
          "SELECT name FROM schema_migrations ORDER BY name",
        )
      ).rows.map((row) => row.name);
      expect(createHash("sha256").update(JSON.stringify(after)).digest("hex")).toBe(migrationHash);
      cleanupVerified = true;
    } catch (error) {
      if (!failure) {
        failure = error;
        failureStage = "cleanup";
        errorName = error instanceof Error ? error.name : "Unknown";
      }
    } finally {
      const closed = await Promise.allSettled([database.pool.end()]);
      connectionsClosed = closed.every((result) => result.status === "fulfilled");
      const sourceHashes = Object.fromEntries(
        await Promise.all(
          provenance.map(async (path) => [
            path,
            createHash("sha256")
              .update(await readFile(path))
              .digest("hex"),
          ]),
        ),
      );
      const groupKey = (row: Sample) =>
        (paired ? row.variant + "/" : "") + row.profile + "/" + row.condition;
      const summary = [...new Set(rows.map(groupKey))].map((key) => {
        const samples = rows.filter((row) => !row.warmup && groupKey(row) === key);
        return {
          key,
          samples: samples.length,
          p50Ms: samples.length
            ? percentile(
                samples.map((row) => row.elapsedMs),
                0.5,
              )
            : null,
          p95Ms: samples.length
            ? percentile(
                samples.map((row) => row.elapsedMs),
                0.95,
              )
            : null,
        };
      });
      await writeFile(
        "overview-probe.json",
        JSON.stringify(
          {
            schema: 1,
            paired,
            baselineCommit: process.env["GHOSTMANUAL_OVERVIEW_BASE_SHA"] ?? null,
            completed: completed && cleanupVerified && connectionsClosed,
            cleanupVerified,
            connectionsClosed,
            failureStage,
            errorName,
            commit: process.env["GITHUB_SHA"],
            run: process.env["GITHUB_RUN_ID"],
            node: process.version,
            cpuCount: cpus().length,
            cpuModel: cpus()[0]?.model,
            migrationHash,
            sourceHashes,
            rows,
            summary,
            explanations,
            boundary:
              "getOverview start to commit and JS return; includes pool, auth and trace overhead; no HTTP/browser",
            statements:
              "10 observed transaction-callback calls; BEGIN/COMMIT outside proxy excluded from per-statement list",
            sampling:
              "1 warmup plus30 samples per case; fixed small->paged/case order; paired variants alternate AB/BA each sample on one fixture; ANALYZE before each profile, EXPLAIN after each case",
            fixture:
              "Bulk SQL synthetic3x12/25x60 plus own12 and excluded data; not a creation-quota test",
            limits:
              "001-013 only; single account, no concurrent users/OCR/production/cold-cache claim; root buffers inclusive, node visits not unique sources",
          },
          null,
          2,
        ),
      );
    }
  }
  if (failure) throw failure;
  expect(cleanupVerified).toBe(true);
  expect(connectionsClosed).toBe(true);
}, 120000);
