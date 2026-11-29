
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, type Page } from "@playwright/test";
import { pool } from "../../src/lib/db.ts";
import { extractDocument } from "../../src/lib/document-extractor.ts";
import { claimDocumentJob, completeDocumentJob } from "../../src/lib/document-jobs.ts";
import { docx, pack, wp } from "../fixtures/documents/native/build.ts";
import { assertLatencyTarget, percentile } from "./latency-metrics.ts";
import { documentFixture, teamFixture } from "./team-read-fixture.ts";

type Row = {
  group: string;
  sample: number;
  warmup: boolean;
  metrics: Record<string, number>;
};
async function frames(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}
test("actual synthetic document layout and delayed completion", async ({ playwright, browser }) => {
  assertLatencyTarget(process.env);
  pool.options.application_name = "ghostmanual-render-probe";
  pool.options.statement_timeout = 5000;
  const rows: Row[] = [];
  let setup: Awaited<ReturnType<typeof teamFixture>> | undefined;
  let context: Awaited<ReturnType<typeof browser.newContext>> | undefined;
  let completed = false, cleanupVerified = false, connectionsClosed = false;
  let phase = "preflight", failureStage: string | null = null;
  let failure: Error | undefined;
  try {
    const migrations = await pool.query<{n: number; last: string}>(
      "SELECT count(*)::int AS n,max(name) AS last FROM schema_migrations");
    expect(migrations.rows[0]?.n).toBe(13);
    expect(migrations.rows[0]?.last.startsWith("013_")).toBe(true);
    phase = "fixture_setup";
    setup = await teamFixture(playwright.request);
    const client = setup.clients[0];
    if (!client || !setup.browserToken) throw new Error("Expected synthetic browser session");
    context = await browser.newContext({ baseURL: "http://localhost:3200" });
    await context.addCookies([{ name: "gm_owner", value: setup.browserToken,
      url: "http://localhost:3200", httpOnly: true, sameSite: "Lax", secure: false }]);
    const page = await context.newPage();
    phase = "render";
    for (const [size, blocks] of [["small",10],["large",2000]] as const) {
      const document = await documentFixture(client, size, blocks);
      for (let sample = 0; sample <= 30; sample++) {
        const body = page.waitForResponse(response =>
          new URL(response.url()).pathname === "/api/sources/"+document.id+"/revisions/1/document",
          {timeout:15000}).then(async response => {
            expect(response.status()).toBe(200);
            return (await response.body()).length;
          });
        // Settle even if navigation/assertion fails; never leave an unhandled rejection.
        const settledBody = body.then(value=>({value}), ()=>({value:0}));
        const started = performance.now();
        await page.goto("/sources/"+document.id);
        const summary = page.getByText("현재 추출 내용 "+blocks+"개", {exact:true});
        await expect(summary).toBeVisible();
        const summaryMs = performance.now()-started;
        const expanded = performance.now();
        await summary.click();
        const detail = page.locator("details").filter({has: summary});
        const texts = detail.locator(".document-text");
        const shown = Math.min(blocks,100);
        await expect(texts).toHaveCount(shown);
        await expect(texts.first()).toHaveText(document.texts[0] ?? "");
        await expect(texts.last()).toHaveText(document.texts[shown-1] ?? "");
        await expect(texts.last()).toBeVisible();
        expect(await texts.last().evaluate(element => {
          const box=element.getBoundingClientRect();
          return box.width>0 && box.height>0;
        })).toBe(true);
        if (blocks>100) {
          await expect(detail.getByText("앞쪽 100개만 표시합니다. 전체 내용은 원본 파일을 확인하세요.",{exact:true})).toBeVisible();
          await expect(page.getByText(document.texts[blocks-1] ?? "",{exact:true})).toHaveCount(0);
        }
        await frames(page);
        const end = performance.now();
        const decodedBytes = (await settledBody).value;
        expect(decodedBytes).toBeGreaterThan(0);
        rows.push({group:size,sample,warmup:sample===0,metrics:{
          navigationToSummaryMs:summaryMs,expandToLayoutObservedMs:end-expanded,
          navigationToLayoutObservedMs:end-started,decodedBytes,sourceBlocks:blocks,shownBlocks:shown,
          originalBytes:document.bytes,characters:document.characters}});
        if (sample===0) {
          await texts.last().scrollIntoViewIfNeeded();
          expect(await texts.last().evaluate(element=>{
            const rect=element.getBoundingClientRect();
            return rect.top<innerHeight && rect.bottom>0;
          })).toBe(true);
          await page.screenshot({path:"render-"+size+".png"});
        }
      }
    }
    phase = "long_completion";
    for (let sample=0;sample<=30;sample++) {
      const response=await client.post("/api/sources",{multipart:{
        title:"합성 대기 "+sample,
        file:{name:"pending.docx",mimeType:"application/octet-stream",
          buffer:Buffer.from(pack(docx(wp("SYNTHETIC_PENDING_"+sample))))}
      }});
      expect(response.status()).toBe(202);
      const saved=await response.json() as {id:string;revisionId:string};
      await response.dispose();
      const pending=await client.get("/api/sources/"+saved.id+"/revisions/1/file");
      expect(pending.status()).toBe(409);
      await pending.dispose();
      const job=await claimDocumentJob();
      if (!job || job.revisionId!==saved.revisionId) throw new Error("Expected exact pending job");
      const claimed=performance.now();
      const parsed=await extractDocument(job.format,job.bytes);
      expect(parsed.status).toBe("ready");
      let processing=0, pollFailure=false;
      const pollTimes:number[]=[];
      const tasks:Promise<void>[]=[];
      const observe=(response: import("@playwright/test").Response)=>{
        if(new URL(response.url()).pathname!=="/api/sources/"+saved.id+"/revisions/1/status") return;
        tasks.push((async()=>{
          if(response.status()!==200) {pollFailure=true;return;}
          const data=await response.json() as {status:string;revisionId:string};
          if(data.revisionId!==saved.revisionId) {pollFailure=true;return;}
          if(data.status==="processing") {processing++;pollTimes.push(performance.now()-claimed);}
        })().catch(()=>{pollFailure=true;}));
      };
      page.on("response",observe);
      try {
        await page.goto("/sources/"+saved.id);
        const link=page.getByRole("link",{name:"v1 원본 내려받기",exact:true});
        const manual=page.getByRole("button",{name:"직접 작성하기",exact:true});
        await expect(manual).toBeDisabled();
        await expect(link).toHaveCount(0);
        await expect.poll(()=>processing,{timeout:15000}).toBeGreaterThanOrEqual(4);
        const requestedHoldMs=5000+(sample%4)*500;
        await delay(Math.max(0,requestedHoldMs-(performance.now()-claimed)));
        const actualHeldMs=performance.now()-claimed;
        const storeStarted=performance.now();
        expect(await completeDocumentJob(job,parsed)).toBe(true);
        const stored=performance.now();
        await page.waitForFunction(()=>{
          const link=Array.from(document.querySelectorAll("a")).find(a=>a.textContent?.trim()==="v1 원본 내려받기");
          const button=Array.from(document.querySelectorAll("button")).find(b=>b.textContent?.trim()==="직접 작성하기");
          return !!link && link.getClientRects().length>0 && !!button && !button.disabled;
        },undefined,{polling:"raf",timeout:15000});
        await frames(page);
        const uiObserved=performance.now();
        await expect(page.getByText("현재 추출 내용 1개",{exact:true})).toBeVisible();
        await frames(page);
        const panelObserved=performance.now();
        await expect(manual).toBeEnabled();
        await expect(link).toBeVisible();
        await Promise.all(tasks);
        expect(pollFailure).toBe(false);
        rows.push({group:"long_completion",sample,warmup:sample===0,metrics:{
          requestedHoldMs,actualHeldMs,completionStoreMs:stored-storeStarted,
          storedToUiObservedMs:uiObserved-stored,storedToPanelObservedMs:panelObserved-stored,
          processingStatusResponses:processing,lastProcessingPollMs:pollTimes.at(-1) ?? 0}});
      } finally {
        page.off("response",observe);
        await Promise.all(tasks);
      }
    }
    expect(rows).toHaveLength(93);
    completed=true;
  } catch {
    failureStage=phase;
    failure=new Error("Synthetic browser measurement failed: "+phase);
  } finally {
    try {
      await context?.close();
      if(setup) await setup.cleanup();
      cleanupVerified=true;
    } catch {
      completed=false;failureStage ??= "fixture_cleanup";
      failure ??= new Error("Synthetic browser cleanup failed");
    }
    try {await pool.end();connectionsClosed=true;} catch {
      completed=false;failureStage ??= "connection_cleanup";
      failure ??= new Error("Synthetic browser connection cleanup failed");
    }
    const summary=["small","large","long_completion"].map(group=>{
      const samples=rows.filter(row=>row.group===group&&!row.warmup);
      const keys=group==="long_completion"
        ? ["actualHeldMs","storedToUiObservedMs","storedToPanelObservedMs"]
        : ["navigationToSummaryMs","expandToLayoutObservedMs","navigationToLayoutObservedMs"];
      return {group,samples:samples.length,metrics:Object.fromEntries(keys.map(key=>{
        const values=samples.map(row=>row.metrics[key] ?? NaN);
        return [key,{p50Ms:values.length?percentile(values,0.5):null,p95Ms:values.length?percentile(values,0.95):null}];
      }))};
    });
    const paths=["tests/performance/render-latency.spec.ts","tests/performance/render-latency.config.ts",
      "tests/performance/team-read-fixture.ts","tests/performance/playwright.config.ts"];
    const harnessHashes=Object.fromEntries(await Promise.all(paths.map(async path=>[
      path,createHash("sha256").update(await readFile(path)).digest("hex")])));
    await writeFile("render-latency.json",JSON.stringify({
      schema:1,completed:completed&&cleanupVerified&&connectionsClosed,cleanupVerified,connectionsClosed,
      failureStage,commit:process.env["GITHUB_SHA"],run:process.env["GITHUB_RUN_ID"],
      node:process.version,cpuCount:cpus().length,cpuModel:cpus()[0]?.model,harnessHashes,rows,summary,
      sampling:"one warmup + 30 measured/group; one Chromium viewer; fixed small/large/completion order",
      boundary:"Node monotonic elapsed incl browser driver; DOM/layout + two RAF is a presentation opportunity, not exact paint. Screenshots/scroll excluded.",
      displayLimit:"2000 source blocks downloaded; only first 100 rendered by unchanged product",
      longProcessing:"Native parse prepared before 5/5.5/6/6.5s held completion. Measures post-store UI detection, NOT parser/OCR throughput.",
      excluded:["production","real users","OCR latency","5MiB boundary","cold-only load","LCP/INP","migration014"]
    },null,2));
  }
  if(failure) throw failure;
});
