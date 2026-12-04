import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { logout } from "../../src/lib/accounts.ts";
import { updateUser } from "../../src/lib/admin.ts";
import { setAITransportForTest } from "../../src/lib/ai.ts";
import { pool } from "../../src/lib/db.ts";
import { answerQuestion, createFileSource } from "../../src/lib/file-sources.ts";
import { followupPrompt, judgeFollowup } from "../../src/lib/followup.ts";
import {
  completeFollowup,
  dispatchFollowup,
  interruptFollowup,
  reserveFollowup,
} from "../../src/lib/followup-reservations.ts";
import { requireSession } from "../../src/lib/session.ts";
import { moveSource } from "../../src/lib/source-move.ts";
import { createTeam, removeMember, switchWorkspace } from "../../src/lib/teams.ts";
import { setupFileMail, signedInUser } from "./mail-helper.ts";

const cleanupUsers: string[] = [];
const cleanupWorkspaces: string[] = [];
const evidence: string[] = [];
beforeEach(() => {
  vi.stubEnv("AI_ENABLED", "true");
  vi.stubEnv("AI_FOLLOWUP_RESERVATIONS", "true");
  vi.stubEnv("AI_DAILY_LIMIT", "100000");
});
afterEach(async () => {
  await pool.query("DELETE FROM workspaces WHERE id=ANY($1::uuid[]) OR user_id=ANY($2::uuid[])", [
    cleanupWorkspaces,
    cleanupUsers,
  ]);
  await pool.query("DELETE FROM users WHERE id=ANY($1::uuid[])", [cleanupUsers]);
  cleanupUsers.length = 0;
  cleanupWorkspaces.length = 0;
  vi.unstubAllEnvs();
});
afterAll(async () => {
  try {
    await writeFile(
      "followup-reservation-evidence.json",
      JSON.stringify({ passedScenarios: evidence }),
    );
  } finally {
    await pool.end();
  }
});
async function user() {
  const value = await signedInUser(setupFileMail());
  if (!value.ctx.userId) throw new Error("Missing synthetic user");
  cleanupUsers.push(value.ctx.userId);
  return value;
}
async function fixture() {
  const { ctx, token } = await user();
  const source = await createFileSource(ctx, {
    title: "합성 예약 자료",
    fileName: "정산_1029.xlsx",
    bytes: new Uint8Array(readFileSync("tests/fixtures/xlsx/정산_1029.xlsx")),
  });
  const question = source.questions[0];
  if (!question) throw new Error("Missing synthetic question");
  await answerQuestion(ctx, source.id, 1, question.id, { answer: "답 A" });
  const reserve = () => reserveFollowup(ctx, source.id, 1, question.id, followupPrompt);
  return { ctx, token, source, question, reserve };
}
async function quota(scope: string) {
  return (
    (
      await pool.query<{ attempts: number }>(
        "SELECT attempts FROM usage_counters WHERE day=(now() AT TIME ZONE 'UTC')::date AND scope=$1 AND kind='followup'",
        [scope],
      )
    ).rows[0]?.attempts ?? 0
  );
}
async function reservation(id: string) {
  return (await pool.query("SELECT * FROM followup_reservations WHERE question_id=$1", [id]))
    .rows[0];
}
it("captures generation and prompt only after the question lock is acquired", async () => {
  const f = await fixture();
  const gate = await pool.connect();
  let pending: ReturnType<typeof f.reserve> | undefined;
  try {
    await gate.query("BEGIN");
    await gate.query("SELECT id FROM revision_questions WHERE id=$1 FOR UPDATE", [f.question.id]);
    pending = f.reserve();
    await expect
      .poll(
        async () =>
          (
            await pool.query(
              "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT q.answer_generation%'",
            )
          ).rows[0].n,
      )
      .toBeGreaterThan(0);
    await gate.query("UPDATE revision_questions SET answer='답 B',answered_at=now() WHERE id=$1", [
      f.question.id,
    ]);
    await gate.query("COMMIT");
    const ticket = await pending;
    expect(ticket?.payload).toMatchObject({ answer: "답 B" });
    expect(ticket?.generation).toBe("2");
    expect(await quota(f.ctx.workspaceId)).toBe(1);
    evidence.push("atomic-prompt-generation");
  } finally {
    await gate.query("ROLLBACK");
    gate.release();
    await pending;
  }
});
it("reclaims an undispatched lease with fencing and charges only the matching day/workspace/generation tuple", async () => {
  const f = await fixture();
  const first = await f.reserve();
  if (!first) throw new Error("No ticket");
  await pool.query(
    "UPDATE followup_reservations SET lease_until=now()-interval '1 second' WHERE question_id=$1",
    [f.question.id],
  );
  const second = await f.reserve();
  if (!second) throw new Error("No reclaimed ticket");
  expect(BigInt(second.fence)).toBeGreaterThan(BigInt(first.fence));
  expect(await quota(f.ctx.workspaceId)).toBe(1);
  expect(await dispatchFollowup(f.ctx, first)).toBe(false);
  await pool.query(
    "UPDATE followup_reservations SET lease_until=now()-interval '1 second',charged_day=charged_day-1 WHERE question_id=$1",
    [f.question.id],
  );
  const third = await f.reserve();
  expect(third).not.toBeNull();
  expect(await quota(f.ctx.workspaceId)).toBe(2);
  await answerQuestion(f.ctx, f.source.id, 1, f.question.id, { answer: "답 B" });
  const fourth = await f.reserve();
  expect(fourth?.generation).toBe("2");
  expect(await quota(f.ctx.workspaceId)).toBe(3);
  evidence.push("lease-fence-charge-tuple");
});
it("fences ABA, preserves the answer, and never automatically retries an unknown call", async () => {
  const f = await fixture();
  const ticket = await f.reserve();
  if (!ticket) throw new Error("No ticket");
  expect(await dispatchFollowup(f.ctx, ticket)).toBe(true);
  await answerQuestion(f.ctx, f.source.id, 1, f.question.id, { answer: "답 B" });
  await answerQuestion(f.ctx, f.source.id, 1, f.question.id, { answer: "답 A" });
  expect(await completeFollowup(f.ctx, ticket, "늦은 질문")).toBe(false);
  expect(await f.reserve()).toBeNull();
  await pool.query(
    "UPDATE followup_reservations SET charged_day=charged_day-1,lease_until=now()-interval '1 day' WHERE question_id=$1",
    [f.question.id],
  );
  expect(await f.reserve()).toBeNull();
  expect(await quota(f.ctx.workspaceId)).toBe(1);
  const row = (
    await pool.query(
      "SELECT answer,answer_generation,followup_checked_at FROM revision_questions WHERE id=$1",
      [f.question.id],
    )
  ).rows[0];
  expect(row).toEqual({ answer: "답 A", answer_generation: "3", followup_checked_at: null });
  expect((await reservation(f.question.id)).status).toBe("outcome_unknown");
  evidence.push("aba-unknown-no-retry");
});
it("keeps complete judgement immutable and rolls back the reservation with a failed judgement commit", async () => {
  const f = await fixture();
  const ticket = await f.reserve();
  if (!ticket) throw new Error("No ticket");
  await dispatchFollowup(f.ctx, ticket);
  await expect(completeFollowup(f.ctx, ticket, "x".repeat(501))).rejects.toBeDefined();
  expect((await reservation(f.question.id)).status).toBe("dispatched");
  expect(
    (
      await pool.query("SELECT followup_checked_at FROM revision_questions WHERE id=$1", [
        f.question.id,
      ])
    ).rows[0].followup_checked_at,
  ).toBeNull();
  expect(await completeFollowup(f.ctx, ticket, null)).toBe(true);
  expect(await completeFollowup(f.ctx, ticket, "다른 결과")).toBe(false);
  await answerQuestion(f.ctx, f.source.id, 1, f.question.id, { answer: "고친 원답" });
  expect(await f.reserve()).toBeNull();
  expect(await quota(f.ctx.workspaceId)).toBe(1);
  expect((await reservation(f.question.id)).status).toBe("complete");
  evidence.push("atomic-complete-rollback-immutable");
});
it.each(["dispatch", "complete"] as const)(
  "serializes administrator AI blocking before %s",
  async (stage) => {
    const f = await fixture();
    const admin = await user();
    await pool.query("UPDATE users SET is_admin=true WHERE id=$1", [admin.ctx.userId]);
    const ticket = await f.reserve();
    if (!ticket || !f.ctx.userId) throw new Error("No ticket");
    if (stage === "complete") await dispatchFollowup(f.ctx, ticket);
    const gate = await pool.connect();
    let blocked: Promise<unknown> | undefined;
    let action: Promise<boolean> | undefined;
    try {
      await gate.query("BEGIN");
      await gate.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [f.ctx.userId]);
      blocked = updateUser(admin.ctx, f.ctx.userId, { aiAllowed: false });
      await expect
        .poll(
          async () =>
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT email,is_admin,ai_allowed%'",
              )
            ).rows[0].n,
        )
        .toBeGreaterThan(0);
      action =
        stage === "dispatch"
          ? dispatchFollowup(f.ctx, ticket)
          : completeFollowup(f.ctx, ticket, "저장 금지");
      await gate.query("COMMIT");
      await blocked;
      expect(await action).toBe(false);
      expect(
        (
          await pool.query("SELECT followup_checked_at FROM revision_questions WHERE id=$1", [
            f.question.id,
          ])
        ).rows[0].followup_checked_at,
      ).toBeNull();
      evidence.push("admin-block-before-" + stage);
    } finally {
      await gate.query("ROLLBACK");
      gate.release();
      await blocked;
      await action;
    }
  },
);
it("keeps the unknown fence after logout removes the initiating session", async () => {
  const f = await fixture();
  const ticket = await f.reserve();
  if (!ticket) throw new Error("No ticket");
  await dispatchFollowup(f.ctx, ticket);
  await logout([f.token]);
  await expect(completeFollowup(f.ctx, ticket, null)).rejects.toMatchObject({ httpStatus: 401 });
  await interruptFollowup(ticket);
  const row = await reservation(f.question.id);
  expect(row.status).toBe("outcome_unknown");
  expect(row.session_id).toBeNull();
  evidence.push("logout-preserves-reservation");
});
it("invalidates a moved dispatched call without blocking the move or deleting author answers", async () => {
  const f = await fixture();
  const manager = await user();
  const team = await createTeam(manager.ctx, "합성 예약 이동");
  cleanupWorkspaces.push(team.id);
  await pool.query(
    "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
    [team.id, f.ctx.userId],
  );
  const ticket = await f.reserve();
  if (!ticket || !f.ctx.userId) throw new Error("No ticket");
  await dispatchFollowup(f.ctx, ticket);
  await moveSource(f.token, f.source.id, {
    targetWorkspaceId: team.id,
    acknowledgeAiHistoryDeletion: true,
  });
  await removeMember(manager.ctx, team.id, f.ctx.userId);
  await expect(completeFollowup(f.ctx, ticket, "늦은 결과")).rejects.toMatchObject({
    httpStatus: 404,
  });
  const row = await reservation(f.question.id);
  expect(row.status).toBe("outcome_unknown");
  expect(
    (
      await pool.query(
        "SELECT answer,workspace_id,followup_checked_at FROM revision_questions WHERE id=$1",
        [f.question.id],
      )
    ).rows[0],
  ).toEqual({ answer: "답 A", workspace_id: team.id, followup_checked_at: null });
  evidence.push("move-author-preserved-old-result-rejected");
});
it("does not leave a partial global charge or reservation when workspace quota is exhausted", async () => {
  const f = await fixture();
  await pool.query(
    "INSERT INTO usage_counters(day,scope,kind,attempts) VALUES((now() AT TIME ZONE 'UTC')::date,$1,'followup',30)",
    [f.ctx.workspaceId],
  );
  const before =
    (
      await pool.query(
        "SELECT attempts FROM usage_counters WHERE day=(now() AT TIME ZONE 'UTC')::date AND scope='global' AND kind='all'",
      )
    ).rows[0]?.attempts ?? 0;
  expect(await f.reserve()).toBeNull();
  expect(await reservation(f.question.id)).toBeUndefined();
  const after =
    (
      await pool.query(
        "SELECT attempts FROM usage_counters WHERE day=(now() AT TIME ZONE 'UTC')::date AND scope='global' AND kind='all'",
      )
    ).rows[0]?.attempts ?? 0;
  expect(after).toBe(before);
  evidence.push("quota-atomic-denial");
});
it("returns the current question on a duplicate reservation without dispatching a provider call", async () => {
  const f = await fixture();
  expect(await f.reserve()).not.toBeNull();
  expect(
    (await judgeFollowup(await requireSession(f.token), f.source.id, 1, f.question.id))
      .followupChecked,
  ).toBe(false);
  expect(await quota(f.ctx.workspaceId)).toBe(1);
  evidence.push("duplicate-response-no-call");
});

