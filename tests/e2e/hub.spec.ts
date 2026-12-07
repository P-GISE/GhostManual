import { expect, test } from "@playwright/test";
import { createTeam, signUpAndVerify, usePersonalSession } from "./helpers";

test("my library shows every team's work and opens it in the right team", async ({ page }) => {
  await signUpAndVerify(page, undefined, "허브 담당자", false);
  await page
    .getByRole("navigation", { name: "주 메뉴" })
    .getByRole("link", { name: "내 문서함" })
    .click();
  await expect(page.getByRole("heading", { name: "내 문서함", level: 1 })).toBeVisible();
  // 팀도 개인 업무도 없으면 팀 만들기부터 안내한다.
  await expect(page.getByRole("heading", { name: "팀 문서함을 만들어 시작하세요" })).toBeVisible();
  await page.getByLabel("팀 이름").fill("허브 팀");
  await page.getByRole("button", { name: "팀 문서함 만들기" }).click();
  await page.getByRole("link", { name: "새 업무 등록" }).click();
  await page.getByLabel("업무 제목").fill("허브에서 볼 업무");
  await page
    .getByLabel("업무 내용", { exact: true })
    .fill("승인을 확인한 뒤 계정을 발급하고 결과를 기록합니다. ".repeat(10));
  await page.getByRole("button", { name: "업무 등록", exact: true }).click();
  await expect(page.getByRole("heading", { name: "허브에서 볼 업무" })).toBeVisible();
  const sourceUrl = page.url();

  // 세션을 개인 문서함으로 돌려 놓아도 내 문서함에는 팀의 업무가 보인다.
  await usePersonalSession(page);
  await page.goto("/library");
  const team = page.getByRole("region", { name: "허브 팀" });
  await expect(team.getByText("팀원 1명 · 업무 1개", { exact: true })).toBeVisible();
  await expect(team.getByRole("link", { name: "허브에서 볼 업무" })).toBeVisible();
  await expect(team.getByText("올린 사람 허브 담당자", { exact: true })).toBeVisible();
  await expect(team.getByText("매뉴얼 없음", { exact: true })).toBeVisible();
  // 초대와 팀 화면 단추는 내 문서함에 두지 않는다. 팀 이름을 눌러 팀 화면에서 한다.
  await expect(team.getByRole("link", { name: "허브 팀 팀원 초대" })).toHaveCount(0);
  await expect(team.getByRole("link", { name: "허브 팀", exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  // 찾기와 거르기는 모든 팀에 한 번에 적용된다.
  await page.getByLabel("업무 검색").fill("없는 이름");
  await expect(
    page.getByText("조건에 맞는 업무가 없습니다.", { exact: true }).first(),
  ).toBeVisible();
  await page.getByLabel("업무 검색").fill("허브에서");
  await page.getByRole("button", { name: "게시됨 0" }).click();
  await expect(
    page.getByText("조건에 맞는 업무가 없습니다.", { exact: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "내가 할 일 1" }).click();

  // 다른 문서함을 보고 있었어도 업무를 누르면 그 팀으로 전환해 연다.
  await team.getByRole("link", { name: "허브에서 볼 업무" }).click();
  await expect(page).toHaveURL(sourceUrl);
  await expect(page.getByRole("heading", { name: "허브에서 볼 업무" })).toBeVisible();
  // 업무 화면 머리의 위치 표시가 지금 어느 팀인지 알려 준다.
  await expect(page.locator(".crumb")).toHaveText("현재 위치: 내 문서함 › 허브 팀");
});

test("registering a work with an existing title warns before creating it", async ({ page }) => {
  await signUpAndVerify(page, undefined, "제목 담당자", false);
  await createTeam(page, "제목 팀");
  const fill = async () => {
    await page.goto("/sources/new");
    await page.getByLabel("업무 제목").fill("같은 제목 업무");
    await page
      .getByLabel("업무 내용", { exact: true })
      .fill("승인을 확인한 뒤 계정을 발급하고 결과를 기록합니다. ".repeat(10));
    await page.getByRole("button", { name: "업무 등록", exact: true }).click();
  };
  await fill();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}$/);
  const first = page.url();
  await fill();
  await expect(page.getByText("같은 제목의 업무가 이미 있습니다.")).toBeVisible();
  await page.getByLabel("업무 제목").fill("같은 제목 업무 2");
  await expect(page.getByRole("button", { name: "업무 등록", exact: true })).toBeVisible();
  await expect(page.getByText("같은 제목의 업무가 이미 있습니다.")).toHaveCount(0);
  await page.getByLabel("업무 제목").fill("같은 제목 업무");
  await page.getByRole("button", { name: "업무 등록", exact: true }).click();
  await expect(page.getByText("같은 제목의 업무가 이미 있습니다.")).toBeVisible();
  await page.getByRole("button", { name: "같은 제목으로 등록" }).click();
  await expect(page).toHaveURL(/\/sources\/[0-9a-f-]{36}$/);
  expect(page.url()).not.toBe(first);
  const listed = await page.request.get("/api/sources");
  expect(listed.status()).toBe(200);
  expect(((await listed.json()) as unknown[]).length).toBe(2);
});

test("a blank account name explains why save is disabled", async ({ page }) => {
  await signUpAndVerify(page, undefined, "이름 안내 담당자", false);
  await page.goto("/account");
  await page.getByLabel("이름").fill(" ");
  await expect(
    page.getByRole("status").filter({ hasText: "이름을 입력해야 저장할 수 있습니다." }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "저장", exact: true })).toBeDisabled();
  await page.getByLabel("이름").fill("합성 변경 이름");
  await expect(page.getByText("이름을 입력해야 저장할 수 있습니다.")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "저장", exact: true })).toBeEnabled();
});

