import { z } from "zod";
import { type DbClient, transaction } from "./db.ts";
import { AppError } from "./errors.ts";
import {
  type FileRevisionView,
  fileRevisionInTransaction,
  type QuestionView,
} from "./file-sources.ts";
import { reserveDailyAiInTransaction } from "./operations.ts";
import { assertSession } from "./session.ts";
import type { SessionContext } from "./types.ts";

const rowSchema = z.object({
  question_id: z.uuid(),
  source_id: z.uuid(),
  revision_id: z.uuid(),
  workspace_id: z.uuid(),
  actor_id: z.uuid().nullable(),
  session_id: z.uuid().nullable(),
  answer_generation: z.string(),
  fence: z.string(),
  status: z.enum(["reserved", "dispatched", "complete", "cancelled", "outcome_unknown"]),
  charged_day: z.string(),
  charged_workspace_id: z.uuid(),
  charged_generation: z.string(),
  live: z.boolean(),
});
const columns = "*,charged_day::text AS charged_day,lease_until>now() AS live";
export type FollowupTicket = {
  questionId: string;
  sourceId: string;
  revision: number;
  revisionId: string;
  generation: string;
  fence: string;
  payload: unknown;
};

// Admin changes take 782403 before their workspace/user locks; move/quota take 782402.
async function lockContext(db: DbClient, ctx: SessionContext): Promise<boolean> {
  await db.query("SELECT pg_advisory_xact_lock(782403)");
  await db.query("SELECT pg_advisory_xact_lock(782402)");
  await assertSession(db, ctx, true);
  const effective = await db.query<{ ai_allowed: boolean }>(
    `SELECT u.ai_allowed FROM workspaces w JOIN users u ON u.id=COALESCE(w.user_id,$2::uuid)
     WHERE w.id=$1 FOR SHARE OF u`,
    [ctx.workspaceId, ctx.userId],
  );
  const session = await db.query(
    "SELECT id FROM sessions WHERE id=$1 AND workspace_id=$2 AND expires_at>now() FOR SHARE",
    [ctx.sessionId, ctx.workspaceId],
  );
  if (!session.rowCount) throw new AppError("unauthorized", 401, "세션이 만료됐습니다.");
  return (effective.rows[0]?.ai_allowed ?? false) && process.env["AI_ENABLED"] === "true";
}
async function schemaReady(db: DbClient) {
  const found = await db.query<{ ready: boolean }>(
    `SELECT to_regclass('public.followup_reservations') IS NOT NULL
     AND EXISTS(SELECT FROM schema_migrations WHERE name='015_followup_reservations.sql') AS ready`,
  );
  if (!found.rows[0]?.ready)
    throw new AppError("followup_unavailable", 503, "추가 확인을 준비 중입니다.");
}
async function questionState(
  db: DbClient,
  ctx: SessionContext,
  source: string,
  revision: number,
  question: string,
) {
  const locked = await db.query<{ answer_generation: string }>(
    `SELECT q.answer_generation FROM revision_questions q JOIN source_revisions r ON r.id=q.revision_id
     WHERE q.id=$1 AND r.source_id=$2 AND r.revision=$3 AND q.workspace_id=$4 FOR UPDATE OF q`,
    [question, source, revision, ctx.workspaceId],
  );
  if (!locked.rows[0]) throw new AppError("not_found", 404, "질문을 찾을 수 없습니다.");
  const view = await fileRevisionInTransaction(db, ctx, source, revision);
  const item = view.questions.find((value) => value.id === question);
  if (!item) throw new AppError("not_found", 404, "질문을 찾을 수 없습니다.");
  return { view, item, generation: locked.rows[0].answer_generation };
}
async function reservation(db: DbClient, id: string) {
  const found = await db.query(
    `SELECT ${columns} FROM followup_reservations WHERE question_id=$1 FOR UPDATE`,
    [id],
  );
  return found.rows[0] ? rowSchema.parse(found.rows[0]) : null;
}
async function cancel(db: DbClient, ticket: FollowupTicket, dispatched: boolean, code: string) {
  await db.query(
    `UPDATE followup_reservations SET status=$3,finished_at=now(),updated_at=now(),error_code=$4
     WHERE question_id=$1 AND fence=$2 AND status=$5`,
    [
      ticket.questionId,
      ticket.fence,
      dispatched ? "outcome_unknown" : "cancelled",
      code,
      dispatched ? "dispatched" : "reserved",
    ],
  );
}
export async function reserveFollowup(
  ctx: SessionContext,
  sourceId: string,
  revision: number,
  questionId: string,
  makePayload: (view: FileRevisionView, question: QuestionView) => unknown,
): Promise<FollowupTicket | null> {
  return transaction(async (db) => {
    const allowed = await lockContext(db, ctx);
    await schemaReady(db);
    const { view, item, generation } = await questionState(db, ctx, sourceId, revision, questionId);
    if (!allowed || item.followupChecked || item.answer === null || item.skipped) return null;
    const previous = await reservation(db, questionId);
    if (previous?.status === "dispatched" && !previous.live) {
      await db.query(
        "UPDATE followup_reservations SET status='outcome_unknown',finished_at=now(),updated_at=now(),error_code='interrupted' WHERE question_id=$1",
        [questionId],
      );
      return null;
    }
    if (
      previous &&
      (previous.status === "complete" ||
        previous.status === "outcome_unknown" ||
        previous.status === "dispatched" ||
        (previous.status === "reserved" && previous.live))
    )
      return null;
    const today = (
      await db.query<{ day: string }>("SELECT (now() AT TIME ZONE 'UTC')::date::text AS day")
    ).rows[0]?.day;
    if (!today) throw new Error("Missing database date");
    const alreadyCharged =
      previous?.charged_day === today &&
      previous.charged_workspace_id === ctx.workspaceId &&
      previous.charged_generation === generation;
    if (!alreadyCharged && !(await reserveDailyAiInTransaction(db, ctx, "followup", 30)))
      return null;
    const saved = await db.query<{ fence: string }>(
      `INSERT INTO followup_reservations(question_id,source_id,revision_id,workspace_id,actor_id,session_id,
       answer_generation,fence,status,charged_day,charged_workspace_id,charged_generation,lease_until)
       VALUES($1,$2,$3,$4,$5,$6,$7,1,'reserved',$8,$4,$7,now()+interval '60 seconds')
       ON CONFLICT(question_id) DO UPDATE SET workspace_id=EXCLUDED.workspace_id,actor_id=EXCLUDED.actor_id,
       session_id=EXCLUDED.session_id,answer_generation=EXCLUDED.answer_generation,fence=followup_reservations.fence+1,
       status='reserved',charged_day=EXCLUDED.charged_day,charged_workspace_id=EXCLUDED.charged_workspace_id,
       charged_generation=EXCLUDED.charged_generation,lease_until=EXCLUDED.lease_until,dispatched_at=NULL,
       finished_at=NULL,error_code=NULL,updated_at=now() RETURNING fence`,
      [
        questionId,
        sourceId,
        view.revisionId,
        ctx.workspaceId,
        ctx.userId,
        ctx.sessionId,
        generation,
        today,
      ],
    );
    const fence = saved.rows[0]?.fence;
    if (!fence) throw new Error("Reservation missing");
    // The payload and generation come from this same workspace-locked transaction.
    return {
      questionId,
      sourceId,
      revision,
      revisionId: view.revisionId,
      generation,
      fence,
      payload: makePayload(view, item),
    };
  });
}
export async function dispatchFollowup(
  ctx: SessionContext,
  ticket: FollowupTicket,
): Promise<boolean> {
  return transaction(async (db) => {
    const allowed = await lockContext(db, ctx);
    const state = await questionState(db, ctx, ticket.sourceId, ticket.revision, ticket.questionId);
    const row = await reservation(db, ticket.questionId);
    if (!row || row.fence !== ticket.fence || row.status !== "reserved") return false;
    if (
      !allowed ||
      !row.live ||
      row.session_id !== ctx.sessionId ||
      row.workspace_id !== ctx.workspaceId ||
      state.generation !== ticket.generation ||
      state.item.answer === null ||
      state.item.skipped ||
      state.item.followupChecked
    ) {
      await cancel(db, ticket, false, "not_allowed");
      return false;
    }
    const today = (
      await db.query<{ day: string }>("SELECT (now() AT TIME ZONE 'UTC')::date::text AS day")
    ).rows[0]?.day;
    if (
      row.charged_day !== today ||
      row.charged_workspace_id !== ctx.workspaceId ||
      row.charged_generation !== state.generation
    ) {
      if (!(await reserveDailyAiInTransaction(db, ctx, "followup", 30))) {
        await cancel(db, ticket, false, "not_allowed");
        return false;
      }
    }
    await db.query(
      `UPDATE followup_reservations SET status='dispatched',dispatched_at=now(),updated_at=now(),
       charged_day=(now() AT TIME ZONE 'UTC')::date,charged_workspace_id=$3,charged_generation=$4
       WHERE question_id=$1 AND fence=$2`,
      [ticket.questionId, ticket.fence, ctx.workspaceId, state.generation],
    );
    return true;
  });
}
export async function completeFollowup(
  ctx: SessionContext,
  ticket: FollowupTicket,
  question: string | null,
): Promise<boolean> {
  return transaction(async (db) => {
    const allowed = await lockContext(db, ctx);
    const state = await questionState(db, ctx, ticket.sourceId, ticket.revision, ticket.questionId);
    const row = await reservation(db, ticket.questionId);
    if (!row || row.fence !== ticket.fence || row.status !== "dispatched") return false;
    if (
      !allowed ||
      !row.live ||
      row.session_id !== ctx.sessionId ||
      row.workspace_id !== ctx.workspaceId ||
      state.generation !== ticket.generation ||
      state.item.answer === null ||
      state.item.skipped ||
      state.item.followupChecked
    ) {
      await cancel(db, ticket, true, "not_allowed");
      return false;
    }
    const saved = await db.query(
      `UPDATE revision_questions SET followup_checked_at=now(),followup_question=$1
       WHERE id=$2 AND revision_id=$3 AND workspace_id=$4 AND answer_generation=$5
       AND followup_checked_at IS NULL AND answer IS NOT NULL AND NOT skipped`,
      [question, ticket.questionId, ticket.revisionId, ctx.workspaceId, ticket.generation],
    );
    if (saved.rowCount !== 1) throw new Error("Judgement changed");
    await db.query(
      "UPDATE followup_reservations SET status='complete',finished_at=now(),updated_at=now() WHERE question_id=$1 AND fence=$2",
      [ticket.questionId, ticket.fence],
    );
    return true;
  });
}
export async function interruptFollowup(ticket: FollowupTicket) {
  await transaction(async (db) => {
    await db.query(
      `UPDATE followup_reservations SET status=CASE WHEN status='dispatched' THEN 'outcome_unknown' ELSE 'cancelled' END,
       finished_at=now(),updated_at=now(),error_code='ai_failed'
       WHERE question_id=$1 AND fence=$2 AND status IN ('reserved','dispatched')`,
      [ticket.questionId, ticket.fence],
    );
  });
}

// A rollback of the flag must never turn an existing reservation into a legacy retry.
export async function legacyFollowupAllowed(): Promise<boolean> {
  try {
    return await transaction(async (db) => {
      const state = (
        await db.query<{ table_ready: boolean; migration_ready: boolean; legacy_ready: boolean }>(
          "SELECT to_regclass('public.followup_reservations') IS NOT NULL AS table_ready,EXISTS(SELECT FROM schema_migrations WHERE name='015_followup_reservations.sql') AS migration_ready,(SELECT count(*)=13 AND max(name)='013_team_lead_expand.sql' FROM schema_migrations) AS legacy_ready",
        )
      ).rows[0];
      if (!state) return false;
      return !state.table_ready && !state.migration_ready && state.legacy_ready;
    });
  } catch {
    return false;
  }
}
