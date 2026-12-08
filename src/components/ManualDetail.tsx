"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { z } from "zod";
import {
  http,
  kst,
  type Manual,
  manualSchema,
  message,
  read,
  type Source,
  sourceSchema,
} from "../lib/client";
import { blockingSections, toSections } from "../lib/sections";
import { shownManualTitle } from "../lib/task-state";
import { FileHistory } from "./FileHistory";
import { LoginAgain } from "./LoginAgain";
import { ManualChat } from "./ManualChat";
import { ManualContent } from "./ManualContent";
import { ManualVersionComparison } from "./ManualVersionComparison";
import { usePageTitle } from "./usePageTitle";

const sharingSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("private") }),
  z.object({ mode: z.literal("link"), url: z.string() }),
]);
type Sharing = z.infer<typeof sharingSchema>;
export function ManualDetail({
  id,
  reader = false,
}: {
  readonly id: string;
  readonly reader?: boolean;
}) {
  const [manual, setManual] = useState<Manual | null>(null);
  // 게시본과 같은 화면에서는 제목 끝의 "(초안)"을 떼고 보여 준다.
  const title = !manual
    ? undefined
    : reader
      ? shownManualTitle(manual.published?.content.title ?? null, true)
      : shownManualTitle(
          manual.draft.title,
          !!manual.published &&
            !manual.needsReview &&
            JSON.stringify(manual.published.content) === JSON.stringify(manual.draft),
        );
  usePageTitle(title);
  const [publishedNotice, setPublishedNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [unknowns, setUnknowns] = useState(false);
  const [source, setSource] = useState<Source | null>(null);
  const [limitedAcknowledged, setLimitedAcknowledged] = useState(false);
  const [sharing, setSharing] = useState<Sharing | null>(null);
  // The radio reflects the choice immediately; the link appears when the server confirms.
  const [sharingMode, setSharingMode] = useState<Sharing["mode"] | null>(null);
  useEffect(() => {
    if (!reader) {
      setSharing(null);
      setSharingMode(null);
      read(`/api/shares?manualId=${id}`, sharingSchema)
        .then((value) => {
          setSharing(value);
          setSharingMode(value.mode);
        })
        .catch(async (e) => setError(await message(e)));
    }
    read(`/api/manuals/${id}`, manualSchema, reader)
      .then((current) => {
        setManual(current);
        if (!reader)
          void read(`/api/sources/${current.sourceId}`, sourceSchema)
            .then(setSource)
            .catch(async (e) => setError(await message(e)));
      })
      .catch(async (e) => setError(await message(e)));
  }, [id, reader]);
  async function publish() {
    if (!manual) return;
    setBusy(true);
    setError("");
    setPublishedNotice("");
    try {
      await http
        .post(`/api/manuals/${id}/publish`, {
          json: {
            expectedRevision: manual.draftRevision,
            acknowledgedUnknowns: unknowns ? manual.draft.unknowns : [],
            limitedAcknowledged,
          },
        })
        .json();
      const next = await read(`/api/manuals/${id}`, manualSchema);
      setManual(next);
      setPublishedNotice(
        `버전 ${next.publishedVersion} 게시를 마쳤습니다. 아래에서 링크 공유를 켜면 후임자가 볼 수 있습니다.`,
      );
      setConfirmed(false);
      setLimitedAcknowledged(false);
    } catch (e) {
      setError(await message(e));
    } finally {
      setBusy(false);
    }
  }
  async function changeSharing(mode: Sharing["mode"]) {
    if (!sharing) return;
    setBusy(true);
    setError("");
    setSharingMode(mode);
    try {
      setSharing(
        sharingSchema.parse(await http.put("/api/shares", { json: { manualId: id, mode } }).json()),
      );
    } catch (e) {
      setSharingMode(sharing.mode);
      setError(await message(e));
    } finally {
      setBusy(false);
    }
  }

  if (!manual)
    return error ? (
      <>
        <p className="error" role="alert">
          {error}
        </p>
        <p>
          <LoginAgain error={error}>
            <Link href="/library">내 문서함으로</Link>
          </LoginAgain>
        </p>
      </>
    ) : (
      <p role="status">매뉴얼을 불러오고 있습니다.</p>
    );
  const content = reader ? manual.published?.content : manual.draft;
  if (!content)
    return (
      <p className="error" role="alert">
        공유할 검수 버전이 없습니다.
      </p>
    );
  const published = manual.published;
  // 작성자에게도 게시 여부를 보인다. 게시 뒤 초안을 고쳤으면 미게시 변경이다.
  const sameAsPublished =
    !!published && JSON.stringify(published.content) === JSON.stringify(content);
  // 게시본과 같고 원본도 그대로면 검수 칸을 다시 보이지 않는다.
  const upToDate = sameAsPublished && !manual.needsReview;
  const sourceBlocked =
    !reader &&
    (!source || (!!source.extraction && !["ready", "limited"].includes(source.extraction.status)));
  const limitedSource = source?.extraction?.status === "limited";
  const missing = blockingSections(content);
  const sectionName = (field: string) => {
    const [id, index] = field.split(".");
    const name = id === "title" ? "제목" : toSections(content).find((s) => s.id === id)?.name;
    return name ? name + (index === undefined ? "" : ` ${Number(index) + 1}번째`) : field;
  };
  return (
    <>
      {/* Print/PDF: only the published, reviewed version and its frozen change history. */}
      {published && (
        <article className="print-sheet">
          <p className="help">GhostManual 인수인계 매뉴얼</p>
          <h1>{shownManualTitle(published.content.title, true)}</h1>
          <p className="help">
            검수 완료 · 버전 {published.version} · 게시 {kst(published.createdAt)}
          </p>
          <ManualContent content={published.content} />
          {published.history && (
            <FileHistory history={published.history} sourceId={manual.sourceId} reader={reader} />
          )}
        </article>
      )}
      <div className="print-hide">
        <span className="eyebrow">{reader ? "읽기·질문 전용" : "업무 매뉴얼"}</span>
        <h1>{title ?? content.title}</h1>
        <div className="actions">
          <span className="badge">
            {manual.needsReview
              ? "재검토 필요"
              : reader && manual.publishedVersion
                ? `검수 완료 · 버전 ${manual.publishedVersion}`
                : manual.publishedVersion
                  ? sameAsPublished
                    ? `게시됨 · 버전 ${manual.publishedVersion}`
                    : `미게시 변경 · 게시 버전 ${manual.publishedVersion}`
                  : "초안 · 검수 전"}
          </span>
          <span className="help">
            {manual.provenance === "example"
              ? "미리 작성된 합성 예제"
              : manual.provenance === "ai"
                ? "AI 생성 후 담당자 검수 대상"
                : "담당자 작성"}
          </span>
          {published && (
            <button type="button" className="secondary" onClick={() => window.print()}>
              인쇄 / PDF 저장
            </button>
          )}
        </div>
        {published && (
          <p className="help">
            인쇄와 PDF 저장은 게시된 검수 버전 {published.version} 기준입니다. 인쇄 창에서 "PDF로
            저장"을 고르면 파일로 저장됩니다.
          </p>
        )}
        {!reader && manual.publishedVersion && (
          <p className="help">
            게시 이력: <span>검수 완료 · 버전 {manual.publishedVersion}</span>. 아래 내용은 현재
            초안입니다.
          </p>
        )}
        {manual.needsReview && (
          <p className="notice">
            원본이 변경됐습니다. 다시 검수하기 전까지 신규 답변의 근거로 사용하지 않습니다.
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="split">
          <ManualContent content={content} />
          <aside>
            {!reader && (
              <section className="panel">
                <h2>수정과 검수</h2>
                <p className="help">
                  {upToDate
                    ? `게시된 버전 ${manual.publishedVersion}과 같은 내용입니다. 고칠 것이 있으면 초안을 수정한 뒤 다시 게시하세요.`
                    : `초안을 ${manual.draftRevision}번 저장했습니다. 초안을 확인한 뒤 검수 버전을 게시하세요.`}
                </p>
                <Link className="button secondary" href={`/manuals/${id}/edit`}>
                  초안 수정
                </Link>
                {publishedNotice && upToDate && (
                  <p className="notice" role="status">
                    {publishedNotice}
                  </p>
                )}
                {!upToDate && (
                  <>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={(e) => setConfirmed(e.target.checked)}
                      />
                      원본과 업무 내용을 확인했습니다.
                    </label>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={unknowns}
                        onChange={(e) => setUnknowns(e.target.checked)}
                      />
                      미확인 항목이 남아 있음을 확인했습니다.
                    </label>
                    {sourceBlocked && (
                      <p className="notice" role="status">
                        원본 확인이 완료되기 전에는 게시할 수 없습니다.
                      </p>
                    )}
                    {limitedSource && (
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={limitedAcknowledged}
                          onChange={(e) => setLimitedAcknowledged(e.target.checked)}
                        />
                        내용 비교가 제한돼 원본을 직접 확인했습니다.
                      </label>
                    )}
                    {missing.length > 0 && (
                      <p className="notice" role="status">
                        비어 있는 항목: {missing.map((section) => section.name).join(", ")}. 초안
                        수정에서 채운 뒤 게시하세요.
                      </p>
                    )}
                    <button
                      type="button"
                      disabled={
                        busy ||
                        missing.length > 0 ||
                        sourceBlocked ||
                        (limitedSource && !limitedAcknowledged) ||
                        !confirmed ||
                        (content.unknowns.length > 0 && !unknowns)
                      }
                      onClick={publish}
                    >
                      검수 완료·버전 게시
                    </button>
                  </>
                )}
                <h2>후임자에게 공유</h2>
                <fieldset className="sharing">
                  <legend>공유 설정</legend>
                  <label className="check">
                    <input
                      type="radio"
                      name="sharing"
                      checked={sharingMode === "private"}
                      disabled={busy || !sharing}
                      onChange={() => changeSharing("private")}
                    />
                    비공개
                  </label>
                  <label className="check">
                    <input
                      type="radio"
                      name="sharing"
                      checked={sharingMode === "link"}
                      disabled={busy || !sharing || !manual.publishedVersion || manual.needsReview}
                      onChange={() => changeSharing("link")}
                    />
                    링크가 있는 사용자 볼 수 있음
                  </label>
                </fieldset>
                <p className="help" role={sharing ? undefined : "status"}>
                  {!sharing
                    ? "공유 상태를 확인하기 전에는 설정을 바꿀 수 없습니다. 오류가 나면 페이지를 새로고침하세요."
                    : sharing.mode === "link"
                      ? "링크를 받은 사람은 로그인한 뒤 검수된 버전만 읽고 질문할 수 있습니다. 비공개로 바꾸면 링크가 바로 막힙니다."
                      : manual.publishedVersion && !manual.needsReview
                        ? "나만 볼 수 있습니다. 링크 공유를 켜면 검수된 버전만 공유됩니다."
                        : "검수 완료·버전 게시 후 링크로 공유할 수 있습니다."}
                </p>
                {sharing?.mode === "link" && (
                  <>
                    <label htmlFor="share-url">읽기 전용 링크</label>
                    <input
                      id="share-url"
                      readOnly
                      value={new URL(sharing.url, window.location.origin).href}
                    />
                    <div className="actions">
                      <button
                        type="button"
                        className="secondary"
                        onClick={async (event) => {
                          const input = event.currentTarget.parentElement
                            ?.previousElementSibling as HTMLInputElement;
                          const url = input.value;
                          setCopiedUrl("");
                          // 복사 권한이 없는 브라우저에서는 주소를 골라 둔다.
                          try {
                            await navigator.clipboard.writeText(url);
                            if (input.isConnected && input.value === url) setCopiedUrl(url);
                          } catch {
                            if (input.isConnected && input.value === url) {
                              input.focus();
                              input.select();
                            }
                          }
                        }}
                      >
                        링크 복사
                      </button>
                      {copiedUrl === new URL(sharing.url, window.location.origin).href && (
                        <span className="help" role="status">
                          복사했습니다.
                        </span>
                      )}
                    </div>
                  </>
                )}
              </section>
            )}
            <section className="panel evidence-panel">
              <h2>원본 근거</h2>
              {content.references.length ? (
                content.references.map((r) => (
                  <details key={`${r.paragraphId}-${r.field}-${r.quote}`}>
                    <summary>
                      {sectionName(r.field)} · 문단 {r.paragraphId}
                    </summary>
                    <p className="source-text">{r.quote}</p>
                    <Link
                      href={`/sources/${manual.sourceId}${reader ? "?view=shared" : ""}#${r.paragraphId}`}
                    >
                      원본 위치 보기
                    </Link>
                  </details>
                ))
              ) : (
                <p className="muted">
                  등록된 원본 인용이 없습니다. 담당자 추가 내용은 검수 시 확인하세요.
                </p>
              )}
            </section>
          </aside>
        </div>
        {manual.published?.history && (
          <FileHistory
            history={manual.published.history}
            sourceId={manual.sourceId}
            reader={reader}
          />
        )}
        {!reader && manual.published && (
          <details>
            <summary>게시된 검수 버전 {manual.published.version} 보기</summary>
            <ManualContent content={manual.published.content} />
          </details>
        )}
        {!reader && manual.publishedVersion && (
          <ManualVersionComparison id={id} latest={manual.publishedVersion} />
        )}
        <ManualChat manualId={id} reader={reader} title={title ?? content.title} />
      </div>
    </>
  );
}
