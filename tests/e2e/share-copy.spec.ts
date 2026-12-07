import { expect, test } from "@playwright/test";
import { loadExample, signUpAndVerify, turnOnLinkSharing } from "./helpers";

test.beforeEach(async ({ page }) => {
  await signUpAndVerify(page);
  await loadExample(page);
  await page.getByRole("link", { name: "신입 구성원 업무 계정 발급" }).first().click();
  await page.getByLabel("원본과 업무 내용을 확인했습니다.").check();
  await page.getByLabel("미확인 항목이 남아 있음을 확인했습니다.").check();
  await page.getByRole("button", { name: "검수 완료·버전 게시" }).click();
  await expect(page.getByText("검수 완료 · 버전 1", { exact: true })).toBeVisible();
});

for (const outcome of ["resolve", "reject"] as const) {
  test(`a late clipboard ${outcome} cannot change the regenerated share feedback`, async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.name));
    await page.evaluate((outcome) => {
      let first = true;
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: () => {
            if (!first) return Promise.resolve();
            first = false;
            return new Promise<void>((resolve, reject) => {
              Object.defineProperty(window, "finishOldClipboardWrite", {
                configurable: true,
                value: () =>
                  outcome === "resolve" ? resolve() : reject(new Error("Clipboard denied")),
              });
            });
          },
        },
      });
    }, outcome);
    const firstUrl = await turnOnLinkSharing(page);
    const copy = page.getByRole("button", { name: "링크 복사", exact: true });
    const copied = page.getByText("복사했습니다.", { exact: true });
    await copy.click();
    await expect(copied).toHaveCount(0);
    await page.getByLabel("비공개", { exact: true }).check();
    await expect(page.getByLabel("읽기 전용 링크")).toHaveCount(0);
    const nextUrl = await turnOnLinkSharing(page);
    expect(nextUrl).not.toBe(firstUrl);
    await copy.click();
    await expect(copied).toBeVisible();
    await expect(copy).toBeFocused();
    await page.evaluate(async () => {
      (window as unknown as { finishOldClipboardWrite: () => void }).finishOldClipboardWrite();
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
    });
    await expect(copied).toBeVisible();
    await expect(copy).toBeFocused();
    await expect(page.getByLabel("읽기 전용 링크")).toHaveValue(nextUrl);
    expect(pageErrors).toEqual([]);
  });
}

test("share copy selects the complete URL without Clipboard API or unhandled errors", async ({
  page,
}, testInfo) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.name));
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  });
  expect(await page.evaluate(() => navigator.clipboard === undefined)).toBe(true);
  const url = await turnOnLinkSharing(page);
  const link = page.getByLabel("읽기 전용 링크");
  await expect(link).toHaveAttribute("readonly", "");
  await page.getByRole("button", { name: "링크 복사", exact: true }).click();
  await expect.soft(link).toBeFocused();
  const selection = await link.evaluate((element: HTMLInputElement) => ({
    start: element.selectionStart,
    end: element.selectionEnd,
  }));
  await testInfo.attach("clipboard-unavailable.json", {
    body: JSON.stringify({ selection, expectedLength: url.length, pageErrors }),
    contentType: "application/json",
  });
  expect.soft(selection).toEqual({ start: 0, end: url.length });
  await expect.soft(page.getByText("복사했습니다.", { exact: true })).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});

test("a regenerated share resets copied feedback and copies its new URL", async ({
  page,
}, testInfo) => {
  const writes: string[] = [];
  await page.exposeFunction("recordShareClipboardWrite", (value: string) => {
    writes.push(value);
  });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (value: string) =>
          (
            window as unknown as {
              recordShareClipboardWrite: (value: string) => Promise<void>;
            }
          ).recordShareClipboardWrite(value),
      },
    });
  });
  const firstUrl = await turnOnLinkSharing(page);
  const copy = page.getByRole("button", { name: "링크 복사", exact: true });
  const copied = page.getByText("복사했습니다.", { exact: true });
  await copy.click();
  await expect(copied).toBeVisible();
  expect(writes).toEqual([firstUrl]);

  const revoked = page.waitForResponse(
    (response) => response.url().endsWith("/api/shares") && response.request().method() === "PUT",
  );
  await page.getByLabel("비공개", { exact: true }).check();
  expect((await revoked).ok()).toBe(true);
  await expect(page.getByLabel("읽기 전용 링크")).toHaveCount(0);
  const nextUrl = await turnOnLinkSharing(page);
  expect(nextUrl).not.toBe(firstUrl);
  await expect.soft(copied).toHaveCount(0);
  const feedbackReset = (await copied.count()) === 0;
  await copy.click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes).toEqual([firstUrl, nextUrl]);
  await expect(copied).toBeVisible();
  await testInfo.attach("clipboard-regenerated.json", {
    body: JSON.stringify({
      urlChanged: nextUrl !== firstUrl,
      feedbackReset,
      clipboardWrites: writes.length,
      copiedCurrentUrl: writes[1] === nextUrl,
    }),
    contentType: "application/json",
  });
});
