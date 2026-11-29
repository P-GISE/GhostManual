import { expect, type Page, type Request } from "@playwright/test";
import { apiCategory } from "./latency-metrics.ts";

export type PollRequestRow = {
  viewer: number;
  phase: string;
  category: string;
  atMs: number;
  elapsedMs: number;
  status: number;
  decodedBytes: number;
  failed: boolean;
};
export function observePages(pages: Page[], revisionId: string) {
  const started = performance.now();
  let phase = "warmup",
    invalidStatus = false;
  const rows: PollRequestRow[] = [];
  const active = new Map<
    Request,
    { viewer: number; phase: string; category: string; at: number }
  >();
  const inFlight = pages.map(() => 0),
    maxInFlight = pages.map(() => 0);
  const tasks: Promise<void>[] = [];
  function finish(request: Request, status: number, decodedBytes: number, failed: boolean) {
    const entry = active.get(request);
    if (!entry) return;
    active.delete(request);
    if (entry.category.endsWith("/status"))
      inFlight[entry.viewer] = (inFlight[entry.viewer] ?? 1) - 1;
    rows.push({
      viewer: entry.viewer + 1,
      phase: entry.phase,
      category: entry.category,
      atMs: entry.at - started,
      elapsedMs: performance.now() - entry.at,
      status,
      decodedBytes,
      failed,
    });
  }
  pages.forEach((page, viewer) => {
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.origin !== "http://localhost:3200" || !url.pathname.startsWith("/api/")) return;
      const category = apiCategory(request.url());
      active.set(request, { viewer, phase, category, at: performance.now() });
      if (category.endsWith("/status")) {
        inFlight[viewer] = (inFlight[viewer] ?? 0) + 1;
        maxInFlight[viewer] = Math.max(maxInFlight[viewer] ?? 0, inFlight[viewer] ?? 0);
      }
    });
    page.on("response", (response) => {
      const request = response.request(),
        entry = active.get(request);
      if (!entry) return;
      tasks.push(
        (async () => {
          const body = await response.body();
          if (entry.category.endsWith("/status") && response.status() === 200) {
            const value = JSON.parse(body.toString()) as { revisionId: string; status: string };
            if (value.revisionId !== revisionId || !["processing", "ready"].includes(value.status))
              invalidStatus = true;
          }
          finish(request, response.status(), body.length, false);
        })().catch(() => {
          finish(request, response.status(), 0, true);
        }),
      );
    });
    page.on("requestfailed", (request) => finish(request, 0, 0, true));
  });
  return {
    rows,
    maxInFlight,
    setPhase: (value: string) => {
      phase = value;
    },
    async drain() {
      await expect.poll(() => active.size, { timeout: 15000 }).toBe(0);
      await Promise.all(tasks);
      expect(invalidStatus).toBe(false);
    },
    async settle() {
      await Promise.all(tasks);
    },
    pending: () => active.size,
  };
}
