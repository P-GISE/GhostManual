import { setTimeout as delay } from "node:timers/promises";
import { type Browser, expect } from "@playwright/test";
import type pg from "pg";
import { extractDocument } from "../../src/lib/document-extractor.ts";
import { claimDocumentJob, completeDocumentJob } from "../../src/lib/document-jobs.ts";
import { removeMember } from "../../src/lib/teams.ts";
import { docx, pack, wp } from "../fixtures/documents/native/build.ts";
import { observePages, type PollRequestRow } from "./poll-browser.ts";
import { lockTrials, monitorWindow } from "./poll-monitor.ts";
import type { teamFixture } from "./team-read-fixture.ts";

type PollCaseResult = {
  concurrency: number;
  window: Awaited<ReturnType<typeof monitorWindow>>;
  locks: Awaited<ReturnType<typeof lockTrials>>;
  requests: PollRequestRow[];
  maxStatusInFlight: number[];
  completionMs: number[];
  revokedStopped: boolean;
};

export async function pollCase({
  concurrency,
  setup,
  browsers,
  launch,
  read,
  holder,
  observer,
}: {
  concurrency: number;
  setup: Awaited<ReturnType<typeof teamFixture>>;
  browsers: Browser[];
  launch: () => Promise<Browser>;
  read: Parameters<typeof monitorWindow>[0];
  holder: pg.Client;
  observer: pg.Client;
}) {
  const client = setup.clients[0];
  if (!client) throw new Error("Missing fixture client");
  const response = await client.post("/api/sources", {
    multipart: {
      title: "합성 동시 폴링 " + concurrency,
      file: {
        name: "poll.docx",
        mimeType: "application/octet-stream",
        buffer: Buffer.from(pack(docx(wp("SYNTHETIC_POLL_" + concurrency)))),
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
  if (!job || job.revisionId !== saved.revisionId) throw new Error("Missing exact synthetic job");
  const parsed = await extractDocument(job.format, job.bytes);
  expect(parsed.status).toBe("ready");
  while (browsers.length < concurrency) browsers.push(await launch());
  const contexts = [];
  const pages = [];
  let traffic: ReturnType<typeof observePages> | undefined;
  let result: PollCaseResult | undefined;
  let failure: Error | undefined;
  try {
    for (let viewer = 0; viewer < concurrency; viewer++) {
      const context = await browsers[viewer]?.newContext({ baseURL: "http://localhost:3200" });
      if (!context || !setup.browserTokens[viewer]) throw new Error("Missing browser session");
      contexts.push(context);
      await context.addCookies([
        {
          name: "gm_owner",
          value: setup.browserTokens[viewer] ?? "",
          url: "http://localhost:3200",
          httpOnly: true,
          sameSite: "Lax",
          secure: false,
        },
      ]);
      pages.push(await context.newPage());
    }
    traffic = observePages(pages, saved.revisionId);
    await Promise.all(pages.map((page) => page.goto("/sources/" + saved.id)));
    for (const page of pages) {
      await expect(page.getByRole("button", { name: "직접 작성하기", exact: true })).toBeDisabled();
      await expect(page.getByRole("link", { name: "v1 원본 내려받기" })).toHaveCount(0);
    }
    await delay(5000);
    traffic.setPhase("steady");
    const window = await monitorWindow(read, observer, 30);
    traffic.setPhase("held");
    await traffic.drain();
    const steady = traffic.rows.filter((row) => row.phase === "steady");
    for (let viewer = 1; viewer <= concurrency; viewer++) {
      const calls = steady.filter(
        (row) => row.viewer === viewer && row.category.endsWith("/status"),
      );
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.length / (window.durationMs / 1000)).toBeLessThanOrEqual(1.2);
      expect(calls.every((row) => row.status === 200 && !row.failed)).toBe(true);
    }
    expect(steady.every((row) => row.status === 200 && !row.failed)).toBe(true);
    expect(traffic.maxInFlight.every((value) => value <= 1)).toBe(true);
    expect(window.rows.every((row) => row.dbOomKills === 0)).toBe(true);
    const locks = await lockTrials(holder, observer, setup.teamId);
    await traffic.drain();
    let revokedStopped = false;
    if (concurrency === 3) {
      traffic.setPhase("revoke");
      const admin = setup.contexts[0],
        removed = setup.contexts[2];
      if (!admin || !removed?.userId || !pages[2]) throw new Error("Missing revocation fixture");
      await removeMember(admin, setup.teamId, removed.userId);
      await expect(pages[2].getByRole("button", { name: "처리 상태 다시 확인" })).toBeVisible();
      await traffic.drain();
      const count = traffic.rows.filter(
        (row) => row.viewer === 3 && row.category.endsWith("/status"),
      ).length;
      await delay(1500);
      const after = traffic.rows.filter(
        (row) => row.viewer === 3 && row.category.endsWith("/status"),
      );
      expect(after.length).toBe(count);
      expect(after.at(-1)?.status).toBe(401);
      await expect(pages[2].getByRole("link", { name: "v1 원본 내려받기" })).toHaveCount(0);
      revokedStopped = true;
    }
    traffic.setPhase("completion");
    expect(await completeDocumentJob(job, parsed)).toBe(true);
    const stored = performance.now();
    const allowed = concurrency === 3 ? pages.slice(0, 2) : pages;
    const completionMs = await Promise.all(
      allowed.map(async (page) => {
        await expect(page.getByRole("link", { name: "v1 원본 내려받기" })).toBeVisible();
        await expect(
          page.getByRole("button", { name: "직접 작성하기", exact: true }),
        ).toBeEnabled();
        return performance.now() - stored;
      }),
    );
    await traffic.drain();
    const statusCount = traffic.rows.filter((row) => row.category.endsWith("/status")).length;
    await delay(1500);
    expect(traffic.rows.filter((row) => row.category.endsWith("/status")).length).toBe(statusCount);
    await traffic.drain();
    result = {
      concurrency,
      window,
      locks,
      requests: traffic.rows,
      maxStatusInFlight: traffic.maxInFlight,
      completionMs,
      revokedStopped,
    };
  } catch {
    failure = new Error("Synthetic polling case failed");
  } finally {
    try {
      await holder.query("ROLLBACK");
    } catch {
      failure ??= new Error("Synthetic holder rollback failed");
    }
    const closed = await Promise.allSettled(contexts.map((context) => context.close()));
    await traffic?.settle();
    if (closed.some((entry) => entry.status === "rejected"))
      failure ??= new Error("Browser context cleanup failed");
  }
  if (failure) throw failure;
  if (!result) throw new Error("Missing polling case result");
  return result;
}
