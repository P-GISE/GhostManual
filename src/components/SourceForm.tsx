"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { z } from "zod";
import { http, message, versionedFilePattern } from "../lib/client";
import { SourceInputSchema } from "../lib/schemas";
import { useCurrentWorkspace } from "./Teams";
import { useUnsavedChanges } from "./useUnsavedChanges";

const similarSchema = z.array(
  z.object({
    id: z.uuid(),
    title: z.string(),
    revision: z.number(),
    fileName: z.string(),
    sameAsLatest: z.boolean(),
  }),
);
type Similar = z.infer<typeof similarSchema>;
const titlesSchema = z.object({
  teams: z.array(z.object({ works: z.array(z.object({ title: z.string() })) })),
});
export async function sha256(file: File) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export function SourceForm() {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [similar, setSimilar] = useState<Similar | null>(null);
  const [sameTitle, setSameTitle] = useState(false);
  const workspace = useCurrentWorkspace();
  const lookup = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  function invalidateLookup() {
    lookup.current++;
    setSimilar(null);
    setSameTitle(false);
  }
  useUnsavedChanges(!submitted && !!(title || text || file));
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await register(false);
  }
  // Suggest a new version only among sources with the same file format.
  async function register(asNewSource: boolean) {
    if (busy || !workspace) return;
    const headers = { "x-ghost-workspace-id": workspace.id };
    const request = ++lookup.current;
    setError("");
    if (!file && !SourceInputSchema.safeParse({ title, text }).success) {
      setError("제목은 1~120자, 본문은 100~20,000자로 입력하세요.");
      return;
    }
    setBusy(true);
    try {
      if (file && versionedFilePattern.test(file.name) && !asNewSource) {
        const digest = await sha256(file);
        if (request !== lookup.current) {
          setBusy(false);
          return;
        }
        const params = new URLSearchParams({
          fileName: file.name,
          title,
          sha256: digest,
        });
        const found = similarSchema.parse(
          await http.get(`/api/sources/similar?${params}`, { headers }).json(),
        );
        if (request !== lookup.current) {
          setBusy(false);
          return;
        }
        if (found.length) {
          setSimilar(found);
          setBusy(false);
          return;
        }
      } else if (!asNewSource) {
        // shortcut: 검색 첫 쪽(10건)에서만 같은 제목을 찾고 조회가 실패하면 그대로 등록한다. 반드시 막아야 하면 서버 조회로 바꾼다.
        const params = new URLSearchParams({
          query: title.trim().slice(0, 100),
          workspaceId: workspace.id,
        });
        const found = await http
          .get(`/api/overview?${params}`, { headers })
          .json()
          .then((body) => titlesSchema.parse(body))
          .catch(() => null);
        if (request !== lookup.current) {
          setBusy(false);
          return;
        }
        if (found?.teams.some((t) => t.works.some((w) => w.title.trim() === title.trim()))) {
          setSameTitle(true);
          setBusy(false);
          return;
        }
      }
      let result: unknown;
      if (file) {
        const body = new FormData();
        body.set("title", title);
        body.set("file", file);
        result = await http.post("/api/sources", { body, headers }).json();
      } else result = await http.post("/api/sources", { json: { title, text }, headers }).json();
      const source = z.object({ id: z.uuid() }).parse(result);
      setSubmitted(true);
      router.push(`/sources/${source.id}`);
    } catch (e) {
      if (request === lookup.current) setError(await message(e));
      setBusy(false);
    }
  }
  async function addVersion(target: Similar[number]) {
    if (!file || busy || !workspace) return;
    const headers = { "x-ghost-workspace-id": workspace.id };
    setBusy(true);
    setError("");
    try {
      const body = new FormData();
      body.set("file", file);
      body.set("expectedRevision", String(target.revision));
      await http
        .post(`/api/sources/${target.id}/revisions`, { body, headers, timeout: 60000 })
        .json();
      setSubmitted(true);
      router.push(`/sources/${target.id}`);
    } catch (e) {
      setError(await message(e));
      setBusy(false);
    }
  }
  if (!workspace)
    return (
      <section className="prose">
        <h1>새 업무 등록</h1>
        {workspace === undefined ? (
          <p className="loading" role="status">
            문서함을 확인하고 있습니다.
          </p>
        ) : (
          <>
            <p className="error" role="alert">
              문서함을 확인하지 못했습니다. 새로고침하거나 내 문서함에서 다시 선택해 주세요.
            </p>
            <Link className="button" href="/library">
              내 문서함으로
            </Link>
          </>
        )}
      </section>
    );
  // 새 업무는 팀 문서함에만 올린다. 세션이 개인 문서함이면 팀을 고르게 돌려보낸다.
  if (workspace && workspace.name === null)
    return (
      <section className="prose">
        <span className="eyebrow">팀 문서함</span>
        <h1>새 업무 등록</h1>
        <p className="notice">
          새 업무는 팀 문서함에 올립니다. 내 문서함에서 올릴 팀의 "새 업무 등록"을 누르거나, 팀이
          없으면 팀 문서함을 먼저 만들어 주세요.
        </p>
        <Link className="button" href="/library">
          내 문서함으로
        </Link>
      </section>
    );
  return (
    <section className="prose">
      <span className="eyebrow">팀 문서함</span>
      <h1>새 업무 등록</h1>
      <p className="muted">
        평소 쓰던 업무 파일을 올리거나 업무 내용을 글로 적어 주세요. 올린 원본은 매뉴얼의 근거로
        보존됩니다.
      </p>
      <div className="notice">
        <p>
          <strong>처음 올리는 파일만 여기서 등록하세요.</strong> 이미 등록한 업무 파일의 다음
          버전이면 내 문서함에서 그 업무를 열어 <strong>새 버전 올리기</strong>를 누르세요. 여기서
          다시 올리면 이전 버전과 비교되지 않는 별개의 업무가 됩니다.
        </p>
        <p>
          업무는 팀 문서함에 보관되고, 올린 사람이 팀을 떠나도 팀에 남습니다. AI 기능이 활성화되면
          필요한 원문이 외부 AI 제공자에게 전송될 수 있습니다.
        </p>
      </div>
      <form onSubmit={submit}>
        <label htmlFor="title">업무 제목</label>
        <input
          id="title"
          required
          maxLength={120}
          value={title}
          onChange={(e) => {
            invalidateLookup();
            setTitle(e.target.value);
          }}
          placeholder="예: 월말 정산 업무 인수인계"
        />
        <label htmlFor="source-file">
          엑셀·TXT·Markdown 파일, 한글·워드·PPT·PDF·CSV <span className="help">선택 사항</span>
        </label>
        <div className="file-pick">
          <input
            id="source-file"
            ref={fileInput}
            type="file"
            accept=".xlsx,.docx,.hwpx,.pptx,.csv,.hwp,.doc,.ppt,.pdf,.txt,.md,.markdown"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              invalidateLookup();
            }}
            aria-describedby="file-help"
          />
          {file && (
            <button
              type="button"
              className="secondary icon-button"
              aria-label="선택한 파일 지우기"
              title="선택한 파일 지우기"
              disabled={busy}
              onClick={() => {
                if (fileInput.current) fileInput.current.value = "";
                setFile(null);
                invalidateLookup();
              }}
            >
              <svg
                aria-hidden="true"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" />
              </svg>
            </button>
          )}
        </div>
        <p id="file-help" className="help">
          엑셀·DOCX·HWPX·PPTX·CSV·HWP(v5)·DOC·PPT·PDF(최대 5 MB)는 원본과 버전을 보관하고 추출한
          내용을 비교합니다. 변환·OCR은 처리 시간이 걸리며 완료 전에는 다운로드·게시할 수 없습니다.
          매크로·암호 파일은 올릴 수 없습니다. CSV는 UTF-8 파일을 사용하세요. TXT·Markdown(UTF-8,
          최대 256 KiB)은 텍스트로 등록합니다.
        </p>
        {file ? (
          <p className="notice" role="status">
            파일을 올리면 업무 내용은 따로 쓰지 않습니다.{" "}
            {/\.xlsx$/i.test(file.name)
              ? "엑셀은 등록한 뒤 업무 화면의 질문에 답하며 설명을 남깁니다."
              : versionedFilePattern.test(file.name)
                ? "업무 파일은 처리 후 업무 화면의 질문에 답하며 설명을 남깁니다."
                : "파일 안의 글이 업무 내용으로 등록됩니다."}
            {text && " 입력한 업무 내용은 저장되지 않습니다. 쓰려면 파일 선택을 지우세요."}
          </p>
        ) : (
          <>
            <label htmlFor="text">업무 내용</label>
            <textarea
              id="text"
              rows={14}
              minLength={100}
              maxLength={20000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              aria-describedby="source-help source-error"
              placeholder="언제 시작하나요? 누가 담당하나요? 어떤 순서로 진행하나요? 주의할 점과 완료 기준을 적어 주세요."
            />
            <p id="source-help" className="help">
              100~20,000자 · 현재 {text.length.toLocaleString()}자. 개인정보와 회사 기밀을 제외해
              주세요.
            </p>
          </>
        )}
        {similar && file && (
          <fieldset className="panel" aria-label="기존 업무의 새 버전인가요?">
            <h2>기존 업무의 새 버전인가요?</h2>
            <p>
              <strong>{file.name}</strong>은 이미 올린 같은 형식의 업무와 이름이나 내용이
              비슷합니다. 같은 파일의 다음 버전이라면 새 버전으로 올려야 이전 버전과 비교해 바뀐
              부분을 묻습니다.
            </p>
            {similar.map((s) => (
              <div key={s.id} className="actions">
                <button type="button" disabled={busy} onClick={() => addVersion(s)}>
                  「{s.title}」의 새 버전으로 올리기
                </button>
                <span className="help">
                  {s.fileName} · 현재 v{s.revision}
                  {s.sameAsLatest ? " · 최신 버전과 내용이 같습니다" : ""}
                </span>
              </div>
            ))}
            <div className="actions">
              <button
                type="button"
                className="secondary"
                disabled={busy}
                onClick={() => register(true)}
              >
                새 업무로 등록
              </button>
            </div>
          </fieldset>
        )}
        {error && (
          <p id="source-error" className="error" role="alert">
            {error}
          </p>
        )}
        {sameTitle && (
          <p className="notice" role="alert">
            이 팀 문서함에 같은 제목의 업무가 이미 있습니다. 다른 업무라면 제목을 바꾸면 문서함에서
            구분하기 쉽습니다. 같은 제목으로 두려면 아래 단추를 누르세요.
          </p>
        )}
        {!(similar && file) && (
          <div className="actions">
            {sameTitle ? (
              <button type="button" disabled={busy} onClick={() => register(true)}>
                {busy ? "등록하고 있습니다…" : "같은 제목으로 등록"}
              </button>
            ) : (
              <button type="submit" disabled={busy}>
                {busy ? "등록하고 있습니다…" : "업무 등록"}
              </button>
            )}
          </div>
        )}
      </form>
    </section>
  );
}
