import { setAITransportForTest } from "../../../src/lib/ai.ts";
import { pool } from "../../../src/lib/db.ts";
import { judgeFollowup } from "../../../src/lib/followup.ts";
import { requireSession } from "../../../src/lib/session.ts";

if (process.env["NODE_ENV"] !== "test") throw new Error("Test child only");
const endpoint = process.env["FOLLOWUP_TEST_ENDPOINT"];
if (!endpoint) throw new Error("Missing loopback fixture");
setAITransportForTest({ baseURL: endpoint, timeout: 10000 });
process.send?.({ kind: "ready", pid: process.pid });
process.on("message", async (message: { token: string; source: string; question: string }) => {
  try {
    const ctx = await requireSession(message.token);
    const question = await judgeFollowup(ctx, message.source, 1, message.question);
    process.send?.({ kind: "done", checked: question.followupChecked });
  } catch {
    process.send?.({ kind: "failed" });
  } finally {
    await pool.end();
    process.disconnect?.();
  }
});
