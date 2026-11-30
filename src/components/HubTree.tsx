"use client";
import Link from "next/link";
import { type MouseEvent, type ReactNode, useState } from "react";
import { progressStep, progressSteps, taskState } from "../lib/task-state";

export type TreeWork = Parameters<typeof taskState>[0] & {
  title: string;
  manualTitle: string | null;
  kind: "text" | "file";
  fileType: string | null;
  revision: number;
  createdByName: string | null;
};
export type TreeGroup = {
  id: string;
  // 개인 업무 묶음은 팀 이름·역할이 없다.
  name: string | null;
  role: string | null;
  admin: boolean;
  memberCount: number | null;
  workCount: number;
  works: TreeWork[];
};
type Enter = (workspaceId: string | null, href: string) => (event: MouseEvent) => void;

// 내 문서함의 트리 보기. 왼쪽에서 팀 › 업무 › 원본·매뉴얼·질문을 고르면 오른쪽에 미리 보인다.
export function HubTree({
  groups,
  busy,
  enter,
  pager,
}: {
  readonly groups: TreeGroup[];
  readonly busy: boolean;
  readonly enter: Enter;
  readonly pager: (id: string) => ReactNode;
}) {
  // 고른 항목의 열쇠: 팀은 팀 id, 업무는 업무 id, 그 아래는 "업무 id/종류".
  const firstGroup =
    groups.find((group) => group.works.some((work) => taskState(work).todo)) ?? groups[0];
  const first = firstGroup?.works.find((work) => taskState(work).todo);
  const [selection, setSelection] = useState({
    groupId: firstGroup?.id ?? "",
    key: first?.id ?? firstGroup?.id ?? "",
  });
  const selectedGroup = groups.find((group) => group.id === selection.groupId);
  const picked =
    selectedGroup &&
    (selection.key === selectedGroup.id ||
      selectedGroup.works.some(
        (work) => selection.key === work.id || selection.key.startsWith(`${work.id}/`),
      ))
      ? selection.key
      : (selectedGroup?.id ?? groups[0]?.id ?? "");
  // 페이지에서 사라진 선택은 원래 묶음으로 되돌리고 다른 묶음의 선택은 유지한다.
  if (picked !== selection.key)
    setSelection({ groupId: selectedGroup?.id ?? groups[0]?.id ?? "", key: picked });
  const setPicked = (key: string) => {
    const group = groups.find(
      (item) =>
        item.id === key ||
        item.works.some((work) => key === work.id || key.startsWith(`${work.id}/`)),
    );
    if (group) setSelection({ groupId: group.id, key });
  };
  const go = (group: TreeGroup, href: string, label: string, primary = false) => (
    <Link
      className={primary ? "button" : "button secondary"}
      href={href}
      aria-disabled={busy}
      onClick={enter(group.name === null ? null : group.id, href)}
    >
      {label}
    </Link>
  );
  const node = (key: string, className: string, children: ReactNode) => (
    <button
      type="button"
      className={`tree-node ${className}`}
      aria-current={picked === key ? "true" : undefined}
      onClick={() => setPicked(key)}
    >
      {children}
    </button>
  );
  // 가지는 summary 자체가 고르는 단추다. 누르면 고르면서 펼치거나 접는다.
  const branch = (key: string, className: string, children: ReactNode) => (
    // biome-ignore lint/a11y/noStaticElementInteractions: summary는 원래 키보드로 누를 수 있는 요소다.
    <summary
      id={
        className === "team"
          ? groups.find((group) => group.id === key)?.name === null
            ? "personal-works"
            : `team-${key}`
          : undefined
      }
      className={`tree-node ${className}`}
      aria-current={picked === key ? "true" : undefined}
      onClick={() => setPicked(key)}
    >
      <span className="tree-twist" aria-hidden="true">
        ▶
      </span>
      {children}
    </summary>
  );
  let preview: ReactNode = <p className="muted">왼쪽에서 팀이나 업무를 고르세요.</p>;
  for (const group of groups) {
    const groupName = group.name ?? "개인 업무";
    if (picked === group.id)
      preview = (
        <>
          <p className="eyebrow">내 문서함</p>
          <h2>{groupName}</h2>
          <dl className="tree-facts">
            {group.role && (
              <>
                <dt>내 역할</dt>
                <dd>{group.role}</dd>
              </>
            )}
            {group.memberCount !== null && (
              <>
                <dt>팀원</dt>
                <dd>{group.memberCount}명</dd>
              </>
            )}
            <dt>업무</dt>
            <dd>{group.workCount}개</dd>
          </dl>
          {group.name !== null && (
            <div className="actions">
              {go(group, "/sources/new", "새 업무 등록", true)}
              {go(group, `/teams/${group.id}`, "팀 관리")}
              {group.admin && go(group, `/teams/${group.id}?tab=members`, "팀원 초대")}
            </div>
          )}
        </>
      );
    for (const work of group.works) {
      if (picked !== work.id && !picked.startsWith(`${work.id}/`)) continue;
      const state = taskState(work);
      const current = progressStep(work);
      const title = work.manualTitle ?? work.title;
      const part = picked.slice(work.id.length + 1);
      preview =
        part === "" ? (
          <>
            <p className="eyebrow">내 문서함 › {groupName}</p>
            <h2>{title}</h2>
            <ol className="progress-steps">
              {progressSteps.map((step, index) => (
                <li
                  key={step}
                  className={index < current ? "done" : index === current ? "current" : undefined}
                >
                  {step}
                  {index === 1 && index === current && ` ${work.openQuestions}개 남음`}
                  {index === 4 && index < current && ` v${work.publishedVersion}`}
                  <span className="visually-hidden">
                    {index < current ? " 끝남" : index === current ? " 진행 중" : " 전"}
                  </span>
                </li>
              ))}
            </ol>
            <dl className="tree-facts">
              <dt>상태</dt>
              <dd>{state.status.label}</dd>
              <dt>형식</dt>
              <dd>
                {work.kind === "file" ? (work.fileType ?? "xlsx").toUpperCase() : "직접 쓴 글"}
              </dd>
              <dt>원본 버전</dt>
              <dd>{work.revision}개</dd>
              {work.createdByName && (
                <>
                  <dt>올린 사람</dt>
                  <dd>{work.createdByName}</dd>
                </>
              )}
            </dl>
            <div className="actions">
              {go(group, state.action.href, state.action.label, true)}
              {go(group, `/sources/${work.id}`, "업무 화면 열기")}
            </div>
          </>
        ) : (
          <>
            <p className="eyebrow">
              내 문서함 › {groupName} › {title}
            </p>
            {part === "source" && (
              <>
                <h2>원본 · 버전 {work.revision}</h2>
                <p className="muted">
                  올린 원본과 버전별로 바뀐 부분, 작성자 질문을 업무 화면에서 봅니다.
                </p>
                <div className="actions">{go(group, `/sources/${work.id}`, "원본 보기", true)}</div>
              </>
            )}
            {part === "manual" && (
              <>
                <h2>매뉴얼 · {state.status.label}</h2>
                <p className="muted">
                  {state.published
                    ? "후임자가 보는 게시본입니다."
                    : "아직 게시 전이거나 게시 뒤에 바뀐 내용이 있습니다."}
                </p>
                <div className="actions">
                  {go(group, `/manuals/${work.manualId}`, "매뉴얼 열기", true)}
                </div>
              </>
            )}
            {part === "questions" && (
              <>
                <h2>답할 질문 {work.openQuestions}개</h2>
                <p className="muted">답한 내용이 매뉴얼 초안의 재료가 됩니다.</p>
                <div className="actions">
                  {go(group, `/sources/${work.id}`, "질문에 답하기", true)}
                </div>
              </>
            )}
          </>
        );
    }
  }
  return (
    <div className="hub-tree">
      <nav className="tree" aria-label="팀과 업무 트리">
        <ul>
          {groups.map((group) => (
            <li key={group.id}>
              <details open>
                {branch(
                  group.id,
                  "team",
                  <>
                    <span className="tree-name">{group.name ?? "개인 업무"}</span>
                    {group.role && <span className="badge">{group.role}</span>}
                  </>,
                )}
                <ul>
                  {!group.works.length && (
                    <li className="help">
                      {group.workCount
                        ? "조건에 맞는 업무가 없습니다."
                        : "아직 올린 업무가 없습니다."}
                    </li>
                  )}
                  {group.works.map((work) => {
                    const state = taskState(work);
                    return (
                      <li key={work.id}>
                        <details>
                          {branch(
                            work.id,
                            "",
                            <>
                              <span className="tree-name">{work.manualTitle ?? work.title}</span>
                              {state.todo && (
                                <span className="task-status review">
                                  {work.openQuestions > 0
                                    ? `질문 ${work.openQuestions}`
                                    : state.status.label}
                                </span>
                              )}
                            </>,
                          )}
                          <ul>
                            <li>
                              {node(`${work.id}/source`, "leaf", `원본 · 버전 ${work.revision}`)}
                            </li>
                            {work.manualId && (
                              <li>
                                {node(
                                  `${work.id}/manual`,
                                  "leaf",
                                  `매뉴얼 · ${state.status.label}`,
                                )}
                              </li>
                            )}
                            {work.openQuestions > 0 && (
                              <li>
                                {node(
                                  `${work.id}/questions`,
                                  "leaf",
                                  `답할 질문 ${work.openQuestions}개`,
                                )}
                              </li>
                            )}
                          </ul>
                        </details>
                      </li>
                    );
                  })}
                  <li>{pager(group.id)}</li>
                </ul>
              </details>
            </li>
          ))}
        </ul>
      </nav>
      <section className="tree-preview" aria-label="고른 항목" aria-live="polite">
        {preview}
      </section>
    </div>
  );
}
