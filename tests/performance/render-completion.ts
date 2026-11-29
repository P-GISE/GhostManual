import { setTimeout as delay } from "node:timers/promises";
import { type APIRequestContext, expect, type Page } from "@playwright/test";
import { extractDocument } from "../../src/lib/document-extractor.ts";
import { claimDocumentJob, completeDocumentJob } from "../../src/lib/document-jobs.ts";
import { docx, pack, wp } from "../fixtures/documents/native/build.ts";

export type MeasurementRow = {
  group: string;
  sample: number;
  warmup: boolean;
  metrics: Record<string, number>;
};
export async function frames(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

export async function measureCompletion(
  page: Page,
  client: APIRequestContext,
  rows: MeasurementRow[],
) {
  for (let sample = 0; sample <= 30; sample++) {
    const response = await client.post("/api/sources", {
      multipart: {
        title: "합성 대기 " + sample,
        file: {
          name: "pending.docx",
          mimeType: "application/octet-stream",
          buffer: Buffer.from(pack(docx(wp("SYNTHETIC_PENDING_" + sample)))),
        },
      },
    });
    expect(response.status()).toBe(202);
    const saved = (await response.json()) as { id: string; revisionId: string };
    await response.dispose();
    const pending = await client.get("/api/sources/" + saved.id + "/revisions/1/file");
    expect(pending.status()).toBe(409);
    await pending.dispose();
    const job = await claimDocumentJob();
    if (!job || job.revisionId !== saved.revisionId)
      throw new Error("Expected exact pending job");
    const claimed = performance.now();
    const parsed = await extractDocument(job.format, job.bytes);
    expect(parsed.status).toBe("ready");
    let processing = 0,
      pollFailure = false;
    const pollTimes: number[] = [];
    const tasks: Promise<void>[] = [];
    const observe = (response: import("@playwright/test").Response) => {
      if (new URL(response.url()).pathname !== "/api/sources/" + saved.id + "/revisions/1/status")
        return;
      tasks.push(
        (async () => {
          if (response.status() !== 200) {
            pollFailure = true;
            return;
          }
          const data = (await response.json()) as { status: string; revisionId: string };
          if (data.revisionId !== saved.revisionId) {
            pollFailure = true;
            return;
          }
          if (data.status === "processing") {
            processing++;
            pollTimes.push(performance.now() - claimed);
          }
        })().catch(() => {
          pollFailure = true;
        }),
      );
    };
    page.on("response", observe);
    try {
      await page.goto("/sources/" + saved.id);
      const link = page.getByRole("link", { name: "v1 원본 내려받기", exact: true });
      const manual = page.getByRole("button", { name: "직접 작성하기", exact: true });
      await expect(manual).toBeDisabled();
      await expect(link).toHaveCount(0);
      await expect.poll(() => processing, { timeout: 15000 }).toBeGreaterThanOrEqual(4);
      const requestedHoldMs = 5000 + (sample % 4) * 500;
      while (performance.now() - claimed < requestedHoldMs) {
        await delay(Math.max(1, Math.ceil(requestedHoldMs - (performance.now() - claimed))));
      }
      const actualHeldMs = performance.now() - claimed;
      const storeStarted = performance.now();
      expect(await completeDocumentJob(job, parsed)).toBe(true);
      const stored = performance.now();
      await page.waitForFunction(
        () => {
          const link = Array.from(document.querySelectorAll("a")).find(
            (a) => a.textContent?.trim() === "v1 원본 내려받기",
          );
          const button = Array.from(document.querySelectorAll("button")).find(
            (b) => b.textContent?.trim() === "직접 작성하기",
          );
          return !!link && link.getClientRects().length > 0 && !!button && !button.disabled;
        },
        undefined,
        { polling: "raf", timeout: 15000 },
      );
      await frames(page);
      const uiObserved = performance.now();
      await expect(page.getByText("현재 추출 내용 1개", { exact: true })).toBeVisible();
      await frames(page);
      const panelObserved = performance.now();
      await expect(manual).toBeEnabled();
      await expect(link).toBeVisible();
      await Promise.all(tasks);
      expect(pollFailure).toBe(false);
      rows.push({
        group: "long_completion",
        sample,
        warmup: sample === 0,
        metrics: {
          requestedHoldMs,
          actualHeldMs,
          completionStoreMs: stored - storeStarted,
          storedToUiObservedMs: uiObserved - stored,
          storedToPanelObservedMs: panelObserved - stored,
          processingStatusResponses: processing,
          lastProcessingPollMs: pollTimes.at(-1) ?? 0,
        },
      });
    } finally {
      page.off("response", observe);
      await Promise.all(tasks);
    }
  }
}
