import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import pg from "pg";
import { assertLatencyTarget } from "./latency-metrics.ts";

type ReportTest = { results: { error?: { message: string } }[] };
type ReportSpec = { tests: ReportTest[] };
type ReportSuite = { specs?: ReportSpec[]; suites?: ReportSuite[] };
function reportSpecs(suite: ReportSuite): ReportSpec[] {
  return [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(reportSpecs)];
}

assertLatencyTarget(process.env);
const db = new pg.Client({
  connectionString: process.env["DATABASE_URL"],
  connectionTimeoutMillis: 5000,
  statement_timeout: 5000,
  application_name: "ghostmanual-preflight-controller",
});
const cases: Record<string, unknown>[] = [];
let completed = false;
await db.connect();
try {
  const backup = (
    await db.query<{ name: string; applied_at: string }>(
      "SELECT name,applied_at::text AS applied_at FROM schema_migrations WHERE name LIKE '013_%'",
    )
  ).rows[0];
  if (!backup) throw new Error("Expected dedicated DB013");
  for (const fault of ["preflight_schema", "preflight_query"]) {
    let changed = false;
    try {
      if (fault === "preflight_schema")
        await db.query("DELETE FROM schema_migrations WHERE name=$1", [backup.name]);
      else await db.query("ALTER TABLE schema_migrations RENAME TO preflight_metadata_unavailable");
      changed = true;
      rmSync("team-read.json", { force: true });
      const child = spawnSync(
        "npx",
        [
          "playwright",
          "test",
          "--config",
          "tests/performance/team-read.config.ts",
          "--reporter=json",
        ],
        {
          env: process.env,
          encoding: "utf8",
          timeout: 60000,
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      assert.equal(child.status, 1, "Injected preflight must fail");
      assert(existsSync("team-read.json"), "Preflight failure report was not generated");
      const report = JSON.parse(readFileSync("team-read.json", "utf8"));
      assert.equal(report.commit, process.env["GITHUB_SHA"]);
      assert.equal(report.completed, false);
      assert.equal(report.failureStage, fault);
      assert.equal(report.preflightPassed, false);
      assert.equal(report.fixtureSetupStarted, false);
      assert.equal(report.connectionsClosed, true);
      assert.equal(report.cleanupVerified, true);
      assert.equal(report.rows.length, 0);
      assert(
        report.summary.every(
          (group: { samples: number; p50Ms: unknown; p95Ms: unknown }) =>
            group.samples === 0 && group.p50Ms === null && group.p95Ms === null,
        ),
      );
      const result = JSON.parse(child.stdout);
      assert.equal(result.stats.unexpected, 1);
      assert.equal(result.errors.length, 0);
      const suites: ReportSuite[] = result.suites;
      const tests = suites.flatMap(reportSpecs).flatMap((spec) => spec.tests);
      assert.equal(tests.length, 1);
      const only = tests[0];
      assert(only);
      assert(
        only.results.some((run) =>
          run.error?.message.includes("Synthetic team measurement failed: " + fault),
        ),
      );
      const connections = await db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND application_name='ghostmanual-team-read-probe'",
      );
      assert.equal(connections.rows[0]?.n, 0);
      const fixtures = await db.query<{ n: number }>(
        "SELECT ((SELECT count(*) FROM users)+(SELECT count(*) FROM workspaces)+(SELECT count(*) FROM sources)+(SELECT count(*) FROM document_jobs))::int AS n",
      );
      assert.equal(fixtures.rows[0]?.n, 0);
      copyFileSync("team-read.json", "team-read-" + fault + ".json");
      cases.push({
        fault,
        exitCode: child.status,
        reportGenerated: true,
        failureStage: report.failureStage,
        completed: report.completed,
        preflightPassed: report.preflightPassed,
        fixtureSetupStarted: report.fixtureSetupStarted,
        connectionsClosed: report.connectionsClosed,
        cleanupVerified: report.cleanupVerified,
        rows: report.rows.length,
        remainingConnections: connections.rows[0]?.n,
        remainingFixtures: fixtures.rows[0]?.n,
      });
    } finally {
      if (changed) {
        if (fault === "preflight_schema")
          await db.query("INSERT INTO schema_migrations(name,applied_at) VALUES($1,$2)", [
            backup.name,
            backup.applied_at,
          ]);
        else
          await db.query("ALTER TABLE preflight_metadata_unavailable RENAME TO schema_migrations");
      }
    }
  }
  const restored = await db.query<{ n: number; last: string }>(
    "SELECT count(*)::int AS n,max(name) AS last FROM schema_migrations",
  );
  assert.equal(restored.rows[0]?.n, 13);
  assert(restored.rows[0]?.last.startsWith("013_"));
  const exact = await db.query<{ stamp: string }>(
    "SELECT applied_at::text AS stamp FROM schema_migrations WHERE name=$1",
    [backup.name],
  );
  assert.equal(exact.rows[0]?.stamp, backup.applied_at);
  completed = true;
} finally {
  await db.end();
  writeFileSync(
    "preflight-faults.json",
    JSON.stringify(
      {
        schema: 1,
        completed,
        commit: process.env["GITHUB_SHA"],
        run: process.env["GITHUB_RUN_ID"],
        harnessHashes: Object.fromEntries(
          ["tests/performance/verify-team-preflight.ts", "tests/performance/team-read.spec.ts"].map(
            (path) => [path, createHash("sha256").update(readFileSync(path)).digest("hex")],
          ),
        ),
        cases,
        scope: "Dedicated DB013 metadata fault injection only; no migration SQL applied",
      },
      null,
      2,
    ),
  );
}
