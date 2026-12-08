import { expect, test } from "@playwright/test";
import { signUpAndVerify } from "./helpers";

// E2E 서버는 AI를 끈 채로 돈다. 후속 질문 판단과 저장 응답을 고정해 화면만 본다.
test("a thin answer gets one follow-up that can be answered or passed over", async ({ page }) => {
  await signUpAndVerify(page);
  await page.goto("/sources/new");
  await page.getByLabel("업무 제목").fill("월간 정산");
  await page
    .getByLabel(/엑셀·TXT·Markdown 파일/)
    .setInputFiles("tests/fixtures/xlsx/정산_1029.xlsx");
  await page.getByRole("button", { name: "업무 등록" }).click();
  const card = page.getByRole("group", { name: "이 파일은 어떤 업무를 위한 것인가요?" });
  await expect(card).toBeVisible();

  const question = "누구의 요청이었고, 언제 다시 해야 하나요?";
  let saved: Record<string, unknown> = {};
  const judge = Promise.withResolvers<void>();
  await page.route("**/questions/*/followup", async (route) => {
    if (route.request().method() === "POST") {
      await judge.promise;
      saved = {
        ...saved,
        followupChecked: true,
        followup: { question, answer: null, skipped: false },
      };
    } else {
      const body = route.request().postDataJSON() as { answer?: string };
      saved = {
        ...saved,
        followup: { question, answer: body.answer ?? null, skipped: !body.answer },
      };
    }
    await route.fulfill({ json: saved });
  });
  page.on("response", async (response) => {
    if (response.request().method() === "PUT" && /\/questions\/[^/]+$/.test(response.url()))
      saved = (await response.json()) as Record<string, unknown>;
  });

  await card.getByLabel("답변", { exact: true }).fill("요청 받아서 수정함");
  await card.getByRole("button", { name: "답변 저장" }).click();
  // 답은 바로 저장되고, 판단을 기다리는 동안 안내가 보인다.
  await expect(card.getByText("요청 받아서 수정함")).toBeVisible();
  await expect(card.getByText("답을 확인하고 있습니다.")).toBeVisible();
  judge.resolve();

  const followup = card.getByRole("group", { name: `추가 확인: ${question}` });
  await expect(followup.getByText("한 가지만 더 여쭙니다")).toBeVisible();
  await expect(followup.getByText("추가 확인(선택)")).toBeVisible();
  await expect(card.getByText("답을 확인하고 있습니다.")).toHaveCount(0);
  await expect(page.getByText("추가 확인(선택) 1개가 있습니다.")).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: "추가 질문이 생겼습니다" })).toHaveCount(
    1,
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await followup.getByLabel("추가 확인 답").fill("재무팀장 요청이고 매월 5일에 다시 합니다.");
  await followup.getByRole("button", { name: "추가 확인 저장" }).click();
  await expect(followup.getByText("재무팀장 요청이고 매월 5일에 다시 합니다.")).toBeVisible();
  await expect(followup.getByText("추가 확인(선택)")).toHaveCount(0);
  await expect(page.getByText("추가 확인(선택) 1개가 있습니다.")).toHaveCount(0);
  // 답을 저장하면 앞서 읽어 준 "추가 질문이 생겼습니다" 안내도 지운다.
  await expect(page.getByRole("status").filter({ hasText: "추가 질문이 생겼습니다" })).toHaveCount(
    0,
  );

  await followup.getByRole("button", { name: "추가 확인 수정" }).click();
  await followup.getByRole("button", { name: "넘어가기" }).click();
  await expect(followup.getByText("넘어감")).toBeVisible();
});

