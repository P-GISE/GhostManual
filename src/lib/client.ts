import ky, { HTTPError } from "ky";
import { z } from "zod";
import { FollowupHistorySchema, ManualDraftSchema } from "./schemas";

export const fileTypeSchema = z.enum([
  "xlsx",
  "docx",
  "hwpx",
  "pptx",
  "csv",
  "hwp",
  "doc",
  "ppt",
  "pdf",
]);
export const extractionSchema = z.object({
  status: z.enum(["queued", "processing", "ready", "limited", "failed", "rejected"]),
  reason: z.string().nullable(),
  coverage: z.array(z.string()),
  resultId: z.string().nullable(),
});
export const versionedFilePattern = /\.(xlsx|docx|hwpx|pptx|csv|hwp|doc|ppt|pdf)$/i;
export const fileTypeLabels: Record<string, string> = {
  xlsx: "엑셀",
  docx: "워드",
  hwpx: "한글",
  pptx: "프레젠테이션",
  csv: "CSV",
  hwp: "한글",
  doc: "워드",
  ppt: "프레젠테이션",
  pdf: "PDF",
};
export const sourceSchema = z.object({
  createdByName: z.string().nullable().default(null),
  canDelete: z.boolean().default(true),
  id: z.uuid(),
  revisionId: z.uuid(),
  revision: z.number(),
  title: z.string(),
  text: z.string(),
  createdAt: z.string(),
  kind: z.enum(["text", "file"]).default("text"),
  fileType: fileTypeSchema.nullable().default(null),
  extraction: extractionSchema.optional(),
  openQuestions: z.number().default(0),
});
const questionSchema = z.object({
  id: z.uuid(),
  kind: z.string(),
  question: z.string(),
  answer: z.string().nullable(),
  skipped: z.boolean(),
  source: z.enum(["rule", "ai"]),
  groupPositions: z.array(z.number()),
  followup: FollowupHistorySchema.nullable().default(null),
  followupChecked: z.boolean().default(false),
});
export type Question = z.infer<typeof questionSchema>;
const fileBase = {
  fileType: fileTypeSchema.default("xlsx"),
  extraction: extractionSchema.optional(),
  revision: z.number(),
  revisionId: z.uuid(),
  createdAt: z.string(),
  uploadedByName: z.string().nullable(),
  uploadedByDepartment: z.string().nullable(),
  file: z.object({ name: z.string(), sizeBytes: z.number() }),
  compareStatus: z.enum([
    "first",
    "compared",
    "no_changes",
    "limit_exceeded",
    "pending",
    "failed",
    "rejected",
  ]),
};
export const revisionSummarySchema = z.object({
  ...fileBase,
  changeCount: z.number(),
  questionCount: z.number(),
  answeredCount: z.number(),
});
export type RevisionSummary = z.infer<typeof revisionSummarySchema>;
export const fileRevisionSchema = z.object({
  ...fileBase,
  id: z.uuid(),
  title: z.string(),
  aiSummary: z.string().nullable(),
  changes: z.array(
    z.object({
      position: z.number(),
      kind: z.string(),
      sheet: z.string().nullable(),
      range: z.string().nullable(),
      summary: z.record(z.string(), z.unknown()),
    }),
  ),
  questions: z.array(questionSchema),
  usage: z.object({ bytes: z.number(), limitBytes: z.number() }),
  preview: z
    .array(
      z.object({
        sheet: z.string(),
        hidden: z.boolean(),
        rows: z.number(),
        cols: z.number(),
        cells: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
      }),
    )
    .default([]),
});
export type FileRevision = z.infer<typeof fileRevisionSchema>;
export const questionResultSchema = questionSchema;
export const kst = (iso: string) =>
  new Date(iso).toLocaleString("sv-SE", { timeZone: "Asia/Seoul" }).slice(0, 16);
export const storagePercent = (bytes: number, limitBytes: number) =>
  limitBytes > 0 ? Math.min(100, Math.max(0, Math.round((bytes / limitBytes) * 100))) : 0;
