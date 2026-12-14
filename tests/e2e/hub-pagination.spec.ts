import { expect, test } from "@playwright/test";
import {
  filteredHub,
  hubOverview,
  hubPersonalId,
  hubTeamId,
  hubWork,
} from "../fixtures/hub-overview";

const otherId = "30000000-0000-4000-8000-000000000005";

for (const action of ["page", "switch"] as const) {
  test(`session loss while attempting to ${action} hides old work and offers login`, async ({
    page,
  }) => {
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/me")
        return route.fulfill({ json: { name: "합성 담당자", admin: false } });
      if (url.pathname === "/api/workspaces") return route.fulfill({ json: [] });
      if (url.pathname === "/api/session/workspace" || url.searchParams.has("workspaceId"))
        return route.fulfill({
          status: 401,
          json: { error: { code: "unauthorized", message: "로그인이 필요합니다." } },
        });
      const view = hubOverview();
      return route.fulfill({
        json: {
          ...view,
          teams: [
            { ...view.teams[0], workCount: 11, matchingCount: 11, nextWorkCursor: "next-work" },
          ],
        },
      });
    });
    await page.goto("/library");
    const item = page.getByRole("link", { name: hubWork.title, exact: true });
    await expect(item).toBeVisible();
    if (action === "page")
      await page.getByRole("button", { name: "다음 업무", exact: true }).click();
    else await item.click();
    await expect(page.getByRole("link", { name: "로그인 화면으로" })).toBeVisible();
    await expect(item).toHaveCount(0);
    await expect(page.getByRole("button", { name: "다시 불러오기", exact: true })).toHaveCount(0);
  });

  test(`lost team access during ${action} clears the stale page and refreshes the library`, async ({
    page,
  }) => {
    let removed = false;
    let refreshes = 0;
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === "/api/me")
        return route.fulfill({ json: { name: "합성 담당자", admin: false } });
      if (url.pathname === "/api/workspaces") return route.fulfill({ json: [] });
      if (url.pathname === "/api/session/workspace" || url.searchParams.has("workspaceId")) {
        removed = true;
        return route.fulfill({
          status: 404,
          json: { error: { code: "not_found", message: "문서함을 찾을 수 없습니다." } },
        });
      }
      if (url.pathname !== "/api/overview") throw new Error("Unexpected request");
      const view = hubOverview();
      if (url.searchParams.has("afterTeam"))
        return route.fulfill({
          json: {
            ...view,
            teams: [
              {
                ...view.teams[0],
                id: otherId,
                workCount: 11,
                matchingCount: 11,
                nextWorkCursor: "next-work",
              },
            ],
          },
        });
      if (removed) {
        refreshes++;
        if (action === "page" && refreshes === 1)
          return route.fulfill({
            status: 404,
            json: { error: { code: "not_found", message: "문서함 목록 조회 실패" } },
          });
      }
      view.teams[0].name = "남은 팀";
      view.teams[0].works[0].title = "남은 업무";
      return route.fulfill({ json: { ...view, nextTeamCursor: removed ? null : hubTeamId } });
    });
    await page.goto("/library");
    await page.getByRole("button", { name: "다음 문서함", exact: true }).click();
    const item = page.getByRole("link", { name: hubWork.title, exact: true });
    await expect(item).toBeVisible();
    if (action === "page") {
      await page.getByRole("button", { name: "다음 업무", exact: true }).click();
      await expect(page.getByRole("main").getByRole("alert")).toContainText(
        "문서함 목록 조회 실패",
      );
      await expect(item).toHaveCount(0);
      expect(refreshes).toBe(1);
      await page.getByRole("button", { name: "다시 불러오기", exact: true }).click();
    } else {
      await item.click();
      await expect(page.getByRole("main").getByRole("alert")).toContainText(
        "팀 문서함을 열 수 없습니다",
      );
    }
    await expect(page.getByRole("region", { name: "남은 팀", exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "합성 업무 팀", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "이전 문서함", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "로그인 화면으로" })).toHaveCount(0);
    expect(refreshes).toBe(action === "page" ? 2 : 1);
  });
}

