"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { z } from "zod";
import { http } from "../lib/client";

// 화면을 본뜬 예시 조각. 이름과 숫자는 모두 지어낸 것이다.
function Shot({ title, children }: { readonly title: string; readonly children: React.ReactNode }) {
  return (
    <figure className="lp-shot">
      <figcaption>
        {title} <span className="badge">예시</span>
      </figcaption>
      <div className="lp-shot-body">{children}</div>
    </figure>
  );
}
function Work({
  type,
  name,
  meta,
  status,
  tone,
}: {
  readonly type: string;
  readonly name: string;
  readonly meta: string;
  readonly status: string;
  readonly tone: "done" | "review" | "draft";
}) {
  return (
    <div className="lp-row">
      <span className={`task-icon ${type === "TXT" ? "text" : "file"}`} aria-hidden="true">
        {type}
      </span>
      <span className="lp-row-main">
        <strong>{name}</strong>
        <span className="help">{meta}</span>
      </span>
      <span className={`task-status ${tone}`}>{status}</span>
    </div>
  );
}

export function Landing() {
  const [signedIn, setSignedIn] = useState(false);
  useEffect(() => {
    let active = true;
    http
      .get("/api/me", { cache: "no-store" })
      .json()
      .then((body) => {
        if (active) setSignedIn(z.object({ name: z.string() }).safeParse(body).success);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  const actions = signedIn ? (
    <Link className="button" href="/library">
      내 문서함으로
    </Link>
  ) : (
    <>
      <Link className="button" href="/signup">
        팀 문서함 만들기
      </Link>
      <Link className="button secondary" href="/login">
        로그인
      </Link>
    </>
  );
  return (
    <div className="lp">
      <section className="lp-hero">
        <div className="lp-hero-text">
          <span className="eyebrow">팀의 업무 인수인계 문서함</span>
          <h1>
            업무를 남기고,
            <br />
            다음 사람에게 이어주세요.
          </h1>
          <p className="lp-lead">
            업무 파일을 올리면 AI가 질문하고, 답변을 모아 인수인계 매뉴얼을 만듭니다.
          </p>
          <div className="actions">{actions}</div>
          <p className="help">구글 계정이나 이메일로 가입합니다.</p>
        </div>
        <Shot title="내 문서함">
          <p className="lp-team">
            <strong>재무팀</strong> <span className="badge">관리자</span>{" "}
            <span className="help">팀원 4명 · 업무 3개</span>
          </p>
          <Work
            type="XLSX"
            name="월간 거래처 정산"
            meta="올린 사람 김지원 · 버전 2개"
            status="답할 질문 2개"
            tone="review"
          />
          <Work
            type="HWP"
            name="법인카드 한도 변경"
            meta="올린 사람 이도윤"
            status="검수 전"
            tone="draft"
          />
          <Work
            type="TXT"
            name="월간 출장비 정산"
            meta="올린 사람 한수아"
            status="게시됨 v1"
            tone="done"
          />
        </Shot>
      </section>

      <section aria-labelledby="lp-features">
        <span className="eyebrow">핵심 기능</span>
        <h2 id="lp-features">업무 파일을 올리고 답변하면 매뉴얼이 완성됩니다.</h2>
        <ul className="lp-features" aria-label="핵심 기능">
          <li>
            <h3>업무 자료 등록</h3>
            <p>엑셀·한글·워드·PPT·PDF를 쓰던 그대로 올립니다.</p>
          </li>
          <li>
            <h3>AI 질문</h3>
            <p>새 버전에서 바뀐 곳을 찾아 이유를 묻습니다.</p>
          </li>
          <li>
            <h3>AI 매뉴얼 초안</h3>
            <p>답변을 모아 초안을 쓰고, 모르는 것은 확인 필요로 남깁니다.</p>
          </li>
          <li>
            <h3>검수·게시·공유</h3>
            <p>담당자가 확인한 버전만 링크로 공유됩니다.</p>
          </li>
        </ul>
      </section>

      <section aria-labelledby="lp-flow">
        <span className="eyebrow">이용 흐름</span>
        <h2 id="lp-flow">네 단계로 만드는 업무 매뉴얼</h2>
        <ol className="lp-steps" aria-label="GhostManual을 쓰는 순서">
          {["파일 올리기", "질문에 답하기", "초안 검수·게시", "링크로 공유"].map((step, i) => (
            <li key={step}>
              <span className="lp-step-no" aria-hidden="true">
                0{i + 1}
              </span>
              <h3>{step}</h3>
            </li>
          ))}
        </ol>
        <div className="lp-examples">
          <Shot title="구매요청_집계.xlsx · v1 → v2">
            <dl className="lp-pairs">
              <dt>달라진 곳</dt>
              <dd>
                &apos;원본&apos; F14 <del>SUM(F2:F13)</del> → <ins>SUBTOTAL(9,F2:F13)</ins>
              </dd>
              <dt>질문</dt>
              <dd>F14 수식을 SUBTOTAL로 바꾼 이유는 무엇인가요?</dd>
              <dt>담당자의 답</dt>
              <dd>필터로 숨긴 행을 합계에서 빼려고</dd>
            </dl>
          </Shot>
          <Shot title="월간 출장비 정산 · 매뉴얼 초안">
            <dl className="lp-pairs">
              <dt>업무 목적</dt>
              <dd>매월 5일까지 전월 출장비를 정산합니다.</dd>
              <dt>업무 순서</dt>
              <dd>
                신청서와 영수증을 대조합니다.
                <br />
                금액이 다르면 반려하고 사유를 남깁니다.
              </dd>
            </dl>
            <p className="lp-unknown">
              <strong>미확인 항목 1개</strong> · 숙박비 상한 금액
            </p>
          </Shot>
        </div>
        <p className="help">
          자세한 사용법은 <Link href="/help">도움말</Link>에 있습니다.
        </p>
      </section>

      <section className="lp-final" aria-labelledby="lp-final">
        <h2 id="lp-final">첫 업무 파일 하나로 시작해 보세요.</h2>
        <div className="actions">
          {signedIn ? (
            <Link className="button" href="/library">
              내 문서함 열기
            </Link>
          ) : (
            <Link className="button" href="/signup">
              가입하고 시작하기
            </Link>
          )}
          <Link className="button secondary" href="/help">
            도움말 보기
          </Link>
        </div>
        <p className="help">
          개인정보나 회사 기밀이 담긴 자료는 올리기 전에 가려 주세요. AI 기능을 쓰면 필요한 원문이
          외부 AI 제공자에게 전송될 수 있습니다.
        </p>
      </section>
    </div>
  );
}
