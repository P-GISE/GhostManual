import { beforeEach, expect, it, vi } from "vitest";
import { getEvidence } from "../../src/lib/evidence.ts";
import { SessionIdSchema, WorkspaceIdSchema } from "../../src/lib/types.ts";

const { query, assertSession, question } = vi.hoisted(() => ({
  query: vi.fn(),
  assertSession: vi.fn(),
  question: vi.fn(),
}));
vi.mock("../../src/lib/db.ts", () => ({
  transaction: (run: (db: { query: typeof query }) => unknown) => run({ query }),
}));
vi.mock("../../src/lib/session.ts", () => ({ assertSession }));
vi.mock("../../src/lib/answers.ts", () => ({ questionInTransaction: question }));

const id = "abcd1234-1234-4000-8000-abcdef012345";
const other = "f0000000-1234-4000-8000-abcdef012345";
const questionId = "daaa1111-1234-4000-8000-abcdef012345";
const ctx = {
  workspaceId: WorkspaceIdSchema.parse("beef1234-1234-4000-8000-abcdef012345"),
  sessionId: SessionIdSchema.parse("dcba1234-1234-4000-8000-abcdef012345"),
  role: "owner",
  shareId: null,
  manualId: null,
  expiresAt: new Date("2099-01-01"),
  userId: null,
  teamRole: null,
} as const;

beforeEach(() => {
  vi.resetAllMocks();
  query.mockResolvedValue({ rows: [{ question_id: questionId }] });
});

it.each([
  [id, id],
  [id.toUpperCase(), id],
  [id.replace("abcd", "AbCd"), id.toUpperCase()],
])("matches the same UUID for input %s and evidence %s", async (input, stored) => {
  question.mockResolvedValue({
    id: questionId,
    isOutdated: true,
    evidence: [{ id: other }, { id: stored }],
  });
  await expect(getEvidence(ctx, input)).resolves.toEqual({
    id: stored,
    questionId,
    isOutdated: true,
  });
  expect(assertSession).toHaveBeenCalledWith({ query }, ctx);
  expect(query).toHaveBeenCalledWith(expect.stringContaining("workspace_id=$2"), [
    id,
    ctx.workspaceId,
  ]);
  expect(question).toHaveBeenCalledWith({ query }, ctx, questionId);
});

it("keeps missing evidence separate from a missing question result", async () => {
  query.mockResolvedValue({ rows: [] });
  await expect(getEvidence(ctx, id)).rejects.toMatchObject({ code: "not_found", httpStatus: 404 });
  expect(question).not.toHaveBeenCalled();
});

it("does not substitute a different item from the same question", async () => {
  question.mockResolvedValue({ id: questionId, evidence: [{ id: other }] });
  await expect(getEvidence(ctx, id)).rejects.toMatchObject({ code: "not_found", httpStatus: 404 });
  expect(question).toHaveBeenCalledOnce();
});

it("rejects malformed input before querying", async () => {
  await expect(getEvidence(ctx, "malformed")).rejects.toMatchObject({ name: "ZodError" });
  expect(query).not.toHaveBeenCalled();
});

it("stops before any lookup if the session check fails", async () => {
  const failure = new Error("session ended");
  assertSession.mockRejectedValue(failure);
  await expect(getEvidence(ctx, id)).rejects.toBe(failure);
  expect(query).not.toHaveBeenCalled();
  expect(question).not.toHaveBeenCalled();
});
