import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { percentile } from "./latency-metrics.ts";

export type StatusProbeRow = {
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
};

export type StatusProbeResult = {
  completed: boolean;
  pendingDownload409: boolean;
  rows: StatusProbeRow[];
  faultRequested: boolean;
  faultInjected: boolean;
  failureStage: string | null;
  errorName: string | null;
  cleanupVerified: boolean;
  connectionsClosed: boolean;
  injectedReads: number;
  injectedReadsSettled: number;
  injectedReadsSucceeded: number;
};
export async function writeStatusReport(input: StatusProbeResult) {
  const { rows } = input;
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
        ...input,
        commit: process.env["GITHUB_SHA"],
        run: process.env["GITHUB_RUN_ID"],
        node: process.version,
        cpuCount: cpus().length,
        cpuModel: cpus()[0]?.model,
        harnessHash,
        reportHarnessHash: createHash("sha256")
          .update(await readFile("tests/performance/status-contention-report.ts"))
          .digest("hex"),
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
        summary,
      },
      null,
      2,
    ),
  );
}
