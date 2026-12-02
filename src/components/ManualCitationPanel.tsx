"use client";
import Link from "next/link";
import type { Dispatch, SetStateAction } from "react";
import type { Source } from "../lib/client";
import type { ManualDraft } from "../lib/schemas";
import { toSections } from "../lib/sections";
export function ManualCitationPanel({
  source,
  draft,
  setDraft,
  invalidReferences,
  disabled,
}: {
  readonly disabled: boolean;
  readonly source: Source;
  readonly draft: ManualDraft;
  readonly setDraft: Dispatch<SetStateAction<ManualDraft | null>>;
  readonly invalidReferences: ManualDraft["references"];
}) {
  // "steps.0" 같은 내부 이름을 검수 화면과 같은 말로 보인다.
  const fieldName = (field: string) => {
    const [id, index] = field.split(".");
    const name = id === "title" ? "제목" : toSections(draft).find((s) => s.id === id)?.name;
    return name ? name + (index === undefined ? "" : ` ${Number(index) + 1}번째`) : field;
  };
  return (
    <div className="panel">
      <h2>원본과 비교</h2>
      <Link href={`/sources/${source.id}`} target="_blank">
        원본 새 창에서 확인
      </Link>
      <p className="help">원본 버전이 바뀌면 기존 인용을 다시 확인해야 합니다.</p>
      <details>
        <summary>현재 원본 · 버전 {source.revision}</summary>
        <p className="source-text">{source.text}</p>
      </details>
      {draft.references.map((ref, index) => (
        <details key={`${ref.paragraphId}-${ref.field}-${ref.quote}`}>
          <summary>
            {fieldName(ref.field)} · 문단 {ref.paragraphId}
          </summary>
          <p className="source-text">{ref.quote}</p>
          {invalidReferences.includes(ref) && (
            <div>
              <label htmlFor={`quote-${index}`}>현재 원본의 인용 문장</label>
              <textarea
                disabled={disabled}
                id={`quote-${index}`}
                value={ref.quote}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    references: draft.references.map((item, position) =>
                      position === index ? { ...item, quote: event.target.value } : item,
                    ),
                  })
                }
              />
              <label htmlFor={`paragraph-${index}`}>원본 문단 번호</label>
              <input
                disabled={disabled}
                id={`paragraph-${index}`}
                value={ref.paragraphId}
                onChange={(event) =>
                  setDraft({
                    ...draft,
                    references: draft.references.map((item, position) =>
                      position === index ? { ...item, paragraphId: event.target.value } : item,
                    ),
                  })
                }
              />
              <button
                type="button"
                disabled={disabled}
                className="secondary"
                onClick={() =>
                  setDraft({
                    ...draft,
                    references: draft.references.filter((_, position) => position !== index),
                  })
                }
              >
                일치하지 않는 인용 삭제
              </button>
            </div>
          )}
        </details>
      ))}
    </div>
  );
}
