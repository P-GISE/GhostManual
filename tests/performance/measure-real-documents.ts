import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

assert.equal(process.env["GITHUB_ACTIONS"], "true", "real probe runs only on GitHub Actions");
assert.equal(process.platform, "linux");
const image = z
  .string()
  .regex(/^ghostmanual:[a-f0-9]{40}$/)
  .parse(process.argv[2]);
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const summarySchema = z
  .object({
    kinds: z.array(z.enum(["paragraph", "table-row", "slide"])).max(5000),
    textLengths: z.array(z.number().int().nonnegative()).max(5000),
    cellLengths: z.array(z.array(z.number().int().nonnegative()).nullable()).max(5000),
    contentDigest: hex,
  })
  .refine(
    (value) =>
      value.kinds.length === value.textLengths.length &&
      value.kinds.length === value.cellLengths.length &&
      value.kinds.every((kind, index) =>
        kind === "table-row"
          ? value.cellLengths[index] !== null
          : value.cellLengths[index] === null,
      ),
    "inconsistent source summary",
  );
const manifestSchema = z.object({
  legalDocuments: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        url: z
          .string()
          .regex(/^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[a-f0-9]{40}\//),
        bytes: z
          .number()
          .int()
          .positive()
          .max(5 * 1024 ** 2),
        sha256: hex,
      }),
    )
    .length(4),
  rows: z
    .array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        format: z.enum(["docx", "hwpx", "pptx"]),
        url: z
          .string()
          .regex(/^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[a-f0-9]{40}\//),
        bytes: z
          .number()
          .int()
          .positive()
          .max(5 * 1024 ** 2),
        sha256: hex,
        expectedStatus: z.enum(["ready", "limited", "rejected"]),
        expectedDetectionStatus: z.enum(["docx", "hwpx", "pptx", "rejected"]),
        expected: summarySchema.nullable(),
      }),
    )
    .length(7),
});
const manifest = manifestSchema.parse(
  JSON.parse(readFileSync("tests/fixtures/documents/real/manifest.json", "utf8")),
);
assert.equal(new Set(manifest.rows.map((row) => row.id)).size, manifest.rows.length);
assert.equal(manifest.rows.filter((row) => row.expectedStatus === "ready").length, 6);
assert.equal(manifest.rows.filter((row) => row.expectedStatus === "rejected").length, 1);
assert.equal(
  new Set(manifest.legalDocuments.map((row) => row.id)).size,
  manifest.legalDocuments.length,
);
assert(
  [...manifest.rows, ...manifest.legalDocuments].reduce((sum, row) => sum + row.bytes, 0) <=
    20 * 1024 ** 2,
);
const profiles = [
  { name: "app", mode: "detect", memoryMiB: 384, cpus: "0.75", heapMiB: 256 },
  { name: "worker", mode: "read", memoryMiB: 192, cpus: "0.25", heapMiB: 128 },
] as const;
const resultSchema = z.object({
  status: z.string(),
  summary: summarySchema.and(z.object({ digest: hex })).nullable(),
  elapsedMs: z.number().nonnegative(),
  maxRssKiB: z.number().int().positive(),
  cgroupMemoryMax: z.string().nullable(),
  cgroupSwapMax: z.string().nullable(),
  cgroupMemoryPeak: z.string().nullable(),
});
const stateSchema = z.object({
  Id: hex,
  Config: z.object({ Labels: z.record(z.string(), z.string()) }),
  State: z.object({ Running: z.boolean(), OOMKilled: z.boolean(), ExitCode: z.number().int() }),
});
const rows: unknown[] = [];
const runId = randomUUID();
const directory = mkdtempSync(join(tmpdir(), "ghostmanual-real-probe-"));
chmodSync(directory, 0o755);
const deadline = Date.now() + 300_000;
function docker(args: string[]) {
  return spawnSync("docker", args, { encoding: "utf8", timeout: 15_000, maxBuffer: 1024 * 1024 });
}
function absent(filter: string) {
  const result = docker(["ps", "-a", "--no-trunc", "--filter", filter, "--format", "{{.ID}}"]);
  assert.equal(result.status, 0, "real probe absence query failed");
  assert.equal(result.stdout.trim(), "", "real probe container remains");
}
async function download(url: string, expectedBytes: number, expectedSha: string) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.timeout(Math.min(30_000, Math.max(1, deadline - Date.now()))),
  });
  assert.equal(response.status, 200, "pinned fixture download failed");
  assert(response.body, "pinned fixture has no body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let count = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      count += value.byteLength;
      assert(count <= expectedBytes, "pinned fixture exceeded size");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = Buffer.concat(chunks);
  verifyBytes(bytes, expectedBytes, expectedSha);
  return bytes;
}
function verifyBytes(bytes: Uint8Array, expectedBytes: number, expectedSha: string): void {
  assert.equal(bytes.length, expectedBytes, "pinned fixture length changed");
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    expectedSha,
    "pinned fixture hash changed",
  );
}
const checkDigest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
verifyBytes(Buffer.from("abc"), 3, checkDigest);
assert.throws(() => verifyBytes(Buffer.from("abd"), 3, checkDigest), /hash changed/);
assert.throws(() => verifyBytes(Buffer.from("abc"), 4, checkDigest), /length changed/);
assert(
  !summarySchema.safeParse({
    kinds: ["paragraph"],
    textLengths: [],
    cellLengths: [null],
    contentDigest: checkDigest,
  }).success,
);
let failure: string | null = null;
const verifiedLegalDocuments: string[] = [];
try {
  for (const legal of manifest.legalDocuments) {
    assert(Date.now() < deadline, "real probe deadline");
    const bytes = await download(legal.url, legal.bytes, legal.sha256);
    writeFileSync(join(directory, `${legal.id}.txt`), bytes, { mode: 0o444 });
    verifiedLegalDocuments.push(legal.id);
  }
  for (const fixture of manifest.rows) {
    assert(Date.now() < deadline, "real probe deadline");
    const bytes = await download(fixture.url, fixture.bytes, fixture.sha256);
    const input = join(directory, `${fixture.id}.zip`);
    writeFileSync(input, bytes, { mode: 0o444 });
    for (const profile of profiles) {
      assert(Date.now() < deadline, "real probe deadline");
      const name = `gm-real-probe-${randomUUID()}`;
      let inspectedState: z.infer<typeof stateSchema> | null = null;
      let measurement: z.infer<typeof resultSchema> | null = null;
      let outcome = "runner-error";
      let watchdog = false;
      try {
        const result = spawnSync(
          "docker",
          [
            "run",
            "--name",
            name,
            "--label",
            `ghostmanual.real-probe=${runId}`,
            "--pull=never",
            "--network=none",
            "--read-only",
            "--cap-drop=ALL",
            "--log-driver=none",
            "--security-opt=no-new-privileges:true",
            "--cgroupns=private",
            "--pids-limit=64",
            "--ulimit=core=0",
            "--user=1000:1000",
            `--memory=${profile.memoryMiB}m`,
            `--memory-swap=${profile.memoryMiB}m`,
            `--cpus=${profile.cpus}`,
            "--env",
            `NODE_OPTIONS=--max-old-space-size=${profile.heapMiB}`,
            "--mount",
            `type=bind,src=${input},dst=/run/real-probe/input.zip,readonly`,
            "--mount",
            `type=bind,src=${resolve("scripts/real-document-probe-child.ts")},dst=/app/scripts/real-document-probe-child.ts,readonly`,
            "--entrypoint=node",
            image,
            "/app/scripts/real-document-probe-child.ts",
            fixture.format,
            profile.mode,
            "/run/real-probe/input.zip",
          ],
          {
            encoding: "utf8",
            timeout: Math.min(45_000, deadline - Date.now()),
            killSignal: "SIGKILL",
            maxBuffer: 1024 * 1024,
          },
        );
        watchdog = !!result.error && "code" in result.error && result.error.code === "ETIMEDOUT";
        const inspection = docker(["inspect", name]);
        assert.equal(inspection.status, 0, "real probe container missing");
        inspectedState = z.array(stateSchema).parse(JSON.parse(inspection.stdout))[0] ?? null;
        assert(inspectedState && inspectedState.Config.Labels["ghostmanual.real-probe"] === runId);
        if (watchdog && inspectedState.State.Running) {
          assert.equal(
            docker(["kill", inspectedState.Id]).status,
            0,
            "real probe watchdog stop failed",
          );
          const stopped = docker(["inspect", inspectedState.Id]);
          assert.equal(stopped.status, 0, "real probe stopped lookup failed");
          inspectedState = z.array(stateSchema).parse(JSON.parse(stopped.stdout))[0] ?? null;
        }
        assert(inspectedState && !inspectedState.State.Running);
        if (!watchdog && result.status === 0) {
          measurement = resultSchema.parse(JSON.parse(result.stdout.trim()));
          assert.equal(
            measurement.status,
            profile.mode === "detect" ? fixture.expectedDetectionStatus : fixture.expectedStatus,
            "real fixture status changed",
          );
          assert.equal(measurement.cgroupMemoryMax, String(profile.memoryMiB * 1024 ** 2));
          assert.equal(measurement.cgroupSwapMax, "0");
          if (profile.mode === "read") {
            if (fixture.expectedStatus === "ready") {
              assert(measurement.summary && fixture.expected);
              const { digest: _digest, ...actual } = measurement.summary;
              assert.deepEqual(
                actual,
                fixture.expected,
                "original XML structure/content oracle mismatch",
              );
            } else
              assert.equal(
                measurement.summary,
                null,
                "limited fixture must not keep partial output",
              );
          }
          assert(!inspectedState.State.OOMKilled && inspectedState.State.ExitCode === 0);
          outcome = "passed";
        }
      } catch {
        outcome = "unexpected-result";
      } finally {
        const inspection = docker(["inspect", name]);
        if (inspection.status === 0) {
          const own = z.array(stateSchema).parse(JSON.parse(inspection.stdout))[0];
          assert(own && own.Config.Labels["ghostmanual.real-probe"] === runId);
          assert(!inspectedState || own.Id === inspectedState.Id, "real probe identity changed");
          assert.equal(docker(["rm", "--force", own.Id]).status, 0, "real probe cleanup failed");
          absent(`id=${own.Id}`);
        } else absent(`name=^/${name}$`);
      }
      const row = {
        fixtureId: fixture.id,
        format: fixture.format,
        profile,
        bytes: fixture.bytes,
        sha256: fixture.sha256,
        expectedStatus: fixture.expectedStatus,
        expectedDetectionStatus: fixture.expectedDetectionStatus,
        state: inspectedState?.State ?? null,
        measurement,
        watchdog,
        outcome,
      };
      rows.push(row);
      console.log(JSON.stringify(row));
    }
  }
} catch {
  failure = "fixture-download-or-runner-failure";
} finally {
  rmSync(directory, { recursive: true, force: true });
  writeFileSync(
    "real-document-probe.json",
    JSON.stringify(
      {
        version: 1,
        image,
        expectedCases: 14,
        limits: {
          caseWatchdogMs: 45_000,
          overallWatchdogMs: 300_000,
          downloadFileBytes: 5 * 1024 ** 2,
          downloadTotalBytes: 20 * 1024 ** 2,
        },
        limitations: [
          "Public packages with authoring-app metadata; save process not independently observed.",
          "Small and relatively larger original packages; not representative company documents or exhaustive visual/layout fidelity.",
          "Ordered kind/text/cells digest and length oracle come from independent source XML inventory; visual/layout fidelity remains outside scope.",
          "Parser-only diagnostic; no Next.js baseline, concurrent users, production extraction or SLA proof.",
        ],
        failure,
        verifiedLegalDocuments,
        rows,
      },
      null,
      2,
    ),
  );
}
assert.equal(failure, null, "real fixture probe failed; see summary");
assert.equal(verifiedLegalDocuments.length, 4, "legal documents missing");
assert.equal(rows.length, 14, "real fixture probe did not complete");
assert(
  rows.every(
    (row) =>
      typeof row === "object" && row !== null && "outcome" in row && row.outcome === "passed",
  ),
  "real fixture result mismatch; see summary",
);
