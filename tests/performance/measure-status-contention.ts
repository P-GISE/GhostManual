import { setTimeout } from "node:timers/promises";
import pg from "pg";
import { pool } from "../../src/lib/db.ts";
import { getDocumentStatus } from "../../src/lib/document-status.ts";
import { createFileSource, fileContent } from "../../src/lib/file-sources.ts";
import { createWorkspace, requireSession } from "../../src/lib/session.ts";
import { assertLatencyTarget } from "./latency-metrics.ts";

import { type StatusProbeRow, writeStatusReport } from "./status-contention-report.ts";

assertLatencyTarget(process.env);
pool.options.application_name = "ghostmanual-status-probe";
pool.options.statement_timeout = 5000;
const connection = {
  connectionString: process.env["DATABASE_URL"],
  connectionTimeoutMillis: 5000,
  statement_timeout: 5000,
  query_timeout: 5000,
};
const holder = new pg.Client({ ...connection, application_name: "ghostmanual-status-holder" });
const observer = new pg.Client({ ...connection, application_name: "ghostmanual-status-observer" });
const rows: StatusProbeRow[] = [];
const faultRequested = process.env["GHOSTMANUAL_STATUS_FAULT"] === "after_lock";
let completed = false;
let faultInjected = false;
let phase = "connect";
let failureStage: string | null = null;
let errorName: string | null = null;
let cleanupVerified = false;
let injectedReads = 0;
let injectedReadsSettled = 0;
let injectedReadsSucceeded = 0;
let workspaceId: string | undefined;
let pendingDownload409 = false;
async function cleanupFixture() {
  if (!workspaceId) return;
  await holder.query("ROLLBACK");
  await holder.query("DELETE FROM workspaces WHERE id=$1", [workspaceId]);
  const remaining = await holder.query<{ n: number }>(
    "SELECT ((SELECT count(*) FROM workspaces WHERE id=$1)+(SELECT count(*) FROM sources WHERE workspace_id=$1)+(SELECT count(*) FROM document_jobs WHERE workspace_id=$1))::int AS n",
    [workspaceId],
  );
  if (remaining.rows[0]?.n !== 0) throw new Error("Fixture cleanup incomplete");
  cleanupVerified = true;
  workspaceId = undefined;
}
async function run() {
  await holder.connect();
  await observer.connect();
  const holderPid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]
    ?.pid;
  if (!holderPid) throw new Error("Expected holder backend");
  phase = "create_fixture";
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
          phase = condition === "held200ms" ? "observe_lock" : "read_no_external_holder";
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
            if (faultRequested && concurrency === 3 && sample === 0) {
              faultInjected = true;
              injectedReads = reads.length;
              phase = "injected_after_lock";
              throw new Error("Controlled probe fault");
            }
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
          const finished = await settled;
          if (faultInjected) {
            injectedReadsSettled = finished.length;
            injectedReadsSucceeded = finished.filter(
              (result) => result.status === "fulfilled",
            ).length;
          }
        }
      }
    }
  }
  if (rows.length !== 124) throw new Error("Expected124 raw batch rows");
  phase = "cleanup";
  await cleanupFixture();
  completed = true;
}
try {
  await run();
} catch (error) {
  process.exitCode = 1;
  failureStage = phase;
  errorName = error instanceof Error ? error.name : "unknown";
  console.error("Status contention probe failed:", failureStage, errorName);
} finally {
  if (workspaceId) {
    try {
      await cleanupFixture();
    } catch {
      process.exitCode = 1;
      completed = false;
      failureStage = "cleanup_after_failure";
    }
  }
  const closed = await Promise.allSettled([pool.end(), holder.end(), observer.end()]);
  if (closed.some((result) => result.status === "rejected")) {
    process.exitCode = 1;
    completed = false;
  }
  const connectionsClosed = closed.every((result) => result.status === "fulfilled");
  await writeStatusReport({
    completed,
    pendingDownload409,
    rows,
    faultRequested,
    faultInjected,
    failureStage,
    errorName,
    cleanupVerified,
    connectionsClosed,
    injectedReads,
    injectedReadsSettled,
    injectedReadsSucceeded,
  });
}
