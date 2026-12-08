import { expect, test } from "@playwright/test";
import { loadExample, openAsNewReader, signUpAndVerify, turnOnLinkSharing } from "./helpers";

test("prewritten example can be reviewed shared and searched without pretending live AI", async ({
  page,
  browser,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signUpAndVerify(page);
  await loadExample(page);
  await page.getByRole("link", { name: "신입 구성원 업무 계정 발급" }).first().click();
  await expect(page.getByText("미리 작성된 합성 예제", { exact: true })).toBeVisible();
  await page.getByLabel("원본과 업무 내용을 확인했습니다.").check();
  await page.getByLabel("미확인 항목이 남아 있음을 확인했습니다.").check();
  await page.getByRole("button", { name: "검수 완료·버전 게시" }).click();
  await expect(page.getByText("검수 완료 · 버전 1", { exact: true })).toBeVisible();
  const url = await turnOnLinkSharing(page);
  expect(url).toContain("/share#");
  const { context: reader, page: readerPage } = await openAsNewReader(
    browser,
    url,
    page.viewportSize(),
  );
  await expect(
    readerPage.getByRole("heading", { name: "신입 구성원 업무 계정 발급" }),
  ).toBeVisible();
  await expect(readerPage.getByRole("button", { name: "검수 완료·버전 게시" })).toHaveCount(0);
  await expect(readerPage).toHaveURL(/share$/);
  await readerPage.getByRole("button", { name: "질문하기", exact: true }).click();
  await readerPage
    .getByLabel("업무 질문", { exact: true })
    .fill("계정 발급 전에 무엇을 확인하나요?");
  await readerPage.getByRole("button", { name: "근거 찾아 질문하기" }).click();
  await expect(readerPage.getByText("AI 답변 이용 불가", { exact: true })).toBeVisible();
  await expect(readerPage.getByRole("heading", { name: "검색 결과", exact: true })).toBeVisible();
  const evidence = readerPage.locator("details").last();
  await evidence.locator("summary").click();
  await expect(evidence).toContainText("신입");
  await page.getByLabel("비공개", { exact: true }).check();
  await expect(page.getByLabel("읽기 전용 링크")).toHaveCount(0);
  await readerPage.reload();
  await expect(readerPage.getByRole("main").getByRole("alert")).toBeVisible();
  expect(errors).toEqual([]);
  await reader.close();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
test("source input remains available when AI is disabled", async ({ page }) => {
  await signUpAndVerify(page);
  await page.getByRole("link", { name: "새 업무 등록" }).click();
  await page.getByLabel("업무 제목").fill("HTML 원문 안전 표시");
  const text =
    "<script>window.injected=true</script>" + "승인을 확인하고 업무를 완료합니다. ".repeat(10);
  await page.getByLabel("업무 내용", { exact: true }).fill(text);
  await page.getByRole("button", { name: "업무 등록", exact: true }).click();
  await expect(page.getByRole("heading", { name: "HTML 원문 안전 표시" })).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "injected"))).toBeUndefined();
  await expect(page.getByText(text, { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(text, { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});

test("owner can revise a source then re-review the same manual", async ({ page }) => {
  await signUpAndVerify(page);
  await loadExample(page);
  await page.getByRole("link", { name: "신입 구성원 업무 계정 발급" }).first().click();
  await expect(
    page.getByRole("heading", { name: "신입 구성원 업무 계정 발급", level: 1 }),
  ).toBeVisible();
  const manualUrl = page.url();
  await page.getByRole("link", { name: "초안 수정", exact: true }).click();
  await page
    .getByLabel("업무 목적", { exact: true })
    .fill("후임자가 계정 발급을 완료하도록 안내합니다.");
  await page.getByRole("button", { name: "초안 저장", exact: true }).click();
  await expect(
    page.getByText("초안을 저장했습니다. 검수 후 게시할 수 있습니다.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "검수 화면", exact: true }).click();
  await page.getByLabel("원본과 업무 내용을 확인했습니다.").check();
  await page.getByLabel("미확인 항목이 남아 있음을 확인했습니다.").check();
  await page.getByRole("button", { name: "검수 완료·버전 게시" }).click();
  await expect(page.getByText("검수 완료 · 버전 1", { exact: true })).toBeVisible();
  await page.locator("details").first().locator("summary").click();
  await page.getByRole("link", { name: "원본 위치 보기", exact: true }).first().click();
  await page.getByRole("button", { name: "원본 수정", exact: true }).click();
  const input = page.getByLabel("원본 내용", { exact: true });
  await input.fill((await input.inputValue()) + " 새 절차: 발급 후 담당자가 기록합니다.");
  await page.getByRole("button", { name: "새 원본 버전 저장", exact: true }).click();
  await expect(page.getByText("글로 쓴 업무 · 버전 2", { exact: true })).toBeVisible();
  await page.goto(manualUrl);
  await expect(page.getByText("재검토 필요", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "초안 수정", exact: true }).click();
  await page
    .getByLabel("업무 목적", { exact: true })
    .fill("변경된 원본에 따라 발급과 기록을 확인합니다.");
  await page.getByLabel("변경된 원본과 초안의 모든 항목을 다시 확인했습니다.").check();
  await page.getByRole("button", { name: "초안 저장", exact: true }).click();
  await expect(
    page.getByText("초안을 저장했습니다. 검수 후 게시할 수 있습니다.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "검수 화면", exact: true }).click();
  await page.getByLabel("원본과 업무 내용을 확인했습니다.").check();
  await page.getByLabel("미확인 항목이 남아 있음을 확인했습니다.").check();
  await page.getByRole("button", { name: "검수 완료·버전 게시" }).click();
  await expect(page.getByText("검수 완료 · 버전 2", { exact: true })).toBeVisible();
  await expect(page.getByText("재검토 필요", { exact: true })).toHaveCount(0);
});

test("empty items are listed for the author and block publishing by name", async ({ page }) => {
  await signUpAndVerify(page);
  await loadExample(page);
  await page.getByRole("link", { name: "신입 구성원 업무 계정 발급" }).first().click();
  await page.getByRole("link", { name: "초안 수정", exact: true }).click();
  await page.getByLabel("완료 기준", { exact: true }).fill("");
  await page.getByLabel("주기", { exact: true }).fill("");
  // 예제 초안은 사용 시스템이 처음부터 비어 있다.
  await expect(page.getByRole("heading", { name: "채우지 못한 항목 3개" })).toBeVisible();
  await page.getByRole("button", { name: "주기 해당 없음" }).click();
  await expect(page.getByLabel("주기", { exact: true })).toHaveValue("해당 없음");
  await expect(page.getByRole("heading", { name: "채우지 못한 항목 2개" })).toBeVisible();
  await expect(page.getByRole("button", { name: "완료 기준 해당 없음" })).toHaveCount(0);
  await page.getByRole("button", { name: "완료 기준 답하기" }).click();
  await expect(page.getByLabel("완료 기준", { exact: true })).toBeFocused();
  await page.getByRole("button", { name: "초안 저장", exact: true }).click();
  await expect(
    page.getByText("초안을 저장했습니다. 검수 후 게시할 수 있습니다.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "검수 화면", exact: true }).click();
  await expect(page.getByText("비어 있는 항목: 완료 기준.", { exact: false })).toBeVisible();
  await page.getByLabel("원본과 업무 내용을 확인했습니다.").check();
  await page.getByLabel("미확인 항목이 남아 있음을 확인했습니다.").check();
  await expect(page.getByRole("button", { name: "검수 완료·버전 게시" })).toBeDisabled();
});

test("a published manual drops the draft suffix and says it was published", async ({ page }) => {
  await signUpAndVerify(page);
  await loadExample(page);
  await page.getByRole("link", { name: "신입 구성원 업무 계정 발급" }).first().click();
  await page.getByRole("link", { name: "초안 수정", exact: true }).click();
  await page.getByLabel("매뉴얼 제목", { exact: true }).fill("계정 발급 인수인계 매뉴얼(초안)");
  await page.getByRole("button", { name: "초안 저장", exact: true }).click();
  await expect(
    page.getByText("초안을 저장했습니다. 검수 후 게시할 수 있습니다.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "검수 화면", exact: true }).click();
  // 게시 전에는 "(초안)"이 그대로 보인다.
  await expect(
    page.getByRole("heading", { name: "계정 발급 인수인계 매뉴얼(초안)", level: 1, exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/게시를 마쳤습니다/)).toHaveCount(0);
  await page.goto("/library");
  await expect(
    page.getByRole("link", { name: "계정 발급 인수인계 매뉴얼(초안)", exact: true }).first(),
  ).toBeVisible();
  await page.goBack();
  await page.getByLabel("원본과 업무 내용을 확인했습니다.").check();
  await page.getByLabel("미확인 항목이 남아 있음을 확인했습니다.").check();
  await page.getByRole("button", { name: "검수 완료·버전 게시" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "버전 1 게시를 마쳤습니다." }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "계정 발급 인수인계 매뉴얼", level: 1, exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("계정 발급 인수인계 매뉴얼 · GhostManual");
  await page.goto("/library");
  await expect(
    page.getByRole("link", { name: "계정 발급 인수인계 매뉴얼", exact: true }).first(),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "계정 발급 인수인계 매뉴얼(초안)" })).toHaveCount(0);
  // 저장된 제목은 그대로라 수정 화면에는 남아 있다.
  await page.getByRole("link", { name: "계정 발급 인수인계 매뉴얼", exact: true }).first().click();
  await page.getByRole("link", { name: "초안 수정", exact: true }).click();
  await expect(page.getByLabel("매뉴얼 제목", { exact: true })).toHaveValue(
    "계정 발급 인수인계 매뉴얼(초안)",
  );
});
