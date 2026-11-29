import { expect, it } from "vitest";
import { listenerInodes } from "../performance/poll-listener.ts";
import { cpuPercent, processCounters } from "../performance/poll-process.ts";

it("reads process ticks after a comm containing spaces and parentheses", () => {
  const fields = Array.from({ length: 22 }, () => "0");
  fields[0] = "S";
  fields[11] = "250";
  fields[12] = "50";
  expect(
    processCounters("42 (next (server)) " + fields.join(" "), "VmRSS:\t2048 kB\n", 100),
  ).toEqual({ cpuUs: 3000000, memoryBytes: 2097152, startTicks: 0 });
});
it("reports one busy core as 100 percent and rejects invalid deltas", () => {
  expect(cpuPercent(1000, 1001000, 1000)).toBe(100);
  expect(cpuPercent(0, 500000, 1000)).toBe(50);
  expect(() => cpuPercent(2, 1, 1000)).toThrow();
  expect(() => cpuPercent(0, 1, 0)).toThrow();
});
it("rejects missing or negative process counters", () => {
  expect(() => processCounters("invalid", "VmRSS: 2 kB", 100)).toThrow();
  expect(() => processCounters("1 (node) S", "VmRSS: 2 kB", 100)).toThrow();
  const fields = Array.from({ length: 22 }, () => "0");
  fields[11] = "-1";
  expect(() => processCounters("1 (node) " + fields.join(" "), "VmRSS: 2 kB", 100)).toThrow();
});

it("selects only the actual port3200 LISTEN socket from IPv4 and IPv6 tables", () => {
  const table = [
    "sl local_address rem_address st tx_queue tr retrnsmt uid timeout inode",
    "0: 00000000:0C80 00000000:0000 0A 0:0 00:0 0 1001 0 12345",
    "1: 00000000000000000000000000000000:0C80 00000000:0000 0A 0:0 00:0 0 1001 0 67890",
    "2: 00000000:0C80 00000000:0000 01 0:0 00:0 0 1001 0 555",
    "3: 00000000:0050 00000000:0000 0A 0:0 00:0 0 1001 0 777",
  ].join("\n");
  expect(listenerInodes(table)).toEqual(["12345", "67890"]);
  expect(() => listenerInodes("0: 00000000:0C80 0:0 0A 0:0 0:0 0 1 0 invalid")).toThrow();
});
