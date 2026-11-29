import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";

export function processCounters(stat: string, status: string, hz: number) {
  const end = stat.lastIndexOf(")");
  if (end < 0 || !Number.isFinite(hz) || hz <= 0) throw new Error("Invalid process counters");
  const fields = stat
    .slice(end + 2)
    .trim()
    .split(/\s+/);
  const user = Number(fields[11]),
    system = Number(fields[12]);
  const rss = status.match(/^VmRSS:\s+(\d+) kB$/m)?.[1];
  if (
    fields.length < 22 ||
    !Number.isFinite(user) ||
    !Number.isFinite(system) ||
    user < 0 ||
    system < 0 ||
    !rss
  )
    throw new Error("Missing process counters");
  const startTicks = Number(fields[19]);
  if (!Number.isFinite(startTicks) || startTicks < 0) throw new Error("Invalid process identity");
  return { cpuUs: ((user + system) * 1000000) / hz, memoryBytes: Number(rss) * 1024, startTicks };
}
export function cpuPercent(beforeUs: number, afterUs: number, elapsedMs: number) {
  if (
    ![beforeUs, afterUs, elapsedMs].every(Number.isFinite) ||
    afterUs < beforeUs ||
    elapsedMs <= 0
  )
    throw new Error("Invalid CPU interval");
  return ((afterUs - beforeUs) / 1000 / elapsedMs) * 100;
}
export async function resourceReader(onStage: (stage: string) => void) {
  onStage("ci_guard");
  if (process.platform !== "linux" || process.env["GITHUB_ACTIONS"] !== "true")
    throw new Error("Resource probe requires Linux CI");
  const cid = process.env["PG_CONTAINER_ID"] ?? "";
  if (!/^[a-f0-9]{64}$/.test(cid)) throw new Error("Expected exact CI database container");
  onStage("docker_inspect");
  const state = JSON.parse(execFileSync("docker", ["inspect", cid], { encoding: "utf8" }))[0] as {
    State: { Pid: number; Running: boolean };
    Config: { Image: string };
  };
  onStage("container_identity");
  if (
    !state.State.Running ||
    !Number.isSafeInteger(state.State.Pid) ||
    state.State.Pid <= 0 ||
    !state.Config.Image.startsWith("postgres:18.4-bookworm@sha256:")
  )
    throw new Error("Unexpected CI database container");
  onStage("database_cgroup_file");
  const cgroup = (await readFile("/proc/" + state.State.Pid + "/cgroup", "utf8"))
    .split("\n")
    .find((line) => line.startsWith("0::"))
    ?.slice(3);
  onStage("database_cgroup_path");
  if (!cgroup) throw new Error("Expected cgroup v2");
  const root = "/sys/fs/cgroup";
  const group = resolve(root, "." + cgroup);
  if (!group.startsWith(root + sep)) throw new Error("Unexpected database cgroup");
  onStage("app_listener");
  const ids = execFileSync("lsof", ["-t", "-iTCP:3200", "-sTCP:LISTEN"], { encoding: "utf8" })
    .trim()
    .split(/\s+/);
  onStage("app_listener_identity");
  if (ids.length !== 1 || !/^\d+$/.test(ids[0] ?? "")) throw new Error("Expected one app listener");
  const pid = ids[0];
  onStage("clock_ticks");
  const hz = Number(execFileSync("getconf", ["CLK_TCK"], { encoding: "utf8" }).trim());
  let startTicks: number | undefined;
  async function read() {
    onStage("counter_files");
    const [stat, status, cpu, memory, events] = await Promise.all([
      readFile("/proc/" + pid + "/stat", "utf8"),
      readFile("/proc/" + pid + "/status", "utf8"),
      readFile(group + "/cpu.stat", "utf8"),
      readFile(group + "/memory.current", "utf8"),
      readFile(group + "/memory.events", "utf8"),
    ]);
    onStage("app_counter_parse");
    const app = processCounters(stat, status, hz);
    if (startTicks !== undefined && startTicks !== app.startTicks)
      throw new Error("App process changed");
    startTicks = app.startTicks;
    onStage("database_counter_parse");
    const dbCpuUs = Number(cpu.match(/^usage_usec (\d+)$/m)?.[1]);
    const dbMemoryBytes = Number(memory.trim());
    const dbOomKills = Number(events.match(/^oom_kill (\d+)$/m)?.[1]);
    if (
      ![dbCpuUs, dbMemoryBytes, dbOomKills].every((value) => Number.isFinite(value) && value >= 0)
    )
      throw new Error("Invalid database counters");
    return {
      at: performance.now(),
      appCpuUs: app.cpuUs,
      appRssBytes: app.memoryBytes,
      dbCpuUs,
      dbMemoryBytes,
      dbOomKills,
    };
  }
  return { read };
}
