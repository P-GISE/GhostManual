import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { pool } from "../../../src/lib/db.ts";
import { answerQuestion, createFileSource } from "../../../src/lib/file-sources.ts";
import { followupPrompt } from "../../../src/lib/followup.ts";
import {
  completeFollowup,
  dispatchFollowup,
  reserveFollowup,
} from "../../../src/lib/followup-reservations.ts";
import { setupFileMail, signedInUser } from "../mail-helper.ts";

const mail = setupFileMail();
try {
  const who = (
    await pool.query(
      "SELECT current_database() AS db,current_user AS actor,has_schema_privilege(current_user,'public','CREATE') AS can_create",
    )
  ).rows[0];
  assert.match(who.db, /^gm_lead_[a-f0-9]{32}_test$/);
  assert.match(who.actor, /^gm_reservation_[a-f0-9]{32}$/);
  assert.equal(who.can_create, false);
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM schema_migrations WHERE name LIKE '014_%'"))
      .rows[0].n,
    0,
  );
  const { ctx } = await signedInUser(mail);
  const source = await createFileSource(ctx, {
    title: "합성 제한 역할",
    fileName: "정산_1029.xlsx",
    bytes: new Uint8Array(readFileSync("tests/fixtures/xlsx/정산_1029.xlsx")),
  });
  const question = source.questions[0];
  assert.ok(question);
  await answerQuestion(ctx, source.id, 1, question.id, { answer: "합성 답변" });
  const ticket = await reserveFollowup(ctx, source.id, 1, question.id, followupPrompt);
  assert.ok(ticket);
  assert.equal(await dispatchFollowup(ctx, ticket), true);
  assert.equal(await completeFollowup(ctx, ticket, null), true);
  assert.equal(
    (
      await pool.query("SELECT status FROM followup_reservations WHERE question_id=$1", [
        question.id,
      ])
    ).rows[0].status,
    "complete",
  );
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM workspaces WHERE lead_user_id IS NOT NULL"))
      .rows[0].n,
    0,
  );
  assert.equal(
    (
      await pool.query("SELECT attempts FROM usage_counters WHERE scope=$1 AND kind='followup'", [
        ctx.workspaceId,
      ])
    ).rows[0].attempts,
    1,
  );
  console.log(
    JSON.stringify({
      passed: true,
      restrictedRole: true,
      migration014: false,
      leadCount: 0,
      reserved: true,
      dispatched: true,
      completed: true,
      quota: 1,
      actualAiCalls: 0,
    }),
  );
} catch {
  console.error(JSON.stringify({ passed: false, code: "restricted_runtime_failed" }));
  process.exitCode = 1;
} finally {
  await pool.end();
  rmSync(mail, { recursive: true, force: true });
}
