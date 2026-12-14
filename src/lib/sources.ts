import { z } from "zod";
import { type DbClient, transaction } from "./db.ts";
import { AppError } from "./errors.ts";
import { type SourceInput, SourceInputSchema } from "./schemas.ts";
import { assertSession, lockAccountSession } from "./session.ts";
import { newId, RevisionIdSchema, type SessionContext, SourceIdSchema } from "./types.ts";

const SourceViewSchema = z.object({
  id: SourceIdSchema,
  revisionId: RevisionIdSchema,
  revision: z.number().int(),
  title: z.string(),
  text: z.string(),
  createdAt: z.date(),
  kind: z.enum(["text", "file"]),
  fileType: z.enum(["xlsx", "docx", "hwpx", "pptx", "csv", "hwp", "doc", "ppt", "pdf"]).nullable(),
  extraction: z
    .object({
      status: z.enum(["queued", "processing", "ready", "limited", "failed", "rejected"]),
      reason: z.string().nullable(),
      coverage: z.array(z.string()),
      resultId: z.string().nullable(),
    })
    .optional(),
  uploadedByName: z.string().nullable(),
  uploadedByDepartment: z.string().nullable(),
  // 팀 문서함에서만 채운다: 이 업무를 처음 올린 사람의 당시 이름.
  createdByName: z.string().nullable(),
  // 팀원은 본인이 올린 업무만 지울 수 있다. 화면이 삭제 조작을 숨기는 데 쓰고, 실제 검사는 삭제 API가 한다.
  canDelete: z.boolean(),
});
export type SourceView = z.infer<typeof SourceViewSchema>;
export const fileReadonly = () =>
  new AppError("file_source_readonly", 422, "파일 자료는 새 버전을 올려서 바꿉니다.");
export async function assertSourceWrite(
  db: DbClient,
  ctx: SessionContext,
  input: SourceInput,
  creating: boolean,
) {
  // assertSession already locks this workspace row until the write commits.
  const usage = await db.query<Record<string, unknown>>(
    `SELECT (SELECT count(*) FROM sources WHERE workspace_id=$1) AS sources,
      count(*) AS revisions, COALESCE(sum(octet_length(title)+octet_length(text)),0) AS bytes,
      count(*) FILTER (WHERE created_at>now()-interval '1 minute') AS recent
      FROM source_revisions WHERE workspace_id=$1`,
    [ctx.workspaceId],
  );
  const count = z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
  const totals = z
    .object({ sources: count, revisions: count, bytes: count, recent: count })
    .parse(usage.rows[0]);
  const incoming = Buffer.byteLength(input.title, "utf8") + Buffer.byteLength(input.text, "utf8");
  if (
    (creating && totals.sources >= 50) ||
    totals.revisions >= 200 ||
    totals.bytes + incoming > 2 * 1024 * 1024
  )
    throw new AppError(
      "storage_quota",
      429,
      "작업 공간의 자료 보관 한도에 도달했습니다. 새 작업 공간을 이용하세요.",
    );
  if (totals.recent >= 20)
    throw new AppError(
      "source_write_limit",
      429,
      "자료 저장이 너무 빠릅니다. 잠시 후 다시 시도하세요.",
    );
}
// Copies the uploader's current name and department onto the revision; `param` holds the session id.
export const uploader = (param: string) =>
  `(SELECT u.name FROM sessions se JOIN users u ON u.id=se.user_id WHERE se.id=${param}),(SELECT u.department FROM sessions se JOIN users u ON u.id=se.user_id WHERE se.id=${param})`;
