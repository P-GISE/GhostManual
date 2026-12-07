import { expect, test } from "@playwright/test";
import { createTeam, signUpAndVerify } from "./helpers";

const text =
  "합성 업무 담당자가 입력한 원본을 확인하고 승인 절차와 완료 결과를 기록합니다. ".repeat(5);

for (const format of ["text", "txt"] as const) {
  test(`${format} registration retains its displayed team when another tab switches the shared session`, async ({
    page,
    context,
  }, testInfo) => {
    await signUpAndVerify(page, undefined, "등록 대상 확인 담당자", false);
    const selected = await createTeam(page, "등록 의도 팀");
    const other = await createTeam(page, "다른 탭 선택 팀");
    const secondTab = await context.newPage();
    await secondTab.goto("/library");
    const headers = { Origin: new URL(page.url()).origin };
    const switchTo = async (workspaceId: string) => {
      const response = await secondTab.request.post("/api/session/workspace", {
        headers,
        data: { workspaceId },
      });
      expect(response.status()).toBe(200);
    };
    const sources = async () => {
      const response = await secondTab.request.get("/api/sources");
      expect(response.status()).toBe(200);
      return (await response.json()) as { id: string; title: string }[];
    };

    try {
      expect(await sources()).toEqual([]);
      await switchTo(selected);
      expect(await sources()).toEqual([]);
      await page.goto("/sources/new");
      await expect(
        page.locator(".crumb").getByRole("link", { name: "등록 의도 팀" }),
      ).toBeVisible();
      const title = `문서함 등록 경합 ${format}`;
      await page.getByLabel("업무 제목", { exact: true }).fill(title);
      if (format === "text") await page.getByLabel("업무 내용", { exact: true }).fill(text);
      else
        await page.locator("#source-file").setInputFiles({
          name: "workspace-intent.txt",
          mimeType: "text/plain",
          buffer: Buffer.from(text, "utf8"),
        });

      await switchTo(other);
      const workspaces = (await (await page.request.get("/api/workspaces")).json()) as {
        id: string;
        current: boolean;
      }[];
      expect(workspaces.find((workspace) => workspace.current)?.id).toBe(other);
      await expect(
        page.locator(".crumb").getByRole("link", { name: "등록 의도 팀" }),
      ).toBeVisible();
      const pending = page.waitForResponse(
        (response) =>
          response.url().endsWith("/api/sources") && response.request().method() === "POST",
      );
      await page.getByRole("button", { name: "업무 등록", exact: true }).click();
      const response = await pending;
      const body = (await response.json()) as { error?: { code?: string } };
      const otherAfter = await sources();
      await switchTo(selected);
      const selectedAfter = await sources();
      await testInfo.attach(`source-workspace-intent-${format}.json`, {
        body: JSON.stringify({
          status: response.status(),
          cacheControl: response.headers()["cache-control"],
          selectedSourcesAfter: selectedAfter.length,
          otherSourcesAfter: otherAfter.length,
        }),
        contentType: "application/json",
      });
      expect.soft(otherAfter.length).toBe(0);
      expect.soft(selectedAfter.length).toBe(0);
      expect.soft(body.error?.code).toBe("workspace_changed");
      expect(response.status()).toBe(409);
      expect(response.headers()["cache-control"]).toContain("private");
      expect(response.headers()["cache-control"]).toContain("no-store");
      await expect(page).toHaveURL(/\/sources\/new$/);
      await expect(
        page.getByRole("alert").filter({ hasText: "문서함이 바뀌었습니다." }),
      ).toBeVisible();
      await expect(page.getByLabel("업무 제목", { exact: true })).toHaveValue(title);
      if (format === "text")
        await expect(page.getByLabel("업무 내용", { exact: true })).toHaveValue(text);
      else
        expect(
          await page
            .locator("#source-file")
            .evaluate((input: HTMLInputElement) => input.files?.[0]?.name),
        ).toBe("workspace-intent.txt");

      const retry = page.waitForResponse(
        (result) => result.url().endsWith("/api/sources") && result.request().method() === "POST",
      );
      await page.getByRole("button", { name: "업무 등록", exact: true }).click();
      expect((await retry).status()).toBe(201);
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
      const created = await sources();
      expect(created).toHaveLength(1);
      expect(created[0]?.title).toBe(title);
      await switchTo(other);
      expect(await sources()).toEqual([]);
    } finally {
      await secondTab.close();
    }
  });

  test(`legacy ${format} source requests without a workspace field retain the authenticated team`, async ({
    page,
  }) => {
    await signUpAndVerify(page, undefined, "기존 등록 요청 담당자", false);
    await createTeam(page, "기존 등록 대상 팀");
    const headers = { Origin: new URL(page.url()).origin };
    const title = `기존 등록 경로 ${format}`;
    const response = await page.request.post("/api/sources", {
      headers,
      ...(format === "text"
        ? { data: { title, text } }
        : {
            multipart: {
              title,
              file: {
                name: "legacy-source.txt",
                mimeType: "text/plain",
                buffer: Buffer.from(text, "utf8"),
              },
            },
          }),
    });
    expect(response.status()).toBe(201);
    const listed = await page.request.get("/api/sources");
    expect(listed.status()).toBe(200);
    expect(await listed.json()).toMatchObject([{ title }]);
  });
}
