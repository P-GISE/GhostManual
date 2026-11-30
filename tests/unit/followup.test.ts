import { expect, it } from "vitest";
import { followupQuestion } from "../../src/lib/followup.ts";

it("keeps the question only when one is needed", () => {
  expect(followupQuestion({ needed: true, question: "누구의 요청인가요?" })).toBe(
    "누구의 요청인가요?",
  );
  expect(followupQuestion({ needed: false, question: null })).toBeNull();
  expect(followupQuestion({ needed: false, question: "묻지 않을 질문" })).toBeNull();
});
it.each([null, ""])("rejects a needed follow-up without a question (%j)", (question) => {
  expect(() => followupQuestion({ needed: true, question })).toThrow();
});
