import { readFileSync } from "node:fs";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { createTeam, signUpAndVerify } from "./helpers";

const file = () => ({
  name: "workspace-intent.xlsx",
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  buffer: readFileSync("tests/fixtures/xlsx/정산_1029.xlsx"),
});
async function switchTo(page: Page, workspaceId: string) {
  const response = await page.request.post("/api/session/workspace", {
    headers: { Origin: new URL(page.url()).origin },
    data: { workspaceId },
  });
  expect(response.status()).toBe(200);
}
async function sources(page: Page) {
  const response = await page.request.get("/api/sources");
  expect(response.status()).toBe(200);
  return (await response.json()) as { id: string; revision: number }[];
}
async function prepare(page: Page, context: BrowserContext, candidateTeam: "selected" | "other") {
  await signUpAndVerify(page, undefined, "버전 등록 대상 담당자", false);
  const selected = await createTeam(page, "버전 표시 팀");
  const other = await createTeam(page, "다른 탭 버전 팀");
  const secondTab = await context.newPage();
  await secondTab.goto("/library");
  await switchTo(secondTab, candidateTeam === "selected" ? selected : other);
  const created = await secondTab.request.post("/api/sources", {
    headers: { Origin: new URL(page.url()).origin },
    multipart: { title: "합성 기존 통합문서", file: file() },
  });
  expect(created.status()).toBe(201);
  const sourceId = ((await created.json()) as { id: string }).id;
  await switchTo(secondTab, selected);
  await page.goto("/sources/new");
  await expect(page.locator(".crumb").getByRole("link", { name: "버전 표시 팀" })).toBeVisible();
  await page.getByLabel("업무 제목", { exact: true }).fill("합성 새 등록 요청");
  await page.locator("#source-file").setInputFiles(file());
  return { selected, other, secondTab, sourceId };
}

test("a stale file form cannot look up candidates from the other tab's team", async ({
  page,
  context,
}) => {
  const { selected, other, secondTab, sourceId } = await prepare(page, context, "other");
  let writes = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.startsWith("/api/sources"))
      writes++;
  });
  try {
    await switchTo(secondTab, other);
    const pending = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/sources/similar",
    );
    await page.getByRole("button", { name: "업무 등록", exact: true }).click();
    const response = await pending;
    expect(response.request().headers()["x-ghost-workspace-id"]).toBe(selected);
    expect(response.status()).toBe(409);
    expect(((await response.json()) as { error?: { code?: string } }).error?.code).toBe(
      "workspace_changed",
    );
    await expect(
      page.getByRole("alert").filter({ hasText: "문서함이 바뀌었습니다." }),
    ).toBeVisible();
    await expect(page.getByRole("group", { name: "기존 업무의 새 버전인가요?" })).toHaveCount(0);
    await expect(page.getByLabel("업무 제목", { exact: true })).toHaveValue("합성 새 등록 요청");
    expect(
      await page
        .locator("#source-file")
        .evaluate((input: HTMLInputElement) => input.files?.[0]?.name),
    ).toBe("workspace-intent.xlsx");
    expect(writes).toBe(0);
    const otherSources = await sources(secondTab);
    expect(otherSources.map(({ id, revision }) => ({ id, revision }))).toEqual([
      { id: sourceId, revision: 1 },
    ]);
    await switchTo(secondTab, selected);
    expect((await sources(secondTab)).length).toBe(0);
  } finally {
    await secondTab.close();
  }
});

for (const action of ["new", "revision"] as const) {
  test(`file ${action} confirmation keeps the lookup team's intent after a shared-cookie switch`, async ({
    page,
    context,
  }) => {
    const { selected, other, secondTab, sourceId } = await prepare(page, context, "selected");
    try {
      const lookup = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/api/sources/similar",
      );
      await page.getByRole("button", { name: "업무 등록", exact: true }).click();
      const found = await lookup;
      expect(found.status()).toBe(200);
      expect(found.request().headers()["x-ghost-workspace-id"]).toBe(selected);
      await expect(page.getByRole("group", { name: "기존 업무의 새 버전인가요?" })).toBeVisible();
      await switchTo(secondTab, other);
      const path = action === "new" ? "/api/sources" : `/api/sources/${sourceId}/revisions`;
      const pending = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === path && response.request().method() === "POST",
      );
      await page
        .getByRole("button", {
          name: action === "new" ? "새 업무로 등록" : /의 새 버전으로 올리기/,
        })
        .click();
      const response = await pending;
      expect(response.request().headers()["x-ghost-workspace-id"]).toBe(selected);
      expect(response.status()).toBe(409);
      expect(((await response.json()) as { error?: { code?: string } }).error?.code).toBe(
        "workspace_changed",
      );
      await expect(
        page.getByRole("alert").filter({ hasText: "문서함이 바뀌었습니다." }),
      ).toBeVisible();
      expect((await sources(secondTab)).length).toBe(0);
      await switchTo(secondTab, selected);
      const selectedSources = await sources(secondTab);
      expect(selectedSources.map(({ id, revision }) => ({ id, revision }))).toEqual([
        { id: sourceId, revision: 1 },
      ]);
    } finally {
      await secondTab.close();
    }
  });
}
