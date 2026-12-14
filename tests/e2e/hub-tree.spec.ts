import { expect, type Page, test } from "@playwright/test";
import { hubOverview, hubPersonalId, hubWork } from "../fixtures/hub-overview";
import { createTeam, signUpAndVerify, usePersonalSession } from "./helpers";

test("the tree view lists team, work and parts, previews the pick and remembers the view", async ({
  page,
}) => {
  await signUpAndVerify(page, undefined, "트리 담당자", false);
  await createTeam(page, "트리 팀");
  await page.goto("/sources/new");
  await page.getByLabel("업무 제목").fill("트리에서 볼 업무");
  await page
    .getByLabel("업무 내용", { exact: true })
    .fill("승인을 확인한 뒤 계정을 발급하고 결과를 기록합니다. ".repeat(10));
  await page.getByRole("button", { name: "업무 등록", exact: true }).click();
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

const soft = expect.configure({ soft: true, timeout: 1000 });
const secondTeamId = "30000000-0000-4000-8000-000000000005";

// Real Hub/HubTree rendering with bounded, deterministic overview pages; no session writes.
async function pagedTree(page: Page, personal: boolean) {
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") throw new Error("Tree paging must not write");
    if (url.pathname === "/api/me")
      return route.fulfill({ json: { name: "합성 담당자", admin: false } });
    if (url.pathname === "/api/workspaces") return route.fulfill({ json: [] });
    if (url.pathname !== "/api/overview") throw new Error("Unexpected tree read");
    const view = hubOverview();
    const next = url.searchParams.has("afterWork");
    const group = {
      ...view.teams[0],
      id: personal ? hubPersonalId : secondTeamId,
      name: "두 번째 팀",
      workCount: 11,
      matchingCount: 11,
      nextWorkCursor: next ? null : "second-page",
      works: Array.from({ length: next ? 1 : 10 }, (_, index) => ({
        ...hubWork,
        id: `40000000-0000-4000-8000-${String(next ? 11 : index + 1).padStart(12, "0")}`,
        title: `페이지 업무 ${next ? 11 : index + 1}`,
      })),
    };
    await route.fulfill({
      json: {
        ...view,
        counts: { all: 12, todo: 12, published: 0 },
        teams: personal ? view.teams : [...view.teams, group],
        personal: personal ? group : null,
      },
    });
  });
  await page.goto("/library");
  await page.getByRole("button", { name: "트리", exact: true }).click();
  const tree = page.getByRole("navigation", { name: "팀과 업무 트리" });
  await expect(tree).toBeVisible();
  return tree;
}

for (const personal of [false, true]) {
  test(`tree ${personal ? "personal" : "second team"} paging restores keyboard focus and replaces an absent pick`, async ({
    page,
  }) => {
    const tree = await pagedTree(page, personal);
    const groupName = personal ? "개인 업무" : "두 번째 팀";
    const summary = tree.locator("summary.team").filter({ hasText: groupName });
    const group = summary.locator("..");
    const preview = page.getByRole("region", { name: "고른 항목" });
    await group.getByText("페이지 업무 1", { exact: true }).click();
    await group.getByRole("button", { name: "원본 · 버전 1" }).click();
    await expect(preview.getByRole("heading", { name: "원본 · 버전 1" })).toBeVisible();

    const next = group.getByRole("button", { name: "다음 업무", exact: true });
    const previous = group.getByRole("button", { name: "이전 업무", exact: true });
    await expect(previous).toBeDisabled();
    await next.focus();
    await next.press("Enter");
    await expect(group.getByText("페이지 업무 11", { exact: true })).toBeVisible();
    await soft(summary).toBeFocused();
    await soft(summary).toHaveAttribute("aria-current", "true");
    await soft(preview.getByRole("heading", { name: groupName, exact: true })).toBeVisible();
    await expect(group.getByText("페이지 업무 1", { exact: true })).toHaveCount(0);

    await group.getByText("페이지 업무 11", { exact: true }).click();
    await expect(preview.getByRole("heading", { name: "페이지 업무 11" })).toBeVisible();
    await group.getByRole("button", { name: "처음 업무", exact: true }).press("Enter");
    await expect(group.getByText("페이지 업무 1", { exact: true })).toBeVisible();
    await soft(summary).toBeFocused();
    await soft(preview.getByRole("heading", { name: groupName, exact: true })).toBeVisible();
    await expect(group.getByRole("button", { name: "처음 업무", exact: true })).toBeDisabled();
    await next.press("Enter");
    await expect(previous).toBeEnabled();
    await previous.press("Enter");
    await expect(group.getByText("페이지 업무 1", { exact: true })).toBeVisible();
    await expect(previous).toBeDisabled();
    await expect(summary).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}

test("tree paging another group preserves the visible work and its selected part", async ({
  page,
}) => {
  const tree = await pagedTree(page, false);
  const preview = page.getByRole("region", { name: "고른 항목" });
  const first = tree.locator("summary.team").filter({ hasText: "합성 업무 팀" }).locator("..");
  const second = tree.locator("summary.team").filter({ hasText: "두 번째 팀" }).locator("..");
  await first.getByText(hubWork.title, { exact: true }).click();
  const source = first.getByRole("button", { name: "원본 · 버전 1" });
  await source.click();
  await second.getByRole("button", { name: "다음 업무", exact: true }).press("Enter");
  await expect(second.getByText("페이지 업무 11", { exact: true })).toBeVisible();
  await expect(source).toHaveAttribute("aria-current", "true");
  await expect(preview.getByRole("heading", { name: "원본 · 버전 1" })).toBeVisible();
  await expect(preview.getByText(`내 문서함 › 합성 업무 팀 › ${hubWork.title}`)).toBeVisible();
  await second.getByRole("button", { name: "처음 업무", exact: true }).press("Enter");
  await expect(second.getByText("페이지 업무 1", { exact: true })).toBeVisible();
  await expect(source).toHaveAttribute("aria-current", "true");
  await expect(preview.getByRole("heading", { name: "원본 · 버전 1" })).toBeVisible();
});
