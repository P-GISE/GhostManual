// 업무 한 줄의 상태와 지금 할 일. 업무 목록과 "내 문서함"이 같은 규칙을 쓴다.
export function taskState(work: {
  id: string;
  openQuestions: number;
  manualId: string | null;
  publishedVersion: number | null;
  needsReview: boolean;
  unpublishedChanges: boolean;
}) {
  const published = !!work.publishedVersion && !work.needsReview && !work.unpublishedChanges;
  const status = !work.manualId
    ? { label: "매뉴얼 없음", tone: "none" }
    : work.needsReview
      ? { label: "재검토 필요", tone: "review" }
      : work.unpublishedChanges
        ? { label: "미게시 변경", tone: "review" }
        : published
          ? { label: `게시됨 v${work.publishedVersion}`, tone: "done" }
          : { label: "검수 전", tone: "draft" };
  const action =
    work.openQuestions > 0
      ? { label: `답할 질문 ${work.openQuestions}개`, href: `/sources/${work.id}`, primary: true }
      : !work.manualId
        ? { label: "매뉴얼 만들기", href: `/sources/${work.id}`, primary: true }
        : !published
          ? { label: "검수하고 게시", href: `/manuals/${work.manualId}`, primary: false }
          : { label: "매뉴얼 보기", href: `/manuals/${work.manualId}`, primary: false };
  return { published, status, action, todo: !published || work.openQuestions > 0 };
}

// AI가 제목 끝에 붙인 "(초안)"은 게시된 매뉴얼을 보여 줄 때만 뗀다. 저장된 제목은 그대로다.
export function shownManualTitle<T extends string | null>(title: T, published: boolean): T {
  return (published && title ? title.replace(/\s*\(초안\)\s*$/, "") || title : title) as T;
}

export const progressSteps = ["원본", "질문", "초안", "검수", "게시"] as const;
// 지금 진행 중인 단계의 번호. 게시까지 끝났으면 단계 수를 돌려준다.
export function progressStep(work: Parameters<typeof taskState>[0]): number {
  if (work.openQuestions > 0) return 1;
  if (!work.manualId) return 2;
  return taskState(work).published ? progressSteps.length : 3;
}
