import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { afterAll, expect, it, vi } from "vitest";
import { setAITransportForTest } from "../../src/lib/ai.ts";
import { pool } from "../../src/lib/db.ts";
import { answerQuestion, createFileSource } from "../../src/lib/file-sources.ts";
import { judgeFollowup } from "../../src/lib/followup.ts";
import { setupFileMail, signedInUser } from "./mail-helper.ts";

afterAll(() => pool.end());
it("fails closed with reservations enabled on 013 and keeps the disabled legacy path", async () => {
  const { ctx } = await signedInUser(setupFileMail());
  const source = await createFileSource(ctx, {
    title: "합성013호환",
    fileName: "정산_1029.xlsx",
    bytes: new Uint8Array(readFileSync("tests/fixtures/xlsx/정산_1029.xlsx")),
  });
  const question = source.questions[0];
  if (!question) throw new Error("Missing question");
  await answerQuestion(ctx, source.id, 1, question.id, { answer: "호환 확인 답변" });
  let calls = 0;
  let passed = false;
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) {
      /* Drain the synthetic body. */
    }
    calls++;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        id: "msg_fixture",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5-5",
        content: [{ type: "text", text: JSON.stringify({ needed: false, question: null }) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No server");
    vi.stubEnv("AI_ENABLED", "true");
    vi.stubEnv("ANTHROPIC_API_KEY", "fixture-key");
    vi.stubEnv("AI_DAILY_LIMIT", "100000");
    vi.stubEnv("AI_FOLLOWUP_RESERVATIONS", "true");
    setAITransportForTest({ baseURL: `http://127.0.0.1:${address.port}/v1`, timeout: 1000 });
    expect(
      (await pool.query("SELECT to_regclass('public.followup_reservations') AS object")).rows[0]
        .object,
    ).toBeNull();
    expect((await judgeFollowup(ctx, source.id, 1, question.id)).followupChecked).toBe(false);
    expect(calls).toBe(0);
    vi.stubEnv("AI_FOLLOWUP_RESERVATIONS", "false");
    expect((await judgeFollowup(ctx, source.id, 1, question.id)).followupChecked).toBe(true);
    expect(calls).toBe(1);
    passed = true;
  } finally {
    await writeFile(
      "followup-reservation-compat-evidence.json",
      JSON.stringify({ passed, calls, missing015Blocked: passed, legacyOffWorks: passed }),
    );
    setAITransportForTest(null);
    vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await pool.query("DELETE FROM workspaces WHERE id=$1", [ctx.workspaceId]);
    await pool.query("DELETE FROM users WHERE id=$1", [ctx.userId]);
  }
});