it("charges the destination tuple when an undispatched reservation moves to another workspace", async () => {
  const f = await fixture();
  const manager = await user();
  const team = await createTeam(manager.ctx, "합성 과금 이동");
  cleanupWorkspaces.push(team.id);
  await pool.query(
    "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
    [team.id, f.ctx.userId],
  );
  const original = await f.reserve();
  if (!original) throw new Error("No ticket");
  await moveSource(f.token, f.source.id, {
    targetWorkspaceId: team.id,
    acknowledgeAiHistoryDeletion: true,
  });
  const switched = await switchWorkspace(f.token, team.id);
  const target = await requireSession(switched.token);
  const moved = await reserveFollowup(target, f.source.id, 1, f.question.id, followupPrompt);
  expect(moved).not.toBeNull();
  expect(await quota(f.ctx.workspaceId)).toBe(1);
  expect(await quota(team.id)).toBe(1);
  const row = await reservation(f.question.id);
  expect(row.charged_workspace_id).toBe(team.id);
  expect(row.charged_generation).toBe(original.generation);
  evidence.push("move-charged-workspace-tuple");
});
it("does not reclaim an expired dispatched lease and rejects its late completion", async () => {
  const f = await fixture();
  const ticket = await f.reserve();
  if (!ticket) throw new Error("No ticket");
  await dispatchFollowup(f.ctx, ticket);
  await pool.query(
    "UPDATE followup_reservations SET lease_until=now()-interval '1 second' WHERE question_id=$1",
    [f.question.id],
  );
  expect(await f.reserve()).toBeNull();
  expect(await completeFollowup(f.ctx, ticket, null)).toBe(false);
  expect((await reservation(f.question.id)).status).toBe("outcome_unknown");
  expect(await quota(f.ctx.workspaceId)).toBe(1);
  evidence.push("expired-dispatched-no-retry");
});
it("allocates the last global slot to at most one of two questions", async () => {
  const first = await fixture();
  const second = await fixture();
  const count =
    (
      await pool.query(
        "SELECT attempts FROM usage_counters WHERE day=(now() AT TIME ZONE 'UTC')::date AND scope='global' AND kind='all'",
      )
    ).rows[0]?.attempts ?? 0;
  vi.stubEnv("AI_DAILY_LIMIT", String(count + 1));
  const attempts = await Promise.all([first.reserve(), second.reserve()]);
  expect(attempts.filter(Boolean)).toHaveLength(1);
  expect((await quota(first.ctx.workspaceId)) + (await quota(second.ctx.workspaceId))).toBe(1);
  expect(
    (
      await pool.query(
        "SELECT attempts FROM usage_counters WHERE day=(now() AT TIME ZONE 'UTC')::date AND scope='global' AND kind='all'",
      )
    ).rows[0]?.attempts,
  ).toBe(count + 1);
  evidence.push("last-global-slot-race");
});

