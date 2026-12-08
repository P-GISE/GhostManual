import { expect, it } from "vitest";
import { progressStep, progressSteps, shownManualTitle } from "../../src/lib/task-state.ts";

const work = {
  id: "s",
  openQuestions: 0,
  manualId: null as string | null,
  publishedVersion: null as number | null,
  needsReview: false,
  unpublishedChanges: false,
};

it("names the step a task is waiting on", () => {
  expect(progressSteps[progressStep({ ...work, openQuestions: 2 })]).toBe("질문");
  // 답할 질문이 남아 있으면 매뉴얼이 있어도 질문 단계다.
  expect(progressSteps[progressStep({ ...work, openQuestions: 1, manualId: "m" })]).toBe("질문");
  expect(progressSteps[progressStep(work)]).toBe("초안");
  expect(progressSteps[progressStep({ ...work, manualId: "m" })]).toBe("검수");
  const published = { ...work, manualId: "m", publishedVersion: 1 };
  expect(progressSteps[progressStep({ ...published, needsReview: true })]).toBe("검수");
  expect(progressSteps[progressStep({ ...published, unpublishedChanges: true })]).toBe("검수");
  expect(progressStep(published)).toBe(progressSteps.length);
});

it("drops the draft suffix only when showing a published manual", () => {
  expect(shownManualTitle("정산 인수인계 매뉴얼(초안)", true)).toBe("정산 인수인계 매뉴얼");
  expect(shownManualTitle("정산 매뉴얼 (초안) ", true)).toBe("정산 매뉴얼");
  expect(shownManualTitle("정산 인수인계 매뉴얼(초안)", false)).toBe("정산 인수인계 매뉴얼(초안)");
  expect(shownManualTitle("(초안) 정산", true)).toBe("(초안) 정산");
  // 제목이 "(초안)"뿐이면 빈 제목이 되지 않게 그대로 둔다.
  expect(shownManualTitle("(초안)", true)).toBe("(초안)");
  expect(shownManualTitle(null, true)).toBeNull();
});
