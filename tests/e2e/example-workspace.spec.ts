import { expect, test } from "@playwright/test";
import { createTeam, openLibrary, signUpAndVerify } from "./helpers";

test("example creation rejects a shared-cookie team change and retries into the selected team", async ({
  page,
  context,
}) => {
  await signUpAndVerify(page, undefined, "예제 경합 담당자", false);
  const selected = await createTeam(page, "예제 선택 팀");
  const other = await createTeam(page, "다른 탭 팀");
  const secondTab = await context.newPage();
  await secondTab.goto("/library");
  const headers = { Origin: new URL(page.url()).origin };
  let intercepted = false;
  await page.route("**/api/workspace/example", async (route) => {
    intercepted = true;
    const switched = await secondTab.request.post("/api/session/workspace", {
      headers,
      data: { workspaceId: other },
    });
    expect(switched.status()).toBe(200);
    // Forward the original form intent with the cookie now shared by the second tab.
    const response = await secondTab.request.post("/api/workspace/example", {
      headers: { ...headers, "content-type": "application/json" },
      data: route.request().postData() ?? undefined,
    });
    await route.fulfill({ response });
  });

  try {
    const selectedRegion = page.getByRole("region", { name: "예제 선택 팀", exact: true });
    const response = page.waitForResponse("**/api/workspace/example");
    await selectedRegion.getByRole("button", { name: "예제 불러오기" }).click();
    expect((await response).status()).toBe(409);
    expect(intercepted).toBe(true);
    await expect(
      page.getByRole("alert").filter({ hasText: "문서함이 바뀌었습니다." }),
    ).toBeVisible();
    await page.unroute("**/api/workspace/example");
    await openLibrary(page);
    for (const name of ["예제 선택 팀", "다른 탭 팀"]) {
      await expect(
        page.getByRole("region", { name, exact: true }).getByText("팀원 1명 · 업무 0개"),
      ).toBeVisible();
    }

    await selectedRegion.getByRole("button", { name: "예제 불러오기" }).click();
    await expect(
      selectedRegion.getByRole("link", { name: "신입 구성원 업무 계정 발급" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", { name: "다른 탭 팀", exact: true })
        .getByText("팀원 1명 · 업무 0개"),
    ).toBeVisible();
    const workspaces = await (await page.request.get("/api/workspaces")).json();
    expect(workspaces.find((item: { id: string }) => item.id === selected)?.current).toBe(true);
  } finally {
    await page.unroute("**/api/workspace/example");
    await secondTab.close();
  }
});

test("bodyless example requests keep the authenticated current team on the real HTTP route", async ({
  page,
}) => {
  await signUpAndVerify(page, undefined, "기존 예제 요청 담당자", false);
  await createTeam(page, "기존 요청 대상 팀");

  const response = await page.request.post("/api/workspace/example", {
    headers: { Origin: new URL(page.url()).origin },
  });

  expect(response.status()).toBe(201);
  await openLibrary(page);
  await expect(
    page
      .getByRole("region", { name: "기존 요청 대상 팀", exact: true })
      .getByRole("link", { name: "신입 구성원 업무 계정 발급" }),
  ).toBeVisible();
});