export function paragraphs(text: string) {
  return text
    .split(/\n\s*\n/)
    .filter((p) => p.trim())
    .map((text, index) => ({ id: "p" + (index + 1), text: text.trim() }));
}
export async function sourceInTransaction(
  db: DbClient,
  ctx: SessionContext,
  id: string,
  revision?: number,
): Promise<SourceView> {
  const found = await db.query<Record<string, unknown>>(
    `SELECT s.id,r.id AS "revisionId",r.revision,r.title,r.text,r.created_at AS "createdAt",s.kind,s.file_type AS "fileType",r.uploaded_by_name AS "uploadedByName",r.uploaded_by_department AS "uploadedByDepartment",s.created_by AS "createdBy",(SELECT first.uploaded_by_name FROM source_revisions first WHERE first.source_id=s.id AND first.revision=1) AS "firstUploader" FROM sources s JOIN source_revisions r ON r.source_id=s.id AND r.revision=COALESCE($3,s.revision) WHERE s.id=$1 AND s.workspace_id=$2 AND ($4::uuid IS NULL OR EXISTS(SELECT 1 FROM manuals m WHERE m.id=$4 AND m.source_id=s.id AND m.published_version IS NOT NULL AND m.needs_review=false AND EXISTS(SELECT 1 FROM manual_versions mv WHERE mv.manual_id=m.id AND mv.version=m.published_version AND mv.source_revision_id=r.id)))`,
    [id, ctx.workspaceId, revision ?? null, ctx.manualId],
  );
  if (!found.rows[0]) throw new AppError("not_found", 404, "업무를 찾을 수 없습니다.");
  const { createdBy, firstUploader, ...row } = found.rows[0];
  const source = SourceViewSchema.parse({
    ...row,
    createdByName: ctx.teamRole ? (firstUploader ?? null) : null,
    canDelete: ctx.role === "owner" && (ctx.teamRole !== "member" || createdBy === ctx.userId),
  });
  if (source.kind === "file" && source.fileType !== "xlsx") {
    const state = await db.query(
      `SELECT j.status, r.reason, COALESCE(r.coverage,'[]'::jsonb) AS coverage,r.id AS "resultId" FROM document_jobs j LEFT JOIN document_results r ON r.revision_id=j.revision_id WHERE j.revision_id=$1`,
      [source.revisionId],
    );
    source.extraction = SourceViewSchema.shape.extraction.parse(state.rows[0]);
    if (ctx.role === "reader" && !["ready", "limited"].includes(source.extraction?.status ?? ""))
      throw new AppError("not_found", 404, "업무를 찾을 수 없습니다.");
  }
  return source;
}
export async function createSource(ctx: SessionContext, input: SourceInput): Promise<SourceView> {
  const parsed = SourceInputSchema.parse(input);
  return transaction(async (db) => {
    await assertSession(db, ctx, true);
    await assertSourceWrite(db, ctx, parsed, true);
    const id = newId();
    await db.query(
      "INSERT INTO sources(id,workspace_id,revision,created_by) VALUES($1,$2,1,(SELECT user_id FROM sessions WHERE id=$3))",
      [id, ctx.workspaceId, ctx.sessionId],
    );
    await db.query(
      `INSERT INTO source_revisions(id,workspace_id,source_id,revision,title,text,uploaded_by_name,uploaded_by_department) SELECT $1,$2,$3,1,$4,$5,${uploader("$6")}`,
      [newId(), ctx.workspaceId, id, parsed.title, parsed.text, ctx.sessionId],
    );
    return sourceInTransaction(db, ctx, id);
  });
}
export async function getSource(ctx: SessionContext, id: string, revision?: number) {
  return transaction(async (db) => {
    await assertSession(db, ctx);
    return sourceInTransaction(db, ctx, id, revision);
  });
}

// Only identify a team the account can already open. The source stays in its own workspace.
export async function findSourceTeam(ctx: SessionContext, id: string) {
  if (ctx.role !== "owner" || !ctx.userId) return null;
  return transaction(async (db) => {
    await lockAccountSession(db, ctx);
    const { rows } = await db.query<{ id: string; name: string }>(
      `SELECT w.id, w.team_name AS name
         FROM sources s JOIN workspaces w ON w.id = s.workspace_id
         JOIN workspace_members m ON m.workspace_id = w.id AND m.user_id = $2
        WHERE s.id = $1 AND w.id <> $3 AND w.team_name IS NOT NULL AND w.expires_at > now()`,
      [id, ctx.userId, ctx.workspaceId],
    );
    return rows[0] ?? null;
  });
}
export async function updateSource(
  ctx: SessionContext,
  id: string,
  input: SourceInput,
  expectedRevision: number,
) {
  const parsed = SourceInputSchema.parse(input);
  return transaction(async (db) => {
    await assertSession(db, ctx, true);
    const old = await sourceInTransaction(db, ctx, id);
    if (old.kind === "file") throw fileReadonly();
    if (old.revision !== expectedRevision)
      throw new AppError("conflict", 409, "자료가 변경됐습니다. 새 버전을 확인하세요.");
    await assertSourceWrite(db, ctx, parsed, false);
    await db.query("UPDATE sources SET revision=revision+1 WHERE id=$1", [id]);
    await db.query(
      `INSERT INTO source_revisions(id,workspace_id,source_id,revision,title,text,uploaded_by_name,uploaded_by_department) SELECT $1,$2,$3,$4,$5,$6,${uploader("$7")}`,
      [newId(), ctx.workspaceId, id, old.revision + 1, parsed.title, parsed.text, ctx.sessionId],
    );
    await db.query("UPDATE manuals SET needs_review=true WHERE source_id=$1", [id]);
    return sourceInTransaction(db, ctx, id);
  });
}
export async function listSources(ctx: SessionContext) {
  return transaction(async (db) => {
    await assertSession(db, ctx, true);
    // openQuestions: unanswered, unskipped questions across all versions, the library's "to do" count.
    const rows = await db.query<{ id: string; open: number }>(
      `SELECT s.id,(SELECT count(*)::int FROM revision_questions q JOIN source_revisions r ON r.id=q.revision_id
         WHERE r.source_id=s.id AND q.answer IS NULL AND NOT q.skipped) AS open
       FROM sources s WHERE s.workspace_id=$1 ORDER BY s.created_at DESC`,
      [ctx.workspaceId],
    );
    return Promise.all(
      rows.rows.map(async (row) => ({
        ...(await sourceInTransaction(db, ctx, z.uuid().parse(row.id))),
        openQuestions: row.open,
      })),
    );
  });
}
