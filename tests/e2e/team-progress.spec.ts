import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { signUpAndVerify, usePersonalSession } from "./helpers";

test("admins see the progress tab with each task's step; members do not", async ({
  page,
  browser,
}) => {
  await signUpAndVerify(page, undefined, "진행 담당자", false);
  await page.getByLabel("팀 이름").fill("진행 검증 팀");
  await page.getByRole("button", { name: "팀 문서함 만들기" }).click();
  await page.getByRole("link", { name: "새 업무 등록" }).click();
  await page.getByLabel("업무 제목").fill("진행을 볼 업무");
  await page
    .getByLabel("업무 내용", { exact: true })
    .fill("승인을 확인한 뒤 계정을 발급하고 결과를 기록합니다. ".repeat(10));
  await page.getByRole("button", { name: "업무 등록", exact: true }).click();
  await expect(page.getByRole("heading", { name: "진행을 볼 업무" })).toBeVisible();
  const sourceUrl = page.url();
  const teamId = (await (await page.request.get("/api/workspaces")).json()).find(
    (workspace: { current: boolean }) => workspace.current,
  ).id as string;

  await usePersonalSession(page);
  await page.goto(`/teams/${teamId}?tab=progress`);
  await page.getByRole("tab", { name: "진행 현황" }).click();
  await expect(page).toHaveURL(/\?tab=progress$/);
  const row = page.getByRole("row").filter({ hasText: "진행을 볼 업무" });
  await expect(row.getByText("진행 담당자", { exact: true })).toBeVisible();
  // 원본은 끝났고 매뉴얼이 없으니 초안이 진행 중이다.
  await expect(row.getByRole("listitem").filter({ hasText: "원본" })).toContainText("끝남");
  await expect(row.getByRole("listitem").filter({ hasText: "질문" })).toContainText("끝남");
  await expect(row.getByRole("listitem").filter({ hasText: "초안" })).toContainText("진행 중");
  await expect(row.getByRole("listitem").filter({ hasText: "게시" })).toContainText("전");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // 개인 세션에서 들어와도 팀 정렬을 마친 링크는 그 팀의 실제 업무를 연다.
  await expect(page.getByRole("link", { name: "새 업무 등록", exact: true })).toBeVisible();
  await row.getByRole("link", { name: "진행을 볼 업무", exact: true }).click();
  await expect(page).toHaveURL(sourceUrl);
  await expect(page.getByRole("heading", { name: "진행을 볼 업무" })).toBeVisible();

  // 팀원에게는 탭이 없고, 주소로 열어도 업무 탭이 나온다.
  const context = await browser.newContext({ viewport: page.viewportSize() });
  const other = await context.newPage();
  await signUpAndVerify(other, undefined, "신입", false);
  const invitee = await (await other.request.get("/api/me")).json();
  const invited = await page.request.post(`/api/workspaces/${teamId}/invites`, {
    headers: { Origin: new URL(page.url()).origin },
    data: { email: invitee.email },
  });
  expect(invited.status()).toBe(201);
  const { E2E_MAIL_DIR: dir = "" } = process.env;
  const file = readdirSync(dir)
    .filter((name) => name.endsWith(`-${invitee.email}.txt`))
    .sort()
    .at(-1);
  const link = file
    ? readFileSync(join(dir, file), "utf8").match(/https?:\/\/\S+\/invite#\S+/)?.[0]
    : undefined;
  if (!link) throw new Error("Missing synthetic invite");
  await other.goto(link);
  await expect(other).toHaveURL(new RegExp(`/teams/${teamId}$`));
  await other.goto(`/teams/${teamId}?tab=progress`);
  await expect(other.getByRole("tab", { name: "팀원·초대" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(other.getByRole("tab", { name: "진행 현황" })).toHaveCount(0);
  expect((await other.request.get(`/api/workspaces/${teamId}/progress`)).status()).toBe(403);
  await context.close();
});

for (const phase of ["workspace list", "workspace switch", "list failure", "switch failure"]) {
  test(`progress work links wait for session alignment: ${phase}`, async ({ page }) => {
    const teamId = "50000000-0000-4000-8000-000000000001";
    const workId = "50000000-0000-4000-8000-000000000003";
    const currentWorkspace = { id: teamId, name: "합성 진행 팀", role: "admin", current: true };
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached = false;
    let aligned = false;
    await page.route("**/api/**", async (route) => {
      const path = new URL(route.request().url()).pathname;
      const failure = () =>
        route.fulfill({
          status: 503,
          json: {
            error: { code: "unavailable", message: "합성 세션 확인 실패", retryable: false },
          },
        });
      if (path === "/api/session/workspace") {
        expect(route.request().postDataJSON()).toEqual({ workspaceId: teamId });
        reached = true;
        await gate;
        if (phase === "switch failure") return failure();
        aligned = true;
        return route.fulfill({ json: { ok: true } });
      }
      if (route.request().method() !== "GET") throw new Error("Unexpected progress mutation");
      if (path === "/api/workspaces") {
        if (aligned) return route.fulfill({ json: [currentWorkspace] });
        if (phase === "workspace switch" || phase === "switch failure")
          return route.fulfill({ json: [{ ...currentWorkspace, current: false }] });
        reached = true;
        await gate;
        if (phase === "list failure") return failure();
        return route.fulfill({ json: [currentWorkspace] });
      }
      if (path === "/api/me") return route.fulfill({ json: { name: "합성 담당자", admin: false } });
      if (path === `/api/workspaces/${teamId}/members`)
        return route.fulfill({
          json: { id: teamId, name: "합성 진행 팀", role: "admin", members: [], invites: [] },
        });
      if (path === `/api/workspaces/${teamId}/progress`)
        return route.fulfill({
          json: {
            works: [
              {
                id: workId,
                title: "정렬 뒤 열 업무",
                manualTitle: null,
                createdByName: "합성 담당자",
                revision: 1,
                revisionAt: "2026-11-30T00:00:00.000Z",
                openQuestions: 0,
                manualId: null,
                publishedVersion: null,
                needsReview: false,
                unpublishedChanges: false,
              },
            ],
            total: 1,
            nextCursor: null,
          },
        });
      throw new Error(`Unexpected progress read ${path}`);
    });
    try {
      await page.goto(`/teams/${teamId}?tab=progress`);
      const row = page.getByRole("rowheader", { name: "정렬 뒤 열 업무", exact: true });
      const link = row.getByRole("link");
      await expect(row).toBeVisible();
      await expect.poll(() => reached).toBe(true);
      await expect.soft(link).toHaveCount(0, { timeout: 1000 });
      release();
      if (phase === "list failure" || phase === "switch failure") {
        await expect(
          page.getByRole("alert").filter({ hasText: "합성 세션 확인 실패" }),
        ).toBeVisible();
        await expect(row).toBeVisible();
        await expect.soft(link).toHaveCount(0, { timeout: 1000 });
        aligned = true;
        await page.reload();
      }
      await expect(link).toBeVisible();
      await expect(link).toHaveAttribute("href", `/sources/${workId}`);
    } finally {
      release();
    }
  });
}