export const fileSize = (bytes: number) => {
  if (bytes === 0) return "0 KB";
  return bytes < 1048576
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1048576).toFixed(1)} MB`;
};
export const publishedSchema = z.object({
  id: z.uuid(),
  manualId: z.uuid(),
  version: z.number(),
  sourceRevisionId: z.uuid(),
  content: ManualDraftSchema,
  provenance: z.string(),
  acknowledgedUnknowns: z.array(z.string()),
  history: z
    .object({
      v: z.literal(1).optional(),
      revisions: z.array(
        z.object({
          revision: z.number(),
          createdAt: z.string(),
          uploadedByName: z.string().nullable(),
          uploadedByDepartment: z.string().nullable(),
          fileName: z.string(),
          compareStatus: z.string(),
          aiSummary: z.string().nullable(),
          changes: z.array(
            z.object({
              kind: z.string(),
              sheet: z.string().nullable(),
              range: z.string().nullable(),
            }),
          ),
          questions: z.array(
            z.object({
              question: z.string(),
              answer: z.string().nullable(),
              skipped: z.boolean(),
              followup: FollowupHistorySchema.nullable().optional(),
            }),
          ),
        }),
      ),
    })
    .nullable()
    .default(null),
  createdAt: z.string(),
});
export type FileHistory = NonNullable<z.infer<typeof publishedSchema>["history"]>;
export const manualSchema = z.object({
  id: z.uuid(),
  sourceId: z.uuid(),
  sourceRevisionId: z.uuid(),
  draft: ManualDraftSchema,
  draftRevision: z.number(),
  publishedVersion: z.number().nullable(),
  published: publishedSchema.nullable(),
  needsReview: z.boolean(),
  provenance: z.string(),
  createdAt: z.string(),
});
export type Source = z.infer<typeof sourceSchema>;
export type Manual = z.infer<typeof manualSchema>;
// A signed-in account that still owes the terms agreement is sent to the consent page.
export const http = ky.create({
  retry: 0,
  timeout: false,
  credentials: "same-origin",
  hooks: {
    afterResponse: [
      async ({ response }) => {
        if (typeof window === "undefined") return;
        // 팀에서 나갔거나 내보내진 뒤의 팀 세션: 내 문서함으로 전환하고 문서함을 다시 연다.
        if (response.status === 401) {
          const left = await response
            .clone()
            .json()
            .catch(() => null);
          if (
            z.object({ error: z.object({ code: z.literal("workspace_left") }) }).safeParse(left)
              .success
          ) {
            await fetch("/api/session/workspace", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ workspaceId: null }),
              credentials: "same-origin",
            });
            window.location.assign("/library");
          }
          return;
        }
        if (response.status !== 403) return;
        const body = await response
          .clone()
          .json()
          .catch(() => null);
        if (
          z.object({ error: z.object({ code: z.literal("terms_required") }) }).safeParse(body)
            .success &&
          window.location.pathname !== "/welcome"
        )
          window.location.assign(
            `/welcome?next=${encodeURIComponent(window.location.pathname + window.location.search + window.location.hash)}`,
          );
      },
    ],
  },
});
export async function read<T>(path: string, schema: z.ZodType<T>, reader = false): Promise<T> {
  return schema.parse(
    await http.get(path, { headers: reader ? { "x-ghost-role": "reader" } : {} }).json(),
  );
}
// 로그인이 풀렸을 때 붙는 안내. 화면은 이 문구로 로그인 단추를 보여 줄지 정한다.
export const loginAgain = " 로그인 화면에서 다시 로그인해 주세요.";
export async function message(error: unknown): Promise<string> {
  if (error instanceof HTTPError) {
    const body = z
      .object({ error: z.object({ message: z.string(), code: z.string().optional() }) })
      .safeParse(error.data);
    // shortcut: 버전 충돌을 문구로 가려낸다(팀원 중복·한도 같은 409에는 맞지 않는 안내라서). 서버가 전용 코드를 주면 코드로 바꾼다.
    const instruction =
      error.response.status === 409 &&
      body.data?.error.code === "conflict" &&
      /변경|버전/.test(body.data.error.message)
        ? " 현재 입력을 복사해 두고 최신 버전을 다시 확인하세요."
        : error.response.status === 429
          ? " 잠시 후 다시 시도하세요."
          : error.response.status === 401 && body.data?.error.code !== "invalid_credentials"
            ? loginAgain
            : "";
    return (body.success ? body.data.error.message : "요청을 처리할 수 없습니다.") + instruction;
  }
  return error instanceof Error
    ? "연결 또는 응답을 확인할 수 없습니다. 입력을 유지하고 다시 시도하세요."
    : "요청을 처리할 수 없습니다.";
}
