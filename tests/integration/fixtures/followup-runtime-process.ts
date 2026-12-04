import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { pool } from "../../../src/lib/db.ts";
import { answerQuestion, createFileSource } from "../../../src/lib/file-sources.ts";
import { followupPrompt } from "../../../src/lib/followup.ts";
import {
  completeFollowup,
  dispatchFollowup,
  reserveFollowup,
} from "../../../src/lib/followup-reservations.ts";
import { moveSource } from "../../../src/lib/source-move.ts";
import { createTeam } from "../../../src/lib/teams.ts";
import { setupFileMail, signedInUser } from "../mail-helper.ts";

const mail = setupFileMail();
try {
  const who = (
    await pool.query(
      "SELECT current_database() AS db,current_user AS actor,session_user AS login,has_schema_privilege(current_user,'public','CREATE') AS can_create",
    )
  ).rows[0];
  assert.match(who.db, /^gm_lead_[a-f0-9]{32}_test$/);
  assert.match(who.actor, /^gm_reservation_[a-f0-9]{32}$/);
  assert.equal(who.can_create, false);
  assert.equal(who.login, who.actor);
  const privileges = (
    await pool.query(
      "SELECT rolsuper,rolcreaterole,rolcreatedb,rolbypassrls,rolcanlogin FROM pg_roles WHERE rolname=current_user",
    )
  ).rows[0];
  assert.deepEqual(privileges, {
    rolsuper: false,
    rolcreaterole: false,
    rolcreatedb: false,
    rolbypassrls: false,
    rolcanlogin: true,
  });
  assert.equal(
    (
      await pool.query(
        "SELECT count(*)::int AS n FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)",
      )
    ).rows[0].n,
    0,
  );
  await assert.rejects(pool.query("UPDATE schema_migrations SET name=name"), { code: "42501" });
  await assert.rejects(
    pool.query("ALTER TABLE revision_questions ADD COLUMN denied_column integer"),
    { code: "42501" },
  );
  await assert.rejects(pool.query("ALTER ROLE " + who.actor + " CREATEROLE"), { code: "42501" });

  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM schema_migrations WHERE name LIKE '014_%'"))
      .rows[0].n,
    0,
  );
  const { ctx, token } = await signedInUser(mail);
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
  const team = await createTeam(ctx, "합성 제한 이동");
  const movedStates: string[] = [];
  for (const state of ["reserved", "dispatched"] as const) {
    const moved = await createFileSource(ctx, {
      title: "합성 이동 " + state,
      fileName: "정산_1029.xlsx",
      bytes: new Uint8Array(readFileSync("tests/fixtures/xlsx/정산_1029.xlsx")),
    });
    const q = moved.questions[0];
    assert.ok(q);
    await answerQuestion(ctx, moved.id, 1, q.id, { answer: "보존할 원답" });
    const reserved = await reserveFollowup(ctx, moved.id, 1, q.id, followupPrompt);
    assert.ok(reserved);
    if (state === "dispatched") assert.equal(await dispatchFollowup(ctx, reserved), true);
    const manual = randomUUID(),
      version = randomUUID(),
      share = randomUUID();
    const shareHash = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
    const content = { synthetic: "preserve-history" };
    await pool.query(
      "INSERT INTO manuals(id,workspace_id,source_id,source_revision_id,draft,provenance) VALUES($1,$2,$3,$4,$5,'human')",
      [manual, ctx.workspaceId, moved.id, moved.revisionId, content],
    );
    await pool.query(
      "INSERT INTO manual_versions(id,workspace_id,manual_id,version,source_revision_id,content,provenance,acknowledged_unknowns) VALUES($1,$2,$3,1,$4,$5,'human','[]')",
      [version, ctx.workspaceId, manual, moved.revisionId, content],
    );
    await pool.query("UPDATE manuals SET published_version=1 WHERE id=$1", [manual]);
    await pool.query(
      "INSERT INTO shares(id,workspace_id,manual_id,token_hash,expires_at) VALUES($1,$2,$3,$4,now()+interval '1 day')",
      [share, ctx.workspaceId, manual, shareHash],
    );
    const bytesBefore = (
      await pool.query("SELECT sha256,content FROM source_files WHERE revision_id=$1", [
        moved.revisionId,
      ])
    ).rows[0];
    await moveSource(token, moved.id, {
      targetWorkspaceId: team.id,
      acknowledgeAiHistoryDeletion: true,
    });
    const expected = state === "reserved" ? "cancelled" : "outcome_unknown";
    assert.equal(
      (await pool.query("SELECT status FROM followup_reservations WHERE question_id=$1", [q.id]))
        .rows[0].status,
      expected,
    );
    assert.deepEqual(
      (
        await pool.query(
          "SELECT answer,workspace_id,followup_checked_at FROM revision_questions WHERE id=$1",
          [q.id],
        )
      ).rows[0],
      { answer: "보존할 원답", workspace_id: team.id, followup_checked_at: null },
    );
    assert.deepEqual(
      (await pool.query("SELECT content,workspace_id FROM manual_versions WHERE id=$1", [version]))
        .rows[0],
      { content, workspace_id: team.id },
    );
    assert.deepEqual(
      (
        await pool.query("SELECT token_hash,workspace_id,revoked_at FROM shares WHERE id=$1", [
          share,
        ])
      ).rows[0],
      { token_hash: shareHash, workspace_id: team.id, revoked_at: null },
    );
    assert.deepEqual(
      (
        await pool.query("SELECT sha256,content FROM source_files WHERE revision_id=$1", [
          moved.revisionId,
        ])
      ).rows[0],
      bytesBefore,
    );
    movedStates.push(expected);
  }
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM workspaces WHERE lead_user_id IS NOT NULL"))
      .rows[0].n,
    0,
  );
  console.log(
    JSON.stringify({
      passed: true,
      restrictedRole: true,
      separateLogin: true,
      deniedPrivileges: ["schema_migrations", "DDL", "CREATEROLE"],
      movedStates,
      preserved: ["original", "authorAnswer", "manualHistory", "shareHash"],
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