test("library replaces team/work pages and searches across unloaded teams", async ({ page }) => {
  const requests: URL[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") throw new Error("Paging must not write");
    let body: unknown;
    if (url.pathname === "/api/me") body = { name: "합성 담당자", admin: false };
    else if (url.pathname === "/api/workspaces")
      body = [{ id: hubPersonalId, name: null, role: null, current: true }];
    else if (url.pathname === "/api/overview") {
      requests.push(url);
      const view = hubOverview();
      view.teams[0].workCount = 11;
      view.teams[0].matchingCount = 11;
      body = {
        ...view,
        counts: { all: 12, todo: 12, published: 0 },
        nextTeamCursor: hubTeamId,
        teams: [{ ...view.teams[0], nextWorkCursor: "next-work" }],
      };
      if (url.searchParams.has("afterWork"))
        body = {
          ...view,
          teams: [{ ...view.teams[0], works: [{ ...hubWork, title: "마지막 페이지 업무" }] }],
        };
      else if (url.searchParams.has("afterTeam") || url.searchParams.get("query") === "마지막 팀")
        body = {
          ...view,
          nextTeamCursor: null,
          teams: [
            {
              ...view.teams[0],
              id: otherId,
              name: "마지막 팀",
              works: [{ ...hubWork, title: "마지막 팀 업무" }],
            },
          ],
        };
    } else throw new Error(`Unexpected read ${url.pathname}`);
    await route.fulfill({ json: body });
  });
  await page.goto("/library");
  const first = page.getByRole("region", { name: "합성 업무 팀" });
  const nextWork = first.getByRole("button", { name: "다음 업무", exact: true });
  await nextWork.focus();
  await nextWork.press("Enter");
  await expect(first.getByRole("link", { name: "마지막 페이지 업무", exact: true })).toBeVisible();
  await expect(first.getByRole("heading", { name: "합성 업무 팀", exact: true })).toBeFocused();
  await expect(first.getByRole("link", { name: hubWork.title, exact: true })).toHaveCount(0);
  expect(requests.at(-1)?.searchParams.get("workspaceId")).toBe(hubTeamId);
  expect(requests.at(-1)?.searchParams.get("afterWork")).toBe("next-work");
  await first.getByRole("button", { name: "처음 업무", exact: true }).click();
  await expect(first.getByRole("link", { name: hubWork.title, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "다음 문서함", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "내 문서함", level: 1 })).toBeFocused();
  await expect(page.getByRole("region", { name: "마지막 팀", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "합성 업무 팀", exact: true })).toHaveCount(0);
  expect(requests.at(-1)?.searchParams.get("afterTeam")).toBe(hubTeamId);
  await page.getByRole("button", { name: "이전 문서함", exact: true }).click();
  await expect(first).toBeVisible();
  await page.getByLabel("업무 검색").fill("마지막 팀");
  await expect(page.getByRole("region", { name: "마지막 팀", exact: true })).toBeVisible();
  expect(requests.at(-1)?.searchParams.get("afterTeam")).toBeNull();
});

test("work history is independent per group, survives a failed back request and resets on search", async ({
  page,
}) => {
  let failBack = false;
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") throw new Error("Paging must not write");
    if (url.pathname === "/api/me")
      return route.fulfill({ json: { name: "합성 담당자", admin: false } });
    if (url.pathname === "/api/workspaces") return route.fulfill({ json: [] });
    if (url.pathname !== "/api/overview") throw new Error("Unexpected read");
    const cursor = url.searchParams.get("afterWork");
    if (failBack && cursor === "second") {
      failBack = false;
      return route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "이전 업무 조회 실패", retryable: false } },
      });
    }
    const view = hubOverview();
    const number = cursor === "third" ? 3 : cursor === "second" ? 2 : 1;
    const team = (id: string, name: string) => ({
      ...view.teams[0],
      id,
      name,
      workCount: 21,
      matchingCount: 21,
      works: [{ ...hubWork, title: `${name} 업무 ${number}` }],
      nextWorkCursor: number === 1 ? "second" : number === 2 ? "third" : null,
    });
    await route.fulfill({
      json: {
        ...view,
        counts: { all: 42, todo: 42, published: 0 },
        teams: [team(hubTeamId, "가팀"), team(otherId, "나팀")],
      },
    });
  });
  await page.goto("/library");
  const group = page.getByRole("region", { name: "가팀", exact: true });
  const other = page.getByRole("region", { name: "나팀", exact: true });
  const previous = group.getByRole("button", { name: "이전 업무" });
  const next = group.getByRole("button", { name: "다음 업무" });
  await expect(previous).toBeDisabled();
  await next.click();
  await expect(group.getByText("가팀 업무 2", { exact: true })).toBeVisible();
  await other.getByRole("button", { name: "다음 업무" }).click();
  await next.click();
  await expect(group.getByText("가팀 업무 3", { exact: true })).toBeVisible();
  failBack = true;
  await previous.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("이전 업무 조회 실패");
  await expect(group.getByText("가팀 업무 3", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "다시 불러오기", exact: true }).click();
  await expect(group.getByText("가팀 업무 2", { exact: true })).toBeVisible();
  await previous.press("Enter");
  await expect(previous).toBeDisabled();
  await expect(group.getByText("가팀 업무 1", { exact: true })).toBeVisible();
  await expect(other.getByText("나팀 업무 2", { exact: true })).toBeVisible();
  await page.getByLabel("업무 검색").fill("업무");
  await expect(other.getByText("나팀 업무 1", { exact: true })).toBeVisible();
  await expect(other.getByRole("button", { name: "이전 업무" })).toBeDisabled();
  await next.click();
  await expect(previous).toBeEnabled();
  await page.getByRole("button", { name: "내가 할 일 42", exact: true }).click();
  await expect(group.getByText("가팀 업무 1", { exact: true })).toBeVisible();
  await expect(previous).toBeDisabled();
});

