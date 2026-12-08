import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { generateAnswer, generateManual, setAITransportForTest } from "../../src/lib/ai.ts";
import { RevisionIdSchema, SourceIdSchema } from "../../src/lib/types.ts";

const id = randomUUID();
const source = {
  id: SourceIdSchema.parse(id),
  revisionId: RevisionIdSchema.parse(randomUUID()),
  revision: 1,
  title: "발급",
  text: "승인 후 계정을 발급합니다.".repeat(8),
  createdAt: new Date(),
  kind: "text" as const,
  fileType: null,
  uploadedByName: null,
  uploadedByDepartment: null,
  createdByName: null,
  canDelete: true,
};
const draft = {
  title: "발급",
  purpose: null,
  trigger: null,
  cadence: null,
  ownerRole: null,
  resources: [],
  systems: [],
  steps: ["계정을 발급합니다."],
  warnings: [],
  exceptions: [],
  completion: null,
  unknowns: [],
  references: [{ paragraphId: "p1", quote: "승인 후 계정을 발급합니다.", field: "steps.0" }],
};
const candidate = {
  id,
  manualId: randomUUID(),
  manualVersionId: randomUUID(),
  sourceId: source.id,
  sourceRevisionId: source.revisionId,
  paragraphId: "p1",
  quote: source.text,
  title: source.title,
  kind: "source" as const,
  version: 1,
};
let server: Server;
let calls = 0;
let request: unknown;
let payload: unknown;
let httpStatus = 200;
let stall = false;
function response(value: unknown, text = JSON.stringify(value)) {
  return {
    id: "msg_fixture",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  };
}
beforeEach(async () => {
  calls = 0;
  request = undefined;
  httpStatus = 200;
  stall = false;
  payload = response(draft);
  vi.stubEnv("AI_ENABLED", "true");
  vi.stubEnv("ANTHROPIC_API_KEY", "fixture-key");
  server = createServer(async (req, res) => {
    calls++;
    let body = "";
    for await (const chunk of req) body += String(chunk);
    request = JSON.parse(body);
    if (stall) return;
    res.writeHead(httpStatus, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture address unavailable");
  setAITransportForTest({ baseURL: `http://127.0.0.1:${address.port}/v1` });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  setAITransportForTest(null);
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
it("makes zero calls when disabled", async () => {
  vi.stubEnv("AI_ENABLED", "false");
  await expect(generateManual(source)).rejects.toMatchObject({ code: "ai_disabled" });
  expect(calls).toBe(0);
});
it("sends strict bounded private manual generation", async () => {
  expect(await generateManual(source)).toEqual(draft);
  expect(request).toMatchObject({
    model: "claude-sonnet-5-5",
    max_tokens: 16000,
    fallbacks: "default",
    output_config: { effort: "medium", format: { type: "json_schema" } },
  });
});
it.each(["quote", "field", "paragraph"])("rejects invalid manual %s", async (fault) => {
  payload = response({
    ...draft,
    references: [
      {
        paragraphId: fault === "paragraph" ? "p2" : "p1",
        quote: fault === "quote" ? "없는 원문" : source.text,
        field: fault === "field" ? "secret" : "steps.0",
      },
    ],
  });
  await expect(generateManual(source)).rejects.toMatchObject({ code: "ai_invalid_evidence" });
});
it("accepts claims using supplied candidate IDs", async () => {
  payload = response({
    status: "supported",
    claims: [{ text: "발급합니다.", evidenceIds: [id] }],
    procedure: [],
    limitations: [],
  });
  expect((await generateAnswer([candidate], "발급 방법?")).status).toBe("supported");
  expect(z.object({ max_tokens: z.number() }).parse(request).max_tokens).toBe(8000);
});
it("takes an insufficient answer that still lists what is missing as claims", async () => {
  payload = response({
    status: "insufficient",
    claims: [
      { text: "근거에 대체 결재자가 나와 있지 않습니다.", evidenceIds: [] },
      { text: "일반 절차에서는 승인 후 발급합니다.", evidenceIds: [id] },
    ],
    procedure: [],
    limitations: ["대체 결재자를 담당자에게 확인하세요."],
  });
  expect(await generateAnswer([candidate], "승인자가 없으면?")).toEqual({
    status: "insufficient",
    claims: [],
    procedure: [],
    limitations: ["대체 결재자를 담당자에게 확인하세요."],
  });
});
it("still rejects a supported answer whose claim has no evidence", async () => {
  payload = response({
    status: "supported",
    claims: [{ text: "발급합니다.", evidenceIds: [] }],
    procedure: [],
    limitations: [],
  });
  await expect(generateAnswer([candidate], "발급?")).rejects.toMatchObject({
    code: "ai_invalid_output",
  });
});
it("rejects invented candidate IDs", async () => {
  payload = response({
    status: "supported",
    claims: [{ text: "발급", evidenceIds: [randomUUID()] }],
    procedure: [],
    limitations: [],
  });
  await expect(generateAnswer([candidate], "발급?")).rejects.toMatchObject({
    code: "ai_invalid_evidence",
  });
});
it("distinguishes refusal", async () => {
  payload = { ...response(draft, ""), content: [], stop_reason: "refusal" };
  await expect(generateManual(source)).rejects.toMatchObject({ code: "ai_refused" });
});
it("distinguishes incomplete output", async () => {
  payload = { ...response(draft), stop_reason: "max_tokens" };
  await expect(generateManual(source)).rejects.toMatchObject({ code: "ai_incomplete" });
});
it.each([
  { stopReason: "max_tokens", text: '{"title":', code: "ai_incomplete", httpStatus: 502 },
  {
    stopReason: "refusal",
    text: "I cannot help with this request.",
    code: "ai_refused",
    httpStatus: 422,
  },
])(
  "classifies $stopReason before parsing non-JSON output",
  async ({ stopReason, text, code, httpStatus }) => {
    payload = { ...response(draft, text), stop_reason: stopReason };
    await expect(generateManual(source)).rejects.toMatchObject({ code, httpStatus });
    expect(calls).toBe(1);
  },
);
it("rejects invalid JSON", async () => {
  payload = response(draft, "{bad");
  await expect(generateManual(source)).rejects.toMatchObject({ code: "ai_invalid_output" });
});
it("does not retry provider errors", async () => {
  httpStatus = 500;
  payload = { type: "error", error: { type: "api_error", message: "fixture" } };
  await expect(generateManual(source)).rejects.toMatchObject({ code: "ai_provider_error" });
  expect(calls).toBe(1);
});
it("does not retry timed out requests", async () => {
  stall = true;
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture address unavailable");
  // 30ms로 두면 바쁜 기계에서 요청이 서버에 닿기도 전에 시간이 다 돼 calls가 0으로 남는다.
  setAITransportForTest({ baseURL: `http://127.0.0.1:${address.port}/v1`, timeout: 500 });
  await expect(generateManual(source)).rejects.toMatchObject({ code: "ai_timeout" });
  await vi.waitFor(() => expect(calls).toBe(1));
});
it("rejects fixture configuration outside test", () => {
  vi.stubEnv("NODE_ENV", "production");
  expect(() => setAITransportForTest({ baseURL: "http://127.0.0.1" })).toThrow();
});

it("makes zero calls when the key is missing", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "");
  await expect(generateManual(source)).rejects.toMatchObject({ code: "ai_missing_key" });
  expect(calls).toBe(0);
});
it("distinguishes provider quota errors without retry", async () => {
  httpStatus = 429;
  payload = { type: "error", error: { type: "rate_limit_error", message: "fixture" } };
  await expect(generateManual(source)).rejects.toMatchObject({ code: "ai_rate_limit" });
  expect(calls).toBe(1);
});
it("rejects schema-invalid output", async () => {
  payload = response({ title: "missing required fields" });
  await expect(generateManual(source)).rejects.toMatchObject({ code: "ai_invalid_output" });
});
it("appends billed token counts per call to AI_USAGE_LOG, never the content", async () => {
  const { mkdtempSync, readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const log = join(mkdtempSync(join(tmpdir(), "ai-usage-")), "usage.jsonl");
  vi.stubEnv("AI_USAGE_LOG", log);
  payload = {
    ...response(draft),
    usage: {
      input_tokens: 1200,
      output_tokens: 340,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
  };
  await generateManual(source);
  payload = { ...response(draft, ""), content: [], stop_reason: "refusal" };
  await expect(generateManual(source)).rejects.toMatchObject({ code: "ai_refused" });
  const lines = readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatchObject({
    kind: "manual_draft",
    model: "claude-sonnet-5-5",
    stopReason: "end_turn",
    inputTokens: 1200,
    outputTokens: 340,
  });
  expect(lines[0].ms).toBeTypeOf("number");
  expect(lines[1]).toMatchObject({ kind: "manual_draft", stopReason: "refusal" });
  expect(readFileSync(log, "utf8")).not.toContain(source.title);
});

const markdownParagraphs = [
  "# 합성 행사 정산 업무",
  "이 자료는 합성 예제입니다. 실제 개인정보와 회사 자료는 포함하지 않습니다.",
  "## 업무 목적\n행사 물품의 구매 내역과 영수증을 확인합니다.",
  "## 업무 순서\n1. **승인** 후 정산표를 엽니다.\n2. 영수증과 합계를 대조합니다.",
  "## 예외 처리\n영수증이 없으면 해당 항목을 보류합니다.",
  "## 주의 사항\n확인하지 않은 금액을 임의로 수정하지 않습니다.",
  "## 완료 기준\n모든 항목의 증빙과 합계가 일치하면 완료합니다.",
];
const markdownSource = {
  ...source,
  title: "합성 행사 정산",
  text: markdownParagraphs.join("\n\n"),
};
const markdownDraft = {
  ...draft,
  title: markdownSource.title,
  steps: ["승인 후 정산표를 열고 영수증과 합계를 대조합니다."],
  references: [
    {
      paragraphId: "p4",
      quote: "**승인** 후 정산표를 엽니다.\n2. 영수증과 합계를 대조합니다.",
      field: "steps.0",
    },
  ],
};
it("preserves Markdown paragraphs and accepts exact multiline evidence through the SDK", async () => {
  payload = response(markdownDraft);
  expect(await generateManual(markdownSource)).toEqual(markdownDraft);
  const sent = z.object({ messages: z.array(z.object({ content: z.string() })) }).parse(request);
  expect(JSON.parse(sent.messages[0]?.content ?? "null")).toEqual({
    title: markdownSource.title,
    paragraphs: markdownParagraphs.map((text, index) => ({ id: `p${index + 1}`, text })),
  });
  expect(calls).toBe(1);
});
it.each([
  {
    fault: "removed Markdown emphasis",
    paragraphId: "p4",
    quote: "승인 후 정산표를 엽니다.",
    field: "steps.0",
  },
  {
    fault: "flattened an internal line break",
    paragraphId: "p4",
    quote: "정산표를 엽니다. 2. 영수증과 합계를 대조합니다.",
    field: "steps.0",
  },
  {
    fault: "joined evidence across paragraphs",
    paragraphId: "p4",
    quote: "영수증과 합계를 대조합니다.\n영수증이 없으면 해당 항목을 보류합니다.",
    field: "steps.0",
  },
  {
    fault: "attributed a quote to the wrong paragraph",
    paragraphId: "p5",
    quote: "**승인** 후 정산표를 엽니다.",
    field: "steps.0",
  },
  {
    fault: "used bracket field notation",
    paragraphId: "p4",
    quote: "**승인** 후 정산표를 엽니다.",
    field: "steps[0]",
  },
  {
    fault: "used an out-of-range one-based field",
    paragraphId: "p4",
    quote: "**승인** 후 정산표를 엽니다.",
    field: "steps.1",
  },
])(
  "rejects Markdown evidence that $fault without retrying",
  async ({ paragraphId, quote, field }) => {
    payload = response({ ...markdownDraft, references: [{ paragraphId, quote, field }] });
    await expect(generateManual(markdownSource)).rejects.toMatchObject({
      code: "ai_invalid_evidence",
    });
    expect(calls).toBe(1);
  },
);
const evidenceTemplate = {
  id: randomUUID(),
  name: "합성 인수인계 양식",
  items: [
    { id: "goal", name: "업무 목적", guide: "목적을 적습니다.", kind: "text" as const },
    { id: "procedure", name: "업무 순서", guide: "한 단계씩 적습니다.", kind: "list" as const },
  ],
};
const templateEvidenceOutput = {
  title: markdownSource.title,
  sections: [
    { id: "goal", text: "구매 내역과 영수증을 확인합니다.", items: [] },
    { id: "procedure", text: null, items: ["승인 후 정산표를 엽니다."] },
  ],
  unknowns: [],
  references: [
    { paragraphId: "p3", quote: "구매 내역과 영수증을 확인합니다.", field: "goal" },
    { paragraphId: "p4", quote: "**승인** 후 정산표를 엽니다.", field: "procedure.0" },
  ],
};
it("accepts template evidence for actual text and zero-based list fields", async () => {
  payload = response(templateEvidenceOutput);
  expect(await generateManual(markdownSource, evidenceTemplate)).toMatchObject({
    template: { id: evidenceTemplate.id, name: evidenceTemplate.name },
    sections: [
      { id: "goal", text: "구매 내역과 영수증을 확인합니다.", items: [], state: "filled" },
      { id: "procedure", text: null, items: ["승인 후 정산표를 엽니다."], state: "filled" },
    ],
    references: templateEvidenceOutput.references,
  });
  expect(calls).toBe(1);
});
it.each(["procedure[0]", "procedure.1", "steps.0"])(
  "rejects template evidence pointing to a nonexistent field %s",
  async (field) => {
    payload = response({
      ...templateEvidenceOutput,
      references: [{ paragraphId: "p4", quote: "**승인** 후 정산표를 엽니다.", field }],
    });
    await expect(generateManual(markdownSource, evidenceTemplate)).rejects.toMatchObject({
      code: "ai_invalid_evidence",
    });
    expect(calls).toBe(1);
  },
);
