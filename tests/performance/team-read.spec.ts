import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { type APIRequestContext, type APIResponse, expect, test } from "@playwright/test";
import { pool } from "../../src/lib/db.ts";
import { removeMember } from "../../src/lib/teams.ts";
import { assertLatencyTarget, percentile } from "./latency-metrics.ts";
import { documentFixture, teamFixture } from "./team-read-fixture.ts";

type Row = {
  size: string;
  concurrency: number;
  sample: number;
  warmup: boolean;
  elapsedMs: number;
  calls: { elapsedMs: number; decodedBytes: number }[];
};
test("verified synthetic team accounts read small and large document bodies", async ({
  playwright,
}) => {
  assertLatencyTarget(process.env);
  pool.options.application_name = "ghostmanual-team-read-probe";
  pool.options.statement_timeout = 5000;
  const rows: Row[] = [];
  const fixtures: {
    size: string;
    blocks: number;
    originalBytes: number;
    xmlBytes: number;
    characters: number;
  }[] = [];
  let completed = false,
    cleanupVerified = false,
    memberRevoked401 = false;
  let failure: Error | undefined;
  let connectionsClosed = false;
  let phase = "preflight_query";
  let failureStage: string | null = null;
  let preflightPassed = false;
  let fixtureSetupStarted = false;
  let setup: Awaited<ReturnType<typeof teamFixture>> | undefined;
  try {
    const migrations = await pool.query<{ n: number; last: string }>(
      "SELECT count(*)::int AS n,max(name) AS last FROM schema_migrations",
    );
    phase = "preflight_schema";
    expect(migrations.rows[0]?.n).toBe(13);
    expect(migrations.rows[0]?.last.startsWith("013_")).toBe(true);
    preflightPassed = true;
    phase = "fixture_setup";
    fixtureSetupStarted = true;
    setup = await teamFixture(playwright.request);
    expect(setup.contexts.map((ctx) => ctx.teamRole)).toEqual(["admin", "member", "member"]);
    expect(new Set(setup.contexts.map((ctx) => ctx.userId)).size).toBe(3);
    const primary = setup.clients[0],
      memberClient = setup.clients[2];
    if (!primary || !memberClient || setup.clients.length !== 3)
      throw new Error("Expected three HTTP contexts");
    const documents: Awaited<ReturnType<typeof documentFixture>>[] = [];
    for (const [size, blocks] of [
      ["small", 10],
      ["large", 2000],
    ] as const) {
      const document = await documentFixture(primary, size, blocks);
      documents.push(document);
      fixtures.push({
        size,
        blocks,
        originalBytes: document.bytes,
        xmlBytes: document.xmlBytes,
        characters: document.characters,
      });
    }
    async function read(client: APIRequestContext, document: (typeof documents)[number]) {
      const started = performance.now();
      let response: APIResponse | undefined;
      try {
        response = await client.get("/api/sources/" + document.id + "/revisions/1/document");
        if (response.status() !== 200) throw new Error("Unexpected HTTP status");
        const bytes = await response.body();
        const data = JSON.parse(bytes.toString()) as { snapshot?: { blocks?: { text: string }[] } };
        const blocks = data.snapshot?.blocks;
        if (
          !blocks ||
          blocks.length !== document.blocks ||
          !blocks.every((block, i) => block.text === document.texts[i])
        )
          throw new Error("Synthetic content mismatch");
        return { elapsedMs: performance.now() - started, decodedBytes: bytes.length };
      } catch {
        throw new Error("Synthetic body read failed");
      } finally {
        await response?.dispose();
      }
    }
    phase = "http_measurement";
    for (const document of documents) {
      for (const concurrency of [1, 3]) {
        for (let sample = 0; sample <= 30; sample++) {
          const started = performance.now();
          const results = await Promise.allSettled(
            setup.clients.slice(0, concurrency).map((client) => read(client, document)),
          );
          const calls = results.map((result) => {
            if (result.status !== "fulfilled") throw new Error("Scoped HTTP batch failed");
            return result.value;
          });
          rows.push({
            size: document.label,
            concurrency,
            sample,
            warmup: sample === 0,
            elapsedMs: performance.now() - started,
            calls,
          });
        }
      }
    }
    phase = "permission_revocation";
    const admin = setup.contexts[0],
      removed = setup.contexts[2],
      document = documents[1];
    if (!admin || !removed?.userId || !document) throw new Error("Expected team fixture");
    await removeMember(admin, setup.teamId, removed.userId);
    const blocked = await memberClient.get("/api/sources/" + document.id + "/revisions/1/document");
    memberRevoked401 = blocked.status() === 401;
    await blocked.dispose();
    expect(memberRevoked401).toBe(true);
    await read(primary, document);
    expect(rows.length).toBe(124);
    completed = true;
  } catch {
    completed = false;
    failureStage = phase;
    failure = new Error("Synthetic team measurement failed: " + phase);
  } finally {
    try {
      if (setup) {
        await setup.cleanup();
        cleanupVerified = true;
      } else if (!fixtureSetupStarted) {
        cleanupVerified = true;
      }
    } catch {
      completed = false;
      failureStage ??= "fixture_cleanup";
      failure ??= new Error("Synthetic cleanup failed");
    } finally {
      try {
        await pool.end();
        connectionsClosed = true;
      } catch {
        completed = false;
        failureStage ??= "connection_cleanup";
        failure ??= new Error("Synthetic connection cleanup failed");
      }
      const summary = ["small", "large"].flatMap((size) =>
        [1, 3].map((concurrency) => {
          const samples = rows.filter(
            (row) => !row.warmup && row.size === size && row.concurrency === concurrency,
          );
          return {
            size,
            concurrency,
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
        }),
      );
      const files = [
        "tests/performance/team-read.spec.ts",
        "tests/performance/team-read-fixture.ts",
        "tests/performance/team-read.config.ts",
        "tests/performance/playwright.config.ts",
        "tests/fixtures/documents/native/build.ts",
        "tests/integration/mail-helper.ts",
      ];
      const harnessHashes = Object.fromEntries(
        await Promise.all(
          files.map(async (path) => [
            path,
            createHash("sha256")
              .update(await readFile(path))
              .digest("hex"),
          ]),
        ),
      );
      await writeFile(
        "team-read.json",
        JSON.stringify(
          {
            schema: 1,
            completed: completed && cleanupVerified && connectionsClosed,
            connectionsClosed,
            cleanupVerified,
            failureStage,
            preflightPassed,
            fixtureSetupStarted,
            memberRevoked401,
            commit: process.env["GITHUB_SHA"],
            run: process.env["GITHUB_RUN_ID"],
            node: process.version,
            cpuCount: cpus().length,
            cpuModel: cpus()[0]?.model,
            harnessHashes,
            fixtures,
            rows,
            summary,
            scope:
              "Three independently signed-up, verified, invited synthetic team accounts; actual HTTP document body GET",
            boundary:
              "Batch start to all response bodies decoded/content checked; account setup/upload/parser excluded",
            excluded: [
              "browser rendering",
              "real people",
              "production resources/network",
              "OCR",
              "5MiB boundary",
              "other formats",
              "all service load",
            ],
            sampling:
              "1warmup+30 measured batches/group;3 calls share one batch;fixed size/concurrency order",
          },
          null,
          2,
        ),
      );
    }
  }
  if (failure) throw failure;
});