test("library ignores late searches and retains failed input for retry", async ({ page }) => {
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let fail = true;
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") throw new Error("Search must not write");
    if (url.pathname === "/api/me")
      return route.fulfill({ json: { name: "합성 담당자", admin: false } });
    if (url.pathname === "/api/workspaces") return route.fulfill({ json: [] });
    if (url.pathname !== "/api/overview") throw new Error("Unexpected read");
    const query = url.searchParams.get("query");
    if (query === "느린 검색") await gate;
    if (query === "실패 검색" && fail)
      return route.fulfill({
        status: 503,
        json: { error: { code: "unavailable", message: "합성 조회 실패", retryable: false } },
      });
    const view = hubOverview();
    view.teams[0].name = query || "합성 업무 팀";
    await route.fulfill({ json: query ? view : filteredHub(url.href, view) });
  });
  try {
    await page.goto("/library");
    const search = page.getByLabel("업무 검색");
    await search.fill("느린 검색");
    await page.waitForRequest(
      (request) => new URL(request.url()).searchParams.get("query") === "느린 검색",
    );
    await search.fill("빠른 검색");
    await expect(page.getByRole("region", { name: "빠른 검색", exact: true })).toBeVisible();
    const slowResponse = page.waitForResponse(
      (response) => new URL(response.url()).searchParams.get("query") === "느린 검색",
    );
    release();
    await (await slowResponse).finished();
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    await expect(page.getByRole("region", { name: "느린 검색", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "빠른 검색", exact: true })).toBeVisible();
    await search.fill("실패 검색");
    await expect(page.getByRole("alert").filter({ hasText: "합성 조회 실패" })).toBeVisible();
    await expect(search).toHaveValue("실패 검색");
    await expect(page.getByRole("region", { name: "빠른 검색", exact: true })).toHaveCount(0);
    fail = false;
    await page.getByRole("button", { name: "다시 불러오기", exact: true }).click();
    await expect(page.getByRole("region", { name: "실패 검색", exact: true })).toBeVisible();
  } finally {
    release();
  }
});

test("library serializes page clicks and retries a failed page without dropping the current page", async ({
  page,
}) => {
  let calls = 0;
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== "GET") throw new Error("Paging must not write");
    if (url.pathname === "/api/me")
      return route.fulfill({ json: { name: "합성 담당자", admin: false } });
    if (url.pathname === "/api/workspaces") return route.fulfill({ json: [] });
    const view = hubOverview();
    if (url.searchParams.has("workspaceId")) {
      calls++;
      await gate;
      if (calls === 1)
        return route.fulfill({
          status: 503,
          json: { error: { code: "unavailable", message: "합성 페이지 실패", retryable: false } },
        });
      view.teams[0].works[0].title = "다시 불러온 업무";
    }
    await route.fulfill({
      json: {
        ...view,
        teams: [
          {
            ...view.teams[0],
            workCount: 11,
            matchingCount: 11,
            nextWorkCursor: calls ? null : "next-work",
          },
        ],
      },
    });
  });
  try {
    await page.goto("/library");
    const next = page.getByRole("button", { name: "다음 업무", exact: true });
    await next.evaluate((element) => {
      for (let i = 0; i < 2; i++) element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await expect.poll(() => calls).toBe(1);
    release();
    await expect(page.getByRole("alert").filter({ hasText: "합성 페이지 실패" })).toBeVisible();
    await expect(page.getByRole("link", { name: hubWork.title, exact: true })).toBeVisible();
    await page.getByRole("button", { name: "다시 불러오기", exact: true }).click();
    await expect(page.getByRole("link", { name: "다시 불러온 업무", exact: true })).toBeVisible();
    expect(calls).toBe(2);
  } finally {
    release();
  }
});
