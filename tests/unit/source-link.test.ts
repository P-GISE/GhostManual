import { afterEach, expect, it, vi } from "vitest";
import { GET } from "../../src/app/api/sources/[id]/route.ts";
import { AppError } from "../../src/lib/errors.ts";
import { newId } from "../../src/lib/types.ts";

const { getSource, findSourceTeam, requestSession } = vi.hoisted(() => ({
  getSource: vi.fn(),
  findSourceTeam: vi.fn(),
  requestSession: vi.fn(),
}));
vi.mock("../../src/lib/sources.ts", () => ({ getSource, findSourceTeam }));
vi.mock("../../src/lib/http.ts", async (original) => ({
  ...(await original<typeof import("../../src/lib/http.ts")>()),
  requestSession,
}));
vi.mock("../../src/lib/rate-limit.ts", () => ({ limitRequest: vi.fn() }));
afterEach(() => vi.resetAllMocks());

const id = newId();
const owner = { role: "owner", userId: newId() };
const missing = new AppError("not_found", 404, "업무를 찾을 수 없습니다.");
function link(optIn = true) {
  return GET(
    new Request(`https://example.com/api/sources/${id}`, {
      headers: optIn ? { "x-ghost-team-hint": "1" } : {},
    }),
    { params: Promise.resolve({ id }) },
  );
}
it("returns the current document without looking up another team", async () => {
  requestSession.mockResolvedValue(owner);
  const source = { id, title: "원문" };
  getSource.mockResolvedValue(source);
  const response = await link();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(source);
  expect(findSourceTeam).not.toHaveBeenCalled();
});

it("offers only a team name and id after a member follows a link from another workspace", async () => {
  requestSession.mockResolvedValue(owner);
  getSource.mockRejectedValue(missing);
  const team = { id: newId(), name: "정산팀" };
  findSourceTeam.mockResolvedValue(team);
  const response = await link();
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({
    error: {
      code: "source_in_team",
      message: "다른 팀 문서함에 있는 업무입니다.",
      retryable: false,
      team,
    },
  });
  expect(findSourceTeam).toHaveBeenCalledWith(owner, id);
});

it("keeps readers, guests and ordinary API calls on the original 404 contract", async () => {
  getSource.mockRejectedValue(missing);
  requestSession
    .mockResolvedValueOnce({ role: "reader", userId: null })
    .mockResolvedValueOnce({ role: "owner", userId: null })
    .mockResolvedValue(owner);
  for (const requestHint of [true, true, false]) {
    expect((await link(requestHint)).status).toBe(404);
  }
  expect(findSourceTeam).not.toHaveBeenCalled();
});

it("leaves missing and inaccessible sources indistinguishable and never suggests on other failures", async () => {
  requestSession.mockResolvedValue(owner);
  getSource
    .mockRejectedValueOnce(missing)
    .mockRejectedValueOnce(new AppError("unauthorized", 401, "로그인 필요"));
  findSourceTeam.mockResolvedValue(null);
  const response = await link();
  expect(response.status).toBe(404);
  expect(await response.json()).not.toHaveProperty("error.team");
  expect((await link()).status).toBe(401);
  expect(findSourceTeam).toHaveBeenCalledTimes(1);
});
