import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { type Browser, expect, test } from "@playwright/test";
import pg from "pg";
import { pool } from "../../src/lib/db.ts";
import { assertLatencyTarget, percentile } from "./latency-metrics.ts";
import { pollCase } from "./poll-case.ts";
import { monitorWindow } from "./poll-monitor.ts";
import { resourceReader } from "./poll-process.ts";
import { teamFixture } from "./team-read-fixture.ts";

test("independent browsers poll one team document with scoped resource observations", async ({
  playwright,
}) => {
  assertLatencyTarget(process.env);
  pool.options.application_name = "ghostmanual-poll-fixture";
  pool.options.statement_timeout = 5000;
  const connection = {
    connectionString: process.env["DATABASE_URL"],
    connectionTimeoutMillis: 5000,
    statement_timeout: 5000,
    query_timeout: 5000,
  };
  const holder = new pg.Client({ ...connection, application_name: "ghostmanual-poll-holder" });
  const observer = new pg.Client({ ...connection, application_name: "ghostmanual-poll-observer" });
  const browsers: Browser[] = [];
  let setup: Awaited<ReturnType<typeof teamFixture>> | undefined;
  let setupStarted = false,
    holderConnected = false,
    completed = false,
    cleanupVerified = false,
    browsersClosed = false,
    connectionsClosed = false;
  let phase = "preflight",
    failureStage: string | null = null,
    failure: Error | undefined;
  let resourceStep = "";
  let idle: Awaited<ReturnType<typeof monitorWindow>> | undefined;
  const cases: Awaited<ReturnType<typeof pollCase>>[] = [];
  try {
    const migrations = await pool.query<{ n: number; last: string }>(
      "SELECT count(*)::int AS n,max(name) AS last FROM schema_migrations",
    );
    expect(migrations.rows[0]?.n).toBe(13);
    expect(migrations.rows[0]?.last.startsWith("013_")).toBe(true);
    await holder.connect();
    holderConnected = true;
    await observer.connect();
    phase = "resource_preflight";
    const resources = await resourceReader((value) => {
      resourceStep = value;
    });
    await resources.read();
    setupStarted = true;
    setup = await teamFixture(playwright.request);
    expect(setup.browserTokens).toHaveLength(3);
    expect(new Set(setup.browserTokens).size).toBe(3);
    expect(setup.contexts.map((ctx) => ctx.teamRole)).toEqual(["admin", "member", "member"]);
    phase = "idle";
    idle = await monitorWindow(resources.read, observer, 30);
    for (const concurrency of [1, 3]) {
      phase = "case_" + concurrency;
      cases.push(
        await pollCase({
          concurrency,
          setup,
          browsers,
          launch: () => playwright.chromium.launch(),
          read: resources.read,
          holder,
          observer,
        }),
      );
    }
    completed = true;
  } catch {
    failureStage = phase;
    if (phase === "resource_preflight") failureStage += ":" + resourceStep;
    failure = new Error("Concurrent polling verification failed: " + failureStage);
  } finally {
    try {
      if (holderConnected) await holder.query("ROLLBACK");
    } catch {
      completed = false;
      failureStage ??= "rollback";
    }
    const closed = await Promise.allSettled(browsers.map((browser) => browser.close()));
    browsersClosed = closed.every((result) => result.status === "fulfilled");
    try {
      if (setup) {
        await setup.cleanup();
        cleanupVerified = true;
      } else if (!setupStarted) cleanupVerified = true;
    } catch {
      completed = false;
      failureStage ??= "fixture_cleanup";
    }
    const connections = await Promise.allSettled([pool.end(), holder.end(), observer.end()]);
    connectionsClosed = connections.every((result) => result.status === "fulfilled");
    const summaries = cases.map((entry) => {
      const calls = entry.requests.filter(
        (row) => row.phase === "steady" && row.category.endsWith("/status"),
      );
      const times = calls.map((row) => row.elapsedMs);
      return {
        concurrency: entry.concurrency,
        statusRequests: calls.length,
        allApiRequests: entry.requests.filter((row) => row.phase === "steady").length,
        statusRequestsPerSecond: calls.length / (entry.window.durationMs / 1000),
        p50Ms: times.length ? percentile(times, 0.5) : null,
        p95Ms: times.length ? percentile(times, 0.95) : null,
        peakAppRssBytes: Math.max(...entry.window.rows.map((row) => row.appRssBytes)),
        peakDbMemoryBytes: Math.max(...entry.window.rows.map((row) => row.dbMemoryBytes)),
        averageAppCpuCorePercent:
          entry.window.rows.reduce((sum, row) => sum + row.appCpuCorePercent, 0) /
          entry.window.rows.length,
        averageDbCpuCorePercent:
          entry.window.rows.reduce((sum, row) => sum + row.dbCpuCorePercent, 0) /
          entry.window.rows.length,
        naturalLockSamples: entry.window.rows.filter((row) => row.appLockWaiters > 0).length,
      };
    });
    const paths = [
      "tests/performance/poll-contention.spec.ts",
      "tests/performance/poll-contention.config.ts",
      "tests/performance/poll-process.ts",
      "tests/performance/poll-listener.ts",
      "tests/performance/poll-monitor.ts",
      "tests/performance/poll-browser.ts",
      "tests/performance/poll-case.ts",
      "tests/performance/team-read-fixture.ts",
      "src/lib/document-progress.ts",
    ];
    const harnessHashes = Object.fromEntries(
      await Promise.all(
        paths.map(async (path) => [
          path,
          createHash("sha256")
            .update(await readFile(path))
            .digest("hex"),
        ]),
      ),
    );
    const success = completed && cleanupVerified && connectionsClosed && browsersClosed;
    await writeFile(
      "poll-contention.json",
      JSON.stringify(
        {
          schema: 1,
          completed: success,
          cleanupVerified,
          connectionsClosed,
          browsersClosed,
          failureStage,
          resourceStep,
          fixtureSetupStarted: setupStarted,
          commit: process.env["GITHUB_SHA"],
          run: process.env["GITHUB_RUN_ID"],
          node: process.version,
          cpuCount: cpus().length,
          cpuModel: cpus()[0]?.model,
          harnessHashes,
          idle,
          cases,
          summaries,
          sampling:
            "idle30s; independent Chromium processes1 then3;5s warmup+one30s steady window each;NOT30 independent trials",
          resources:
            "app listener PID CPU/RSS;postgres CI container cgroup v2 CPU/memory.current including cache/kernel;CPU100%=onecore;browser/testdriver excluded;DB observer overhead included",
          lockScope:
            "natural1Hz samples can miss short waits;controlled5trials keep lock200ms AFTER first direct blocker observed;direct count is not all chained waiters",
          processing: "synthetic native job held processing;not real OCR throughput",
          excluded: [
            "production",
            "migration014",
            "whole-service capacity",
            "otherworkspaces",
            "long-term load",
          ],
        },
        null,
        2,
      ),
    );
    if (!success) failure ??= new Error("Concurrent polling cleanup incomplete");
  }
  if (failure) throw failure;
});
