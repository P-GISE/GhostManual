import { setTimeout as delay } from "node:timers/promises";
import type pg from "pg";
import { cpuPercent, type resourceReader } from "./poll-process.ts";

export async function appActivity(observer: pg.Client, holderPid = 0) {
  const result = await observer.query<{ active: number; locks: number; direct: number }>(
    "SELECT count(*) FILTER (WHERE state='active')::int AS active,count(*) FILTER (WHERE wait_event_type='Lock')::int AS locks,count(*) FILTER (WHERE wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid)))::int AS direct FROM pg_stat_activity WHERE datname=current_database() AND application_name='ghostmanual-poll-app'",
    [holderPid],
  );
  const row = result.rows[0];
  if (!row) throw new Error("Missing app activity counters");
  return row;
}
export async function monitorWindow(
  read: Awaited<ReturnType<typeof resourceReader>>["read"],
  observer: pg.Client,
  seconds: number,
) {
  const started = performance.now();
  let previous = await read();
  const initialOom = previous.dbOomKills;
  const rows = [];
  for (let sample = 1; sample <= seconds; sample++) {
    await delay(Math.max(0, started + sample * 1000 - performance.now()));
    const next = await read();
    const activity = await appActivity(observer);
    rows.push({
      sample,
      atMs: next.at - started,
      appCpuCorePercent: cpuPercent(previous.appCpuUs, next.appCpuUs, next.at - previous.at),
      dbCpuCorePercent: cpuPercent(previous.dbCpuUs, next.dbCpuUs, next.at - previous.at),
      appRssBytes: next.appRssBytes,
      dbMemoryBytes: next.dbMemoryBytes,
      dbOomKills: next.dbOomKills - initialOom,
      appActive: activity.active,
      appLockWaiters: activity.locks,
    });
    previous = next;
  }
  return { durationMs: performance.now() - started, rows };
}
export async function lockTrials(holder: pg.Client, observer: pg.Client, workspaceId: string) {
  const pid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid;
  if (!pid) throw new Error("Missing holder identity");
  const rows = [];
  for (let sample = 1; sample <= 5; sample++) {
    let observed = 0,
      allWaiters = 0,
      acquired = 0;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE", [workspaceId]);
      acquired = performance.now();
      const until = acquired + 3000;
      while (performance.now() < until) {
        const counters = await appActivity(observer, pid);
        observed = counters.direct;
        allWaiters = counters.locks;
        if (observed > 0) break;
        await delay(10);
      }
      if (!observed) throw new Error("Expected actual app Lock wait");
      const saw = performance.now();
      while (performance.now() - saw < 200) {
        await delay(Math.max(1, Math.ceil(200 - (performance.now() - saw))));
      }
      await holder.query("ROLLBACK");
      rows.push({
        sample,
        directWaiters: observed,
        allAppLockWaiters: allWaiters,
        acquireToObservedMs: saw - acquired,
        observedToRollbackMs: performance.now() - saw,
        totalHeldMs: performance.now() - acquired,
      });
      await delay(100);
    } finally {
      await holder.query("ROLLBACK");
    }
  }
  return rows;
}
