import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { setAITransportForTest } from "../../src/lib/ai.ts";
import { pool, transaction } from "../../src/lib/db.ts";
import {
  answerQuestion,
  createFileSource,
  fileHistory,
  getFileRevision,
} from "../../src/lib/file-sources.ts";
import { answerFollowup, judgeFollowup } from "../../src/lib/followup.ts";
import { moveSource } from "../../src/lib/source-move.ts";
import { createTeam, removeMember } from "../../src/lib/teams.ts";
import { setupFileMail, signedInUser } from "./mail-helper.ts";

const needed = { needed: true, question: "누구의 요청이었고, 언제 다시 바꿔야 하나요?" };
let reply: unknown = needed;
let delay = 0;
let replyGate: Promise<void> | null = null;
const bodies: string[] = [];
const server = createServer(async (request, response) => {
  let body = "";
  for await (const chunk of request) body += chunk;
  bodies.push(body);
  if (replyGate) await replyGate;
  setTimeout(() => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        id: "msg_fixture",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5-5",
        content: [{ type: "text", text: JSON.stringify(reply) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  }, delay);
});
let mail = "";
beforeAll(() => {
  mail = setupFileMail();
});
beforeEach(async () => {
  bodies.length = 0;
  delay = 0;
  replyGate = null;
  reply = needed;
  vi.stubEnv("AI_ENABLED", "true");
  vi.stubEnv("ANTHROPIC_API_KEY", "fixture-key");
  vi.stubEnv("AI_DAILY_LIMIT", "100000");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  setAITransportForTest({ baseURL: `http://127.0.0.1:${address.port}/v1`, timeout: 1500 });
});
afterEach(async () => {
  setAITransportForTest(null);
  vi.unstubAllEnvs();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
afterAll(async () => pool.end());

// 첫 버전에는 용도·출처 질문 두 개가 생긴다.
async function answered(answer = "요청 받아서 수정함") {
  const { ctx, token } = await signedInUser(mail);
  const source = await createFileSource(ctx, {
    title: "월간 정산",
    fileName: "정산_1029.xlsx",
    bytes: new Uint8Array(readFileSync("tests/fixtures/xlsx/정산_1029.xlsx")),
  });
  const [first, second] = source.questions;
  if (!first || !second) throw new Error("Missing rule questions");
  const saved = await answerQuestion(ctx, source.id, 1, first.id, { answer });
  return { ctx, token, id: source.id, questionId: first.id, otherId: second.id, saved };
}

it("judges a thin answer once, without the file name, and keeps the follow-up answer", async () => {
  const { ctx, id, questionId, saved } = await answered();
  // 답 저장은 AI 없이 끝난다.
  expect(bodies).toHaveLength(0);
  expect(saved).toMatchObject({ followup: null, followupChecked: false });

  const judged = await judgeFollowup(ctx, id, 1, questionId);
  expect(judged).toMatchObject({
    followupChecked: true,
    followup: { question: needed.question, answer: null, skipped: false },
  });
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toContain("요청 받아서 수정함");
  expect(bodies[0]).not.toContain("정산_1029");

  // 판단은 질문당 한 번이다. 답을 고쳐도 다시 묻지 않는다.
  await answerQuestion(ctx, id, 1, questionId, { answer: "고친 답" });
  expect((await judgeFollowup(ctx, id, 1, questionId)).followup?.question).toBe(needed.question);
  expect(bodies).toHaveLength(1);

  const replied = await answerFollowup(ctx, id, 1, questionId, { answer: "재무팀장 요청입니다." });
  expect(replied.followup).toEqual({
    question: needed.question,
    answer: "재무팀장 요청입니다.",
    skipped: false,
  });
  const skipped = await answerFollowup(ctx, id, 1, questionId, { skipped: true });
  expect(skipped.followup).toMatchObject({ answer: null, skipped: true });

  // 게시 이력에는 후속 질문이 있는 질문에만 칸이 붙는다.
  const history = await transaction((db) => fileHistory(db, ctx, id, 1));
  expect(history?.revisions[0]?.questions[0]?.followup).toMatchObject({ skipped: true });
  expect(history?.revisions[0]?.questions[1]).not.toHaveProperty("followup");
});

it("finishes the judgement without a question when the answer is enough", async () => {
  reply = { needed: false, question: null };
  const { ctx, id, questionId } = await answered(
    "매월 5일 재무팀장 요청으로 전월 거래를 정산합니다.",
  );
  expect(await judgeFollowup(ctx, id, 1, questionId)).toMatchObject({
    followupChecked: true,
    followup: null,
  });
  await judgeFollowup(ctx, id, 1, questionId);
  expect(bodies).toHaveLength(1);
  await expect(answerFollowup(ctx, id, 1, questionId, { answer: "답" })).rejects.toMatchObject({
    httpStatus: 404,
  });
});

it("sends other answered questions and leaves unanswered ones out", async () => {
  const { ctx, id, questionId, otherId } = await answered();
  await judgeFollowup(ctx, id, 1, questionId);
  expect(bodies[0]).not.toContain("그룹웨어에서 내려받습니다");
  await answerQuestion(ctx, id, 1, otherId, { answer: "그룹웨어에서 내려받습니다" });
  await judgeFollowup(ctx, id, 1, otherId);
  expect(bodies[1]).toContain("요청 받아서 수정함");
});

it.each([
  ["AI is off", () => vi.stubEnv("AI_ENABLED", "false"), 0],
  ["the daily limit is used up", () => vi.stubEnv("AI_DAILY_LIMIT", "0"), 0],
  [
    "the provider is too slow",
    () => {
      delay = 2000;
    },
    1,
  ],
  [
    "the output asks without a question",
    () => {
      reply = { needed: true, question: null };
    },
    1,
  ],
])("stays unjudged and returns normally when %s", async (_label, arrange, calls) => {
  const { ctx, id, questionId } = await answered();
  arrange();
  expect(await judgeFollowup(ctx, id, 1, questionId)).toMatchObject({
    followupChecked: false,
    followup: null,
  });
  expect(bodies).toHaveLength(calls);
});

it("does not judge a skipped question", async () => {
  const { ctx, id, otherId } = await answered();
  await answerQuestion(ctx, id, 1, otherId, { skipped: true });
  expect((await judgeFollowup(ctx, id, 1, otherId)).followupChecked).toBe(false);
  expect(bodies).toHaveLength(0);
});

it("calls the provider once for concurrent requests", async () => {
  const { ctx, id, questionId } = await answered();
  delay = 100;
  const results = await Promise.all([
    judgeFollowup(ctx, id, 1, questionId),
    judgeFollowup(ctx, id, 1, questionId),
  ]);
  expect(results.map((result) => result.followup?.question)).toEqual([
    needed.question,
    needed.question,
  ]);
  expect(bodies).toHaveLength(1);
});

it("drops the judgement when the answer changed while the provider was working", async () => {
  const { ctx, id, questionId } = await answered();
  delay = 150;
  const pending = judgeFollowup(ctx, id, 1, questionId);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await answerQuestion(ctx, id, 1, questionId, { answer: "재무팀장 요청으로 매월 바꿉니다." });
  expect(await pending).toMatchObject({ followupChecked: false, followup: null });
  const view = await getFileRevision(ctx, id, 1);
  expect(view.questions[0]).toMatchObject({ followupChecked: false, followup: null });
});

it("hides another workspace's question", async () => {
  const { id, questionId } = await answered();
  const { ctx: stranger } = await signedInUser(mail);
  await expect(judgeFollowup(stranger, id, 1, questionId)).rejects.toMatchObject({
    httpStatus: 404,
  });
  await expect(
    answerFollowup(stranger, id, 1, questionId, { skipped: true }),
  ).rejects.toMatchObject({ httpStatus: 404 });
  expect(bodies).toHaveLength(0);
});

it("does not save a judgement after the source moved and the actor lost target membership", async () => {
  const { ctx, token, id, questionId } = await answered();
  if (!ctx.userId) throw new Error("Missing synthetic account");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  setAITransportForTest({ baseURL: `http://127.0.0.1:${address.port}/v1`, timeout: 10000 });
  const manager = await signedInUser(mail);
  const team = await createTeam(manager.ctx, "합성 후속 판단 이동 팀");
  await pool.query(
    "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
    [team.id, ctx.userId],
  );
  let releaseReply = () => {};
  replyGate = new Promise<void>((resolve) => {
    releaseReply = resolve;
  });
  // Attach rejection handling before revocation so an expected 404 is never unhandled.
  const pending = judgeFollowup(ctx, id, 1, questionId).then(
    (value) => ({ value, error: null }),
    (error: unknown) => ({ value: null, error }),
  );
  try {
    await expect.poll(() => bodies.length).toBe(1);
    await moveSource(token, id, {
      targetWorkspaceId: team.id,
      acknowledgeAiHistoryDeletion: true,
    });
    await removeMember(manager.ctx, team.id, ctx.userId);
    expect(
      (await pool.query("SELECT workspace_id FROM sources WHERE id=$1", [id])).rows[0]
        .workspace_id,
    ).toBe(team.id);
    expect(
      (
        await pool.query(
          "SELECT 1 FROM workspace_members WHERE workspace_id=$1 AND user_id=$2",
          [team.id, ctx.userId],
        )
      ).rowCount,
    ).toBe(0);
  } finally {
    releaseReply();
    await pending;
  }
  const result = await pending;
  expect(result.error).toMatchObject({ httpStatus: 404 });
  // The old personal session is still valid; its lock cannot authorize the moved question.
  expect(
    (await pool.query("SELECT 1 FROM sessions WHERE id=$1 AND expires_at>now()", [ctx.sessionId]))
      .rowCount,
  ).toBe(1);
  expect(
    (
      await pool.query(
        "SELECT workspace_id,answer,followup_checked_at,followup_question FROM revision_questions WHERE id=$1",
        [questionId],
      )
    ).rows[0],
  ).toEqual({
    workspace_id: team.id,
    answer: "요청 받아서 수정함",
    followup_checked_at: null,
    followup_question: null,
  });
});


