import { expect, test } from "@playwright/test";
import { createTeam, signUpAndVerify, usePersonalSession } from "./helpers";

test("the tree view lists team, work and parts, previews the pick and remembers the view", async ({
  page,
}) => {
  await signUpAndVerify(page, undefined, "트리 담당자", false);
  await createTeam(page, "트리 팀");
  await page.goto("/sources/new");
  await page.getByLabel("자료 제목").fill("트리에서 볼 업무");
  await page
    .getByLabel("업무 내용", { exact: true })
    .fill("승인을 확인한 뒤 계정을 발급하고 결과를 기록합니다. ".repeat(10));
  await page.getByRole("button", { name: "원본 등록", exact: true }).click();
  await expect(page.getByRole("heading", { name: "트리에서 볼 업무" })).toBeVisible();
  const sourceUrl = page.url();

  await usePersonalSession(page);
  await page.goto("/library");
  // 처음에는 팀별 묶음으로 열린다.
  await expect(page.getByRole("region", { name: "트리 팀" })).toBeVisible();
  await page.getByRole("button", { name: "트리", exact: true }).click();
  const tree = page.getByRole("navigation", { name: "팀과 업무 트리" });
  const preview = page.getByRole("region", { name: "고른 항목" });
  await expect(page.getByRole("region", { name: "트리 팀" })).toHaveCount(0);

  // 할 일이 남은 첫 업무가 골라져 있고, 진행 단계와 할 일이 미리 보인다.
  await expect(tree.getByText("트리에서 볼 업무")).toBeVisible();
  await expect(preview.getByRole("heading", { name: "트리에서 볼 업무" })).toBeVisible();
  await expect(preview.getByText("내 문서함 › 트리 팀", { exact: true })).toBeVisible();
  await expect(preview.getByText("초안 진행 중")).toBeVisible();
  await expect(preview.getByRole("link", { name: "매뉴얼 만들기" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // 팀을 고르면 팀 정보가, 업무 아래 항목을 고르면 그 항목이 보인다.
  await tree.getByText("트리 팀", { exact: true }).click();
  await expect(preview.getByRole("heading", { name: "트리 팀" })).toBeVisible();
  await expect(preview.getByRole("link", { name: "팀원 초대" })).toBeVisible();
  // 팀 가지를 눌러 접혔으니 다시 펼친다.
  await tree.getByText("트리 팀", { exact: true }).click();
  await tree.getByText("트리에서 볼 업무").click();
  await tree.getByRole("button", { name: "원본 · 버전 1" }).click();
  await expect(preview.getByRole("heading", { name: "원본 · 버전 1" })).toBeVisible();

  // 고른 보기는 다시 들어와도 그대로다.
  await page.reload();
  await expect(tree).toBeVisible();

  // 다른 문서함을 보고 있었어도 미리보기의 단추는 그 팀으로 전환해 연다.
  await tree.getByText("트리에서 볼 업무").click();
  await preview.getByRole("link", { name: "업무 화면 열기" }).click();
  await expect(page).toHaveURL(sourceUrl);
  await expect(page.getByRole("heading", { name: "트리에서 볼 업무" })).toBeVisible();
});
