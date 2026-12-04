import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { detectDocumentFormat, readDocument } from "../src/lib/documents/read.ts";
import { AppError } from "../src/lib/errors.ts";

type ContentTuple = readonly [string, string, readonly string[] | null];
function contentDigest(tuples: readonly ContentTuple[]): string {
  return createHash("sha256").update(JSON.stringify(tuples)).digest("hex");
}
const digestCheck: readonly [ContentTuple, ContentTuple] = [
  ["paragraph", "한글", null],
  ["table-row", "하나\t둘", ["하나", "둘"]],
];
const digestCheckValue = contentDigest(digestCheck);
assert.notEqual(contentDigest([["paragraph", "한문", null], digestCheck[1]]), digestCheckValue);
assert.notEqual(contentDigest([...digestCheck].reverse()), digestCheckValue);
assert.notEqual(
  contentDigest([digestCheck[0], ["table-row", "하나\t둘", ["하나"]]]),
  digestCheckValue,
);

const [format, mode, input] = z
  .tuple([
    z.enum(["docx", "hwpx", "pptx"]),
    z.enum(["detect", "read"]),
    z.literal("/run/real-probe/input.zip"),
  ])
  .parse(process.argv.slice(2));
const started = performance.now();
const bytes = readFileSync(input);
let status: string;
let summary: {
  kinds: string[];
  textLengths: number[];
  cellLengths: (number[] | null)[];
  digest: string;
  contentDigest: string;
} | null = null;
try {
  if (mode === "detect") status = detectDocumentFormat(`fixture.${format}`, bytes);
  else {
    const result = readDocument(format, bytes);
    status = result.status;
    if (result.snapshot) {
      const blocks = result.snapshot.blocks;
      summary = {
        kinds: blocks.map((block) => block.kind),
        textLengths: blocks.map((block) => block.text.length),
        cellLengths: blocks.map((block) => block.cells?.map((cell) => cell.length) ?? null),
        contentDigest: contentDigest(
          blocks.map((block) => [block.kind, block.text, block.cells ?? null]),
        ),
        digest: createHash("sha256")
          .update(
            JSON.stringify(
              blocks.map((block) => [block.kind, block.path, block.text, block.cells ?? null]),
            ),
          )
          .digest("hex"),
      };
    }
  }
} catch (error) {
  if (!(error instanceof AppError)) throw new Error("unexpected_real_probe_failure");
  status = "rejected";
}
function cgroup(name: string): string | null {
  try {
    return readFileSync(`/sys/fs/cgroup/${name}`, "utf8").trim();
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      ["ENOENT", "EACCES"].includes(String(error.code))
    )
      return null;
    throw error;
  }
}
console.log(
  JSON.stringify({
    status,
    summary,
    elapsedMs: performance.now() - started,
    maxRssKiB: process.resourceUsage().maxRSS,
    cgroupMemoryMax: cgroup("memory.max"),
    cgroupSwapMax: cgroup("memory.swap.max"),
    cgroupMemoryPeak: cgroup("memory.peak"),
  }),
);
