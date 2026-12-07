import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { signUpAndVerify } from "./helpers";

test("a version file cannot be replaced while its real duplicate lookup is pending", async ({
  page,
}, testInfo) => {
  await signUpAndVerify(page, undefined, "버전 확인 담당자");
  const bytes = readFileSync("tests/fixtures/xlsx/정산_1029.xlsx");
  const digest = createHash("sha256").update(bytes).digest("hex");
  const file = {
    name: "qa171-same.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: bytes,
  };
  await page.goto("/sources/new");
  await page.getByLabel("업무 제목", { exact: true }).fill("지연된 버전 확인 합성 업무");
  await page.locator("#source-file").setInputFiles(file);
  await page.getByRole("button", { name: "업무 등록", exact: true }).click();
  await expect(page.getByRole("link", { name: "v1 원본 내려받기" })).toBeVisible();
  const sourceId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  expect(sourceId).toMatch(/^[0-9a-f-]{36}$/);
  const currentWorkspace = async () => {
    const response = await page.request.get("/api/workspaces");
    expect(response.status()).toBe(200);
    return ((await response.json()) as { id: string; current: boolean }[]).find(
      (workspace) => workspace.current,
    )?.id;
  };
  const workspace = await currentWorkspace();
  expect(workspace).toBeDefined();
  const gate = Promise.withResolvers<void>();
  const settled = Promise.withResolvers<void>();
  let lookupSeen = false;
  let lookupStatus = 0;
  let exactSourceIsSame = false;
  let posts = 0;
  page.on("request", (request) => {
    if (
      request.method() === "POST" &&
      new URL(request.url()).pathname === `/api/sources/${sourceId}/revisions`
    )
      posts++;
  });
  const lookupUrl = (url: URL) =>
    url.pathname === "/api/sources/similar" &&
    url.searchParams.get("fileName") === file.name &&
    url.searchParams.get("sha256") === digest;
  await page.route(lookupUrl, async (route) => {
    try {
      // Only delivery is delayed: the original authenticated response is kept intact.
      const response = await route.fetch();
      lookupStatus = response.status();
      const candidates = (await response.json()) as { id: string; sameAsLatest: boolean }[];
      exactSourceIsSame = candidates.some(
        (candidate) => candidate.id === sourceId && candidate.sameAsLatest,
      );
      lookupSeen = true;
      await gate.promise;
      await route.fulfill({ response });
    } finally {
      settled.resolve();
    }
  });
  try {
    await page.getByRole("button", { name: "새 버전 올리기", exact: true }).click();
    const input = page.getByLabel("새 버전 엑셀 파일", { exact: true });
    await input.setInputFiles(file);
    await page.getByRole("button", { name: "올리고 비교하기", exact: true }).click();
    await expect.poll(() => lookupSeen).toBe(true);
    expect(lookupStatus).toBe(200);
    expect(exactSourceIsSame).toBe(true);
    expect(await currentWorkspace()).toBe(workspace);
    expect(posts).toBe(0);
    await testInfo.attach("version-preflight-pending.json", {
      body: JSON.stringify({
        lookupStatus,
        exactSourceIsSame,
        fileChooserDisabled: await input.isDisabled(),
        postsBeforeRelease: posts,
      }),
      contentType: "application/json",
    });
    // Native disabled state prevents mouse/keyboard file selection; do not force setInputFiles.
    await expect(input).toBeDisabled();
    expect(await input.evaluate((element: HTMLInputElement) => element.files?.[0]?.name)).toBe(
      file.name,
    );
    gate.resolve();
    await settled.promise;
    await expect(page.getByText("최신 버전(v1)과 내용이 같습니다")).toBeVisible();
    await expect(input).toBeEnabled();
    expect(posts).toBe(0);
    const saved = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/sources/${sourceId}/revisions`,
    );
    await page.getByRole("button", { name: "그래도 올리기", exact: true }).click();
    expect((await saved).status()).toBe(201);
    await expect(page.getByRole("status").filter({ hasText: "v2를 저장했습니다" })).toBeVisible();
    const downloaded = await page.request.get(`/api/sources/${sourceId}/revisions/2/file`);
    expect(downloaded.status()).toBe(200);
    const savedBytes = await downloaded.body();
    const digestMatches = createHash("sha256").update(savedBytes).digest("hex") === digest;
    expect(digestMatches).toBe(true);
    expect(savedBytes.length).toBe(bytes.length);
    expect(posts).toBe(1);
    await testInfo.attach("version-preflight-saved.json", {
      body: JSON.stringify({
        posts,
        digestMatches,
        sizeMatches: savedBytes.length === bytes.length,
      }),
      contentType: "application/json",
    });
  } finally {
    gate.resolve();
    if (lookupSeen) await settled.promise;
    await page.unroute(lookupUrl);
  }
});