it.each(["none", "reserved", "dispatched", "outcome_unknown"] as const)(
  "does not bypass %s after the reservation flag is unset",
  async (state) => {
    const f = await fixture();
    let calls = 0;
    const server = createServer(async (request, response) => {
      for await (const _chunk of request) {
        /* Drain synthetic request. */
      }
      calls++;
      response.writeHead(503, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          type: "error",
          error: { type: "overloaded_error", message: "synthetic failure" },
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing mock address");
      vi.stubEnv("ANTHROPIC_API_KEY", "fixture-key");
      setAITransportForTest({ baseURL: "http://127.0.0.1:" + address.port + "/v1", timeout: 1000 });
      if (state === "outcome_unknown") {
        await judgeFollowup(f.ctx, f.source.id, 1, f.question.id);
        expect(calls).toBe(1);
      } else if (state !== "none") {
        const ticket = await f.reserve();
        if (!ticket) throw new Error("Missing ticket");
        if (state === "dispatched") expect(await dispatchFollowup(f.ctx, ticket)).toBe(true);
      }
      expect((await reservation(f.question.id))?.status).toBe(state === "none" ? undefined : state);
      const before = calls;
      vi.stubEnv("AI_FOLLOWUP_RESERVATIONS", undefined);
      expect((await judgeFollowup(f.ctx, f.source.id, 1, f.question.id)).followupChecked).toBe(
        false,
      );
      expect(calls).toBe(before);
      expect(await quota(f.ctx.workspaceId)).toBe(state === "none" ? 0 : 1);
      evidence.push("flag-off-preserves-" + state);
    } finally {
      setAITransportForTest(null);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it.each(["dispatch", "complete"] as const)(
  "rejects %s after team membership and its session are revoked",
  async (stage) => {
    const f = await fixture();
    const manager = await user();
    const team = await createTeam(manager.ctx, "합성 권한 회수");
    cleanupWorkspaces.push(team.id);
    await pool.query(
      "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
      [team.id, f.ctx.userId],
    );
    await moveSource(f.token, f.source.id, {
      targetWorkspaceId: team.id,
      acknowledgeAiHistoryDeletion: true,
    });
    const switched = await switchWorkspace(f.token, team.id);
    const actor = await requireSession(switched.token);
    const ticket = await reserveFollowup(actor, f.source.id, 1, f.question.id, followupPrompt);
    if (!ticket || !f.ctx.userId) throw new Error("Missing ticket");
    if (stage === "complete") expect(await dispatchFollowup(actor, ticket)).toBe(true);
    await removeMember(manager.ctx, team.id, f.ctx.userId);
    await expect(
      stage === "dispatch"
        ? dispatchFollowup(actor, ticket)
        : completeFollowup(actor, ticket, null),
    ).rejects.toMatchObject({ httpStatus: 401 });
    await interruptFollowup(ticket);
    expect((await reservation(f.question.id)).status).toBe(
      stage === "dispatch" ? "cancelled" : "outcome_unknown",
    );
    expect(
      (
        await pool.query("SELECT followup_checked_at FROM revision_questions WHERE id=$1", [
          f.question.id,
        ])
      ).rows[0].followup_checked_at,
    ).toBeNull();
    expect(await quota(team.id)).toBe(1);
    evidence.push("membership-revoked-before-" + stage);
  },
);

it.each(["dispatch", "complete"] as const)(
  "serializes concurrent logout ahead of %s at the session row",
  async (stage) => {
    const f = await fixture();
    const ticket = await f.reserve();
    if (!ticket) throw new Error("Missing ticket");
    if (stage === "complete") expect(await dispatchFollowup(f.ctx, ticket)).toBe(true);
    const gate = await pool.connect();
    let leaving: Promise<void> | undefined;
    let action: Promise<{ error?: unknown; value?: boolean }> | undefined;
    try {
      await gate.query("BEGIN");
      await gate.query("SELECT id FROM sessions WHERE id=$1 FOR UPDATE", [f.ctx.sessionId]);
      leaving = logout([f.token]);
      await expect
        .poll(
          async () =>
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'DELETE FROM sessions WHERE token_hash = ANY%'",
              )
            ).rows[0].n,
        )
        .toBeGreaterThan(0);
      action = (
        stage === "dispatch"
          ? dispatchFollowup(f.ctx, ticket)
          : completeFollowup(f.ctx, ticket, null)
      ).then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
      await expect
        .poll(
          async () =>
            (
              await pool.query(
                "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE 'SELECT id FROM sessions WHERE id=%FOR SHARE'",
              )
            ).rows[0].n,
        )
        .toBeGreaterThan(0);
      await gate.query("COMMIT");
      await leaving;
      expect((await action).error).toMatchObject({ httpStatus: 401 });
      await interruptFollowup(ticket);
      expect((await reservation(f.question.id)).status).toBe(
        stage === "dispatch" ? "cancelled" : "outcome_unknown",
      );
      expect(
        (
          await pool.query("SELECT followup_checked_at FROM revision_questions WHERE id=$1", [
            f.question.id,
          ])
        ).rows[0].followup_checked_at,
      ).toBeNull();
      evidence.push("concurrent-logout-before-" + stage);
    } finally {
      await gate.query("ROLLBACK");
      gate.release();
      await leaving;
      await action;
    }
  },
);
