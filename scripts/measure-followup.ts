// 작성자 후속 질문 품질 측정(후속 질문 설계 10절): 합성 답 12개(부족한 답 6, 충분한 답 6).
// 실행: DATABASE_URL=<..._test> AI_DAILY_LIMIT=1000 node --env-file-if-exists=.env scripts/measure-followup.ts
// AI 호출은 12회다. 테스트 DB에만 쓴다. 합성 엑셀(tests/fixtures)의 질문과 지어낸 답만 보낸다.
import { readFileSync } from "node:fs";
import { pool } from "../src/lib/db.ts";
import { addFileRevision, answerQuestion, createFileSource } from "../src/lib/file-sources.ts";
import { judgeFollowup } from "../src/lib/followup.ts";
import { createWorkspace, requireSession } from "../src/lib/session.ts";

if (!/_test$/.test(new URL(process.env["DATABASE_URL"] ?? "postgres://x/x").pathname))
  throw new Error("측정은 이름이 _test로 끝나는 DB에서만 실행합니다.");

const fixture = (name: string) => new Uint8Array(readFileSync(`tests/fixtures/xlsx/${name}`));
// 업무마다 용도 질문(v1)과 첫 변경 질문(v2)에 답한다. thin이면 후속 질문이 나와야 한다.
type Reply = { answer: string; thin: boolean; lacks?: string };
const cases: { title: string; purpose: Reply; change: Reply }[] = [
  {
    title: "월간 거래처 정산",
    purpose: { answer: "정산용", thin: true, lacks: "어떻게·언제" },
    change: { answer: "요청 받아서 만듦", thin: true, lacks: "왜(누구의 요청)" },
  },
  {
    title: "분기 매입 대사",
    purpose: {
      answer:
        "매 분기 첫 주에 거래처별 매입 금액을 회계 시스템 원장과 맞춰 보고, 차이를 재무팀장에게 보고하는 파일입니다.",
      thin: false,
    },
    change: { answer: "확인용", thin: true, lacks: "무엇을 왜" },
  },
  {
    title: "주간 미수금 점검",
    purpose: { answer: "팀에서 쓰는 파일", thin: true, lacks: "무슨 일에 쓰는지" },
    change: {
      answer:
        "재무팀장이 거래처별 합계를 한눈에 보고 싶다고 해서 만들었습니다. 원본 시트를 매주 갱신하면 합계는 자동으로 바뀌어 따로 손댈 일은 없습니다.",
      thin: false,
    },
  },
  {
    title: "월말 지급 요청 목록",
    purpose: {
      answer:
        "매월 25일에 다음 달 지급할 거래처와 금액을 정리해 자금 담당자에게 넘기는 목록입니다. 구매 시스템의 발주 내역을 내려받아 만듭니다.",
      thin: false,
    },
    change: { answer: "이번 달만 그렇게 함", thin: true, lacks: "왜·언제 다시" },
  },
  {
    title: "거래처 단가 관리",
    purpose: { answer: "전임자가 만든 것을 그대로 씀", thin: true, lacks: "무슨 일에 쓰는지" },
    change: {
      answer:
        "영업팀에 매월 보내는 거래처별 정산 금액을 따로 뽑으려고 만들었습니다. 매월 말 원본 시트를 채운 뒤 이 시트를 그대로 영업팀에 보냅니다.",
      thin: false,
    },
  },
  {
    title: "부가세 신고 준비",
    purpose: {
      answer:
        "분기마다 부가세 신고 전에 매출·매입 세금계산서 합계를 홈택스 조회 내역과 맞추는 파일입니다. 신고 기한 일주일 전에 세무 담당자에게 확인받습니다.",
      thin: false,
    },
    change: {
      answer:
        "세무 담당자가 면세 거래를 따로 보자고 해서 시트를 나눴습니다. 면세 거래가 생기는 분기마다 이 시트에 옮겨 적습니다.",
      thin: false,
    },
  },
];

const results: object[] = [];
try {
  for (const item of cases) {
    // 후속 질문 한도가 문서함당 하루 30회라 업무마다 문서함을 따로 쓴다.
    const owner = await requireSession((await createWorkspace()).token);
    // 질문 글을 고정하려고 올릴 때는 AI를 끈다(규칙 질문). 판단할 때만 켠다.
    process.env["AI_ENABLED"] = "false";
    const v1 = await createFileSource(owner, {
      title: item.title,
      fileName: "정산_1029.xlsx",
      bytes: fixture("정산_1029.xlsx"),
    });
    const v2 = await addFileRevision(owner, v1.id, {
      fileName: "정산_1030.xlsx",
      bytes: fixture("정산_1030.xlsx"),
      expectedRevision: 1,
    });
    process.env["AI_ENABLED"] = "true";
    const targets = [
      { revision: 1, question: v1.questions[0], reply: item.purpose },
      { revision: 2, question: v2.questions[0], reply: item.change },
    ];
    for (const { revision, question, reply } of targets) {
      if (!question) throw new Error("질문이 없습니다.");
      await answerQuestion(owner, v1.id, revision, question.id, { answer: reply.answer });
      const started = Date.now();
      const judged = await judgeFollowup(owner, v1.id, revision, question.id);
      results.push({
        title: item.title,
        question: question.question,
        answer: reply.answer,
        thin: reply.thin,
        lacks: reply.lacks ?? null,
        judged: judged.followupChecked,
        asked: judged.followup !== null,
        correct: judged.followupChecked && (judged.followup !== null) === reply.thin,
        followup: judged.followup?.question ?? null,
        ms: Date.now() - started,
      });
    }
  }
} finally {
  for (const result of results) console.log(JSON.stringify(result));
  await pool.end();
}