test("nothing extra appears when the answer cannot be judged", async ({ page }) => {
  await signUpAndVerify(page);
  await page.goto("/sources/new");
  await page.getByLabel("업무 제목").fill("월간 정산");
  await page
    .getByLabel(/엑셀·TXT·Markdown 파일/)
    .setInputFiles("tests/fixtures/xlsx/정산_1029.xlsx");
  await page.getByRole("button", { name: "업무 등록" }).click();
  const card = page.getByRole("group", { name: "이 파일은 어떤 업무를 위한 것인가요?" });
  const judged = page.waitForResponse(
    (response) => response.request().method() === "POST" && response.url().endsWith("/followup"),
  );
  await card.getByLabel("답변", { exact: true }).fill("요청 받아서 수정함");
  await card.getByRole("button", { name: "답변 저장" }).click();
  // AI가 꺼져 있어도 판단 요청은 200으로 끝나고 화면에는 아무것도 더해지지 않는다.
  expect((await judged).status()).toBe(200);
  await expect(card.getByText("답을 확인하고 있습니다.")).toHaveCount(0);
  await expect(card.getByText("한 가지만 더 여쭙니다")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "고치기" })).toBeVisible();
});

test("a delayed follow-up preserves an unsaved original answer and its focus", async ({ page }) => {
  await signUpAndVerify(page);
  await page.goto("/sources/new");
  await page.getByLabel("업무 제목").fill("후속 판단 중 답변 수정");
  await page
    .getByLabel(/엑셀·TXT·Markdown 파일/)
    .setInputFiles("tests/fixtures/xlsx/정산_1029.xlsx");
  await page.getByRole("button", { name: "업무 등록" }).click();
  const card = page.getByRole("group", { name: "이 파일은 어떤 업무를 위한 것인가요?" });
  const question = "누구의 요청이었고, 언제 다시 해야 하나요?";
  const judgeStarted = Promise.withResolvers<void>();
  const judge = Promise.withResolvers<void>();
  let saved: Record<string, unknown> = {};
  await page.route(/\/questions\/[^/]+$/, async (route) => {
    const response = await route.fetch();
    saved = (await response.json()) as Record<string, unknown>;
    await route.fulfill({ response, json: saved });
  });
  await page.route("**/questions/*/followup", async (route) => {
    if (route.request().method() === "POST") {
      judgeStarted.resolve();
      await judge.promise;
      saved = {
        ...saved,
        followupChecked: true,
        followup: { question, answer: null, skipped: false },
      };
    } else {
      const body = route.request().postDataJSON() as { answer?: string };
      saved = {
        ...saved,
        followup: { question, answer: body.answer ?? null, skipped: !body.answer },
      };
    }
    await route.fulfill({ json: saved });
  });

  await card.getByLabel("답변", { exact: true }).fill("요청 받아서 수정함");
  await card.getByRole("button", { name: "답변 저장" }).click();
  await judgeStarted.promise;
  await expect(card.getByText("답을 확인하고 있습니다.")).toBeVisible();
  await card.getByRole("button", { name: "고치기", exact: true }).click();
  const draft = card.getByLabel("답변", { exact: true });
  const unsaved = "재무팀장 요청으로 매월 거래 내역을 확인합니다. 아직 저장하지 않은 설명입니다.";
  await draft.fill(unsaved);
  await expect(draft).toBeFocused();
  judge.resolve();

  const followup = card.getByRole("group", { name: `추가 확인: ${question}` });
  await expect(followup.getByLabel("추가 확인 답")).toBeVisible();
  await expect(card.getByText("답을 확인하고 있습니다.")).toHaveCount(0);
  await expect(draft).toHaveValue(unsaved);
  await expect(draft).toBeFocused();

  await followup.getByLabel("추가 확인 답").fill("재무팀장 요청이고 매월 5일에 다시 합니다.");
  await followup.getByRole("button", { name: "추가 확인 저장" }).click();
  await expect(followup.getByText("재무팀장 요청이고 매월 5일에 다시 합니다.")).toBeVisible();
  await expect(draft).toHaveValue(unsaved);
  await followup.getByRole("button", { name: "추가 확인 수정" }).click();
  await followup.getByRole("button", { name: "넘어가기" }).click();
  await expect(followup.getByText("넘어감")).toBeVisible();
  await expect(draft).toHaveValue(unsaved);

  await card.getByRole("button", { name: "답변 저장", exact: true }).click();
  await expect(card.getByText(unsaved, { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "고치기", exact: true })).toBeVisible();
});
