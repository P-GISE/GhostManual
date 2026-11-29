import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { setTimeout } from "node:timers/promises";
import pg from "pg";
import { pool } from "../../src/lib/db.ts";
import { getDocumentStatus } from "../../src/lib/document-status.ts";
import { createFileSource, fileContent } from "../../src/lib/file-sources.ts";
import { createWorkspace, requireSession } from "../../src/lib/session.ts";
import { assertLatencyTarget, percentile } from "./latency-metrics.ts";

assertLatencyTarget(process.env);
pool.options.application_name = "ghostmanual-status-probe";
pool.options.statement_timeout = 5000;
const connection = {
  connectionString: process.env["DATABASE_URL"],
  connectionTimeoutMillis: 5000,
  statement_timeout: 5000,
  query_timeout: 5000,
};
const holder = new pg.Client(connection);
const observer = new pg.Client(connection);
const rows: {
  sample: number;
  warmup: boolean;
  condition: string;
  concurrency: number;
  elapsedMs: number;
  callMs: number[];
  holderObservedMs: number | null;
  releaseToDoneMs: number | null;
  observationPolls: number;
  statusCount: number;
  lockWaitersObserved: number;
}[] = [];
let completed = false;
let workspaceId: string | undefined;
let pendingDownload409 = false;
async function run() {
  await holder.connect();
  await observer.connect();
  const holderPid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]
    ?.pid;
  if (!holderPid) throw new Error("Expected holder backend");
  const session = await createWorkspace();
  workspaceId = session.workspaceId;
  const ctx = await requireSession(session.token);
  const source = await createFileSource(ctx, {
    title: "합성 잠금 측정",
    fileName: "synthetic.csv",
    bytes: new TextEncoder().encode("name,value\nsynthetic,1"),
  });
  try {
    await fileContent(ctx, source.id, 1);
  } catch (error) {
    pendingDownload409 =
      typeof error === "object" &&
      error !== null &&
      "httpStatus" in error &&
      error.httpStatus === 409;
  }
  if (!pendingDownload409) throw new Error("Pending download must be blocked");
  for (const condition of ["no_external_holder", "held200ms"]) {
    for (const concurrency of [1, 3]) {
      for (let sample = 0; sample <= 30; sample++) {
        let reads: Promise<number>[] = [];
        let waiters = 0;
        let settled: Promise<PromiseSettledResult<number>[]> = Promise.resolve([]);
        let acquiredAt: number | null = null;
        let releasedAt: number | null = null;
        let observationPolls = 0;
        try {
          if (condition === "held200ms") {
            await holder.query("BEGIN");
            await holder.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE", [workspaceId]);
            acquiredAt = performance.now();
          }
          const started = performance.now();
          reads = Array.from({ length: concurrency }, async () => {
            const callStarted = performance.now();
            const status = await getDocumentStatus(ctx, source.id, 1);
            if (status.revisionId !== source.revisionId || status.status !== "queued")
              throw new Error("Unexpected scoped state");
            return performance.now() - callStarted;
          });
          settled = Promise.allSettled(reads);
          if (condition === "held200ms") {
            const until = performance.now() + 2000;
            while (!waiters && performance.now() < until) {
              observationPolls++;
              const result = await observer.query<{ n: number }>(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND application_name='ghostmanual-status-probe' AND wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid))",
                [holderPid],
              );
              waiters = result.rows[0]?.n ?? 0;
              if (!waiters) await setTimeout(10);
            }
            if (!waiters) throw new Error("Expected actual PostgreSQL Lock wait");
            await setTimeout(200);
            await holder.query("ROLLBACK");
            releasedAt = performance.now();
          }
          const results = await settled;
          if (results.some((result) => result.status === "rejected"))
            throw new Error("Scoped status request failed");
          const doneAt = performance.now();
          rows.push({
            sample,
            warmup: sample === 0,
            condition,
            concurrency,
            elapsedMs: doneAt - started,
            callMs: results.map((result) => {
              if (result.status !== "fulfilled") throw new Error("Expected successful read");
              return result.value;
            }),
            holderObservedMs:
              acquiredAt !== null && releasedAt !== null ? releasedAt - acquiredAt : null,
            releaseToDoneMs: releasedAt !== null ? doneAt - releasedAt : null,
            observationPolls,
            statusCount: results.length,
            lockWaitersObserved: waiters,
          });
        } finally {
          await holder.query("ROLLBACK");
          await settled;
        }
      }
    }
  }
  if (rows.length !== 124) throw new Error("Expected124 raw batch rows");
  await holder.query("DELETE FROM workspaces WHERE id=$1", [workspaceId]);
  workspaceId = undefined;
  completed = true;
}
try {
  await run();
} catch (error) {
  process.exitCode = 1;
  console.error("Status contention probe failed:", error instanceof Error ? error.name : "unknown");
} finally {
  if (workspaceId) {
    try {
      await holder.query("ROLLBACK");
      await holder.query("DELETE FROM workspaces WHERE id=$1", [workspaceId]);
    } catch {
      process.exitCode = 1;
      completed = false;
    }
  }
  const closed = await Promise.allSettled([pool.end(), holder.end(), observer.end()]);
  if (closed.some((result) => result.status === "rejected")) {
    process.exitCode = 1;
    completed = false;
  }
  const summary = ["no_external_holder", "held200ms"].flatMap((condition) =>
    [1, 3].map((concurrency) => {
      const samples = rows.filter(
        (row) => !row.warmup && row.condition === condition && row.concurrency === concurrency,
      );
      return {
        condition,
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
  const harnessHash = createHash("sha256")
    .update(await readFile("tests/performance/measure-status-contention.ts"))
    .digest("hex");
  await writeFile(
    "status-contention.json",
    JSON.stringify(
      {
        schema: 1,
        completed,
        commit: process.env["GITHUB_SHA"],
        run: process.env["GITHUB_RUN_ID"],
        node: process.version,
        cpuCount: cpus().length,
        cpuModel: cpus()[0]?.model,
        harnessHash,
        migrations: "001-013 only; dedicated ephemeral database",
        scope: "Direct getDocumentStatus DB function; one synthetic legacy owner workspace",
        boundary:
          "Batch start to all reads complete; includes pool acquisition/auth/query; held200ms starts after Lock is observed",
        excluded: [
          "HTTP",
          "browser",
          "three independent users",
          "OCR",
          "parser speed",
          "overview",
          "production",
        ],
        sampling:
          "1 warmup plus30 measured batches per group;3 concurrent requests remain one batch",
        lockObservation:
          "10ms retry interval until first direct holder blocker observed, max2000ms; not full waiter count or lock duration",
        pendingDownload409,
        rows,
        summary,
      },
      null,
      2,
    ),
  );
}