for (const timing of ["before-warning", "after-warning"] as const) {
  test(`duplicate title confirmation keeps its team when another tab switches ${timing}`, async ({
    page,
    context,
  }, testInfo) => {
    await signUpAndVerify(page, undefined, "중복 등록 경합 담당자", false);
    const selected = await createTeam(page, "중복 표시 팀");
    const other = await createTeam(page, "중복 다른 탭 팀");
    const secondTab = await context.newPage();
    await secondTab.goto("/library");
    const headers = { Origin: new URL(page.url()).origin };
    const switchTo = async (workspaceId: string) => {
      const switched = await secondTab.request.post("/api/session/workspace", {
        headers,
        data: { workspaceId },
      });
      expect(switched.status()).toBe(200);
    };
    const sourceCount = async () => {
      const listed = await secondTab.request.get("/api/sources");
      expect(listed.status()).toBe(200);
      return ((await listed.json()) as unknown[]).length;
    };
    const title = "중복 확인 합성 업무";
    const text = "합성 업무를 확인하고 승인 절차와 완료 결과를 기록합니다. ".repeat(10);
    let releaseLookup = () => {};
    const lookupGate = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    let lookupFetched = false;
    let lookupStatus = 0;
    let lookupIntent: string | undefined;
    const lookupUrl = (url: URL) =>
      url.pathname === "/api/overview" &&
      url.searchParams.get("query") === title &&
      url.searchParams.get("workspaceId") === selected;
    try {
      await switchTo(selected);
      const seeded = await secondTab.request.post("/api/sources", {
        headers,
        data: { title, text },
      });
      expect(seeded.status()).toBe(201);
      expect(await sourceCount()).toBe(1);
      await page.goto("/sources/new");
      await expect(
        page.locator(".crumb").getByRole("link", { name: "중복 표시 팀" }),
      ).toBeVisible();
      await page.getByLabel("업무 제목", { exact: true }).fill(title);
      await page.getByLabel("업무 내용", { exact: true }).fill(text);
      if (timing === "before-warning") {
        // Delay only delivery of the real, authorized A response; no API data is fabricated.
        await page.route(lookupUrl, async (route) => {
          const response = await route.fetch();
          lookupStatus = response.status();
          lookupIntent = route.request().headers()["x-ghost-workspace-id"];
          lookupFetched = true;
          await lookupGate;
          await route.fulfill({ response });
        });
      }
      await page.getByRole("button", { name: "업무 등록", exact: true }).click();
      if (timing === "before-warning") {
        await expect.poll(() => lookupFetched).toBe(true);
        expect(lookupStatus).toBe(200);
        expect(lookupIntent).toBe(selected);
        await switchTo(other);
        expect(await sourceCount()).toBe(0);
        releaseLookup();
        await expect(page.getByText("같은 제목의 업무가 이미 있습니다.")).toBeVisible();
      } else {
        await expect(page.getByText("같은 제목의 업무가 이미 있습니다.")).toBeVisible();
        await switchTo(other);
        expect(await sourceCount()).toBe(0);
      }
      await expect(
        page.locator(".crumb").getByRole("link", { name: "중복 표시 팀" }),
      ).toBeVisible();
      const pending = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === "/api/sources" &&
          response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "같은 제목으로 등록" }).click();
      const response = await pending;
      const errorCode = ((await response.json()) as { error?: { code?: string } }).error?.code;
      const otherAfter = await sourceCount();
      await switchTo(selected);
      const selectedAfter = await sourceCount();
      await testInfo.attach(`duplicate-confirm-workspace-intent-${timing}.json`, {
        body: JSON.stringify({
          timing,
          status: response.status(),
          errorCode,
          intentMatches: response.request().headers()["x-ghost-workspace-id"] === selected,
          cacheControl: response.headers()["cache-control"],
          selectedSourcesAfter: selectedAfter,
          otherSourcesAfter: otherAfter,
        }),
        contentType: "application/json",
      });
      expect.soft(otherAfter).toBe(0);
      expect.soft(selectedAfter).toBe(1);
      expect.soft(errorCode).toBe("workspace_changed");
      expect(response.status()).toBe(409);
      expect(response.request().headers()["x-ghost-workspace-id"]).toBe(selected);
      expect(response.headers()["cache-control"]).toContain("private");
      expect(response.headers()["cache-control"]).toContain("no-store");
      await expect(page).toHaveURL(/\/sources\/new$/);
      await expect(
        page.getByRole("alert").filter({ hasText: "문서함이 바뀌었습니다." }),
      ).toBeVisible();
      await expect(page.getByLabel("업무 제목", { exact: true })).toHaveValue(title);
      await expect(page.getByLabel("업무 내용", { exact: true })).toHaveValue(text);
    } finally {
      releaseLookup();
      await page.unroute(lookupUrl);
      await secondTab.close();
    }
  });
}
