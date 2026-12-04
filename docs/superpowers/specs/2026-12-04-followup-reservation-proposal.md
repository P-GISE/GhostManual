# 작성자 후속 질문의 다중 앱 DB 예약 제안

작성: 2026-12-04. 검토 기준: `3580a144e3e06db9652cde4a6c5f9ad7bee41e2f`. 상태: **설계 초안·팀 합의 전**. 이번 변경은 문서뿐이며 제품 코드, DB, 운영 설정과 실제 AI 호출을 변경하지 않는다. migration 번호·임대 시간·보관 기간·새 한도를 확정하지 않는다. migration014·backfill·대표 지정 보류를 유지한다.

## 1. 목적과 현재 범위

단일 앱의 기존 기능을 결함으로 단정하는 문서가 아니다. 앱을 여러 프로세스로 늘리거나 재시작할 때 같은 작성자 답변에 대한 AI 요청이 중복될 수 있는 경계를 확장 전에 정리한다. 결과 한 번 저장과 외부 AI 호출 한 번은 서로 다른 보장이다. DB 예약으로 늦은 결과 저장은 막을 수 있지만, 외부 제공자가 요청을 받았는지 모르는 장애에서 과금까지 정확히 한 번이라고 보장할 수 없다.

현재 확정 계약은 다음과 같이 유지한다.

- 원답변 저장은 AI 없이 끝난다. 후속 판단에 실패해도 원답변을 지우거나 게시를 막지 않는다. 추가 확인은 선택 사항이다.
- 질문당 성공한 판단은 한 번이다. 충분한 답의 `needed=false`도 성공한 판단이며 다시 호출하지 않는다. 이미 판단한 원답변을 편집해도 기존 판단을 재생성하지 않는다.
- 판단 전후에 현재 세션·팀 멤버십·자료/버전의 문서함 소속을 확인한다. reader는 작성자 후속 질문을 만들거나 답하지 못한다.
- 원본 파일·파일명·셀 값·문서 본문을 새로 AI에 넣지 않는다. 현행 전송 필드는 업무 제목, 파일 형식, 대상 질문/답, 관련 변경의 종류·시트·범위, 다른 질문의 저장된 답과 후속 답이다. 사용자 답변에 들어 있는 내용까지 비식별화한다고 주장하지 않는다.
- 기존 자료·버전·공유 링크·게시 history v1을 유지한다. 후속 질문은 history의 선택 필드이며 새 예약 상태를 게시본에 섞지 않는다.
- 업무 이동에서 삭제하는 `question_runs`는 AI 질의 기록이고, `revision_questions`의 작성자 답과 후속 질문은 보존하여 이동한다. 두 기록을 혼동하지 않는다.

## 2. 원격 코드로 확인한 현황

| 확인 대상 | 실제 동작과 설계상 의미 |
|---|---|
| [followup.ts]( https://github.com/P-GISE/GhostManual/blob/3580a144e3e06db9652cde4a6c5f9ad7bee41e2f/src/lib/followup.ts#L64 ) | read→한도 예약→AI→별도 저장 transaction→read 순서다. 질문 ID별 `Map`은 같은 프로세스의 실행만 공유한다. 최종 UPDATE는 미판단·원답 문자열 동일·미건너뜀·workspace를 검사한다. catch가 판단 실패를 숨기므로 DB 실패와 AI 실패를 현재 응답만으로 구별할 수 없다. |
| [operations.ts]( https://github.com/P-GISE/GhostManual/blob/3580a144e3e06db9652cde4a6c5f9ad7bee41e2f/src/lib/operations.ts#L123 ) | `reserveFollowupAi`는 공통 advisory transaction lock으로 서비스·문서함 카운터를 함께 검사하고 증가시킨다. 이 DB 한도는 프로세스 메모리 한도가 아니다. 후속 판단 작업 자체의 지속 예약/lease는 없다. 코드상 기본 서비스 한도와 문서함 후속 한도는 각각 일100/30이며 기존 환경 override와 UTC 날짜 의미를 유지한다. 이 값이 현재 운영 환경의 실제 값이라는 뜻은 아니다. |
| [기존 operation_requests]( https://github.com/P-GISE/GhostManual/blob/3580a144e3e06db9652cde4a6c5f9ad7bee41e2f/src/lib/operations.ts#L20 ) | generate/question용으로 세션+요청 키, payload hash, processing/complete/failed와 lease가 있다. 질문 단위 dedup·fencing·외부 응답 불확실 상태와는 다른 계약이다. kind를 몰래 추가하거나 finishOperation을 그대로 재사용하지 않는다. |
| [ai.ts]( https://github.com/P-GISE/GhostManual/blob/3580a144e3e06db9652cde4a6c5f9ad7bee41e2f/src/lib/ai.ts#L32 ) | SDK retry는0이다. 선택적인 AI_USAGE_LOG는 응답을 받은 뒤 모델·토큰·시간을 기록하며 로그 쓰기 실패는 무시한다. 비용 확정 원장이나 예약 상태의 대체물이 아니다. provider fallback 설정도 그대로 둔다. |
| [세션]( https://github.com/P-GISE/GhostManual/blob/3580a144e3e06db9652cde4a6c5f9ad7bee41e2f/src/lib/session.ts#L89 ) / [자료]( https://github.com/P-GISE/GhostManual/blob/3580a144e3e06db9652cde4a6c5f9ad7bee41e2f/src/lib/sources.ts#L80 ) | assertSession이 workspace를 잠근 뒤 세션·membership을 재검사한다. sourceInTransaction은 자료의 현재 workspace와 revision을 확인한다. 기존 잠금 순서를 보존해야 한다. |
| [답 수정]( https://github.com/P-GISE/GhostManual/blob/3580a144e3e06db9652cde4a6c5f9ad7bee41e2f/src/lib/file-sources.ts#L598 ) | answer/skipped와 answered_at을 갱신한다. 현행 최종 검사는 문자열 비교라 A→B→A를 구별하는 세대 번호는 없다. 새 설계의 세대 검사는 추가 제안이며 현재 장애를 실측했다는 뜻은 아니다. |
| [010]( https://github.com/P-GISE/GhostManual/blob/3580a144e3e06db9652cde4a6c5f9ad7bee41e2f/db/migrations/010_team_source_move.sql#L73 ) / [011]( https://github.com/P-GISE/GhostManual/blob/3580a144e3e06db9652cde4a6c5f9ad7bee41e2f/db/migrations/011_authenticated_source_move.sql#L17 ) | 공통 AI lock→workspace ID 순서 잠금, 진행 작업 검사, 자료·질문·게시본·공유 소속 이동을 수행한다. 새 예약을 기존 operation_requests에 무심코 넣으면 이동 차단 범위도 바뀐다. |
| [012]( https://github.com/P-GISE/GhostManual/blob/3580a144e3e06db9652cde4a6c5f9ad7bee41e2f/db/migrations/012_author_followup.sql#L1 ) / [history]( https://github.com/P-GISE/GhostManual/blob/3580a144e3e06db9652cde4a6c5f9ad7bee41e2f/src/lib/file-sources.ts#L660 ) | 후속 판단 불변·답변 선행 조건과 선택 history 필드를 유지한다. 예약 완료라고 이 트리거를 우회하지 않는다. |

`src/lib/question-runs.ts`는 이 기준 tree에 없다. `question_runs` 테이블과 `operations.ts`를 실제 기준으로 삼았다. [기존 권한 경합 QA](../../qa/2026-11-30/followup-workspace-boundary.md)의 재현·통과 주장이나 [품질 측정](../../qa/2026-11-30/followup-quality.md)의 수치를 이번 실행 결과로 재인용하지 않는다. 코드와 기존 테스트를 읽었으며 이번에는 DB 테스트나 실제 AI 품질 측정을 실행하지 않았다.

## 3. 대안 비교와 권장안

| 대안 | 장점 | 한계 / 판정 |
|---|---|---|
| 현행 Map 유지·단일 앱 운용 조건 명시 | 변경과 DB 부하가 없다. 현재 단일 앱 범위를 유지할 때 가장 작다. | 프로세스 간 중복이나 종료 이후 외부 결과 불확실성을 해결하지 않는다. 다중 앱 전환 전까지의 기준선이다. |
| 질문별 DB advisory session lock을 외부 호출 동안 유지 | 앱 간 동시 진입을 작게 막을 수 있다. | 네트워크 대기 동안 연결을 점유한다. 연결이 끊겨 lock이 풀려도 provider 요청은 계속될 수 있어 중복 비용·늦은 저장 문제는 남는다. 긴 transaction/lock을 권장하지 않는다. |
| 전용 지속 예약 + 짧은 transaction + fencing | 작업·외부 호출 단계와 실패 원인을 남기고 앱 간 중복·늦은 저장을 제어한다. | schema·권한·이동 함수·테스트 변경이 필요하다. provider 결과 불확실성에 대한 정책 합의가 필요하다. **확장 대비 권장 제안**이다. |

전용 예약을 권장하되 기존 서비스/문서함 사용량 카운터와 공통 잠금은 재사용한다. 범용 큐나 다른 AI 기능 전체 개편은 범위에서 제외한다. 이 문서의 권장안은 팀이 승인한 최종 설계가 아니다.

## 4. 권장 예약 계약 초안

### 식별·권한·데이터

예약은 요청 ID와 논리 작업 ID를 구분한다. 요청 ID는 재전송 식별용이고 서버가 검증한 `questionId + answerGeneration`은 중복 방지용이다. 서로 다른 사용자·세션·요청 키라도 같은 질문/답 세대의 활성 작업은 하나다. 성공한 판단이 이미 있으면 새 세대에도 호출하지 않는 현재 계약을 우선한다.

현재 API에는 클라이언트 idempotency key가 없다. 기존 요청을 계속 받으며 서버의 논리 키로 중복을 막는 방식을 우선 제안한다. 선택적 클라이언트 키를 추가한다면 인증 주체·대상·payload 지문에 결합하고, 같은 키의 다른 payload는 충돌로 처리한다. 키만 알아도 다른 사람의 결과를 받을 수 있게 해서는 안 된다. 완료 결과를 재전달할 때도 현재 권한을 확인한다.

예약에 필요한 최소 항목은 내부 불투명 ID, 대상 question/source/revision, 시작 workspace·actor/session 참조, 답 세대, 상태, fencing 세대, lease 만료, 호출 시작 여부, 결과/실패 분류, quota 예약 식별과 시각이다. 답 세대는 단조 증가 정수 등 ABA를 구별하는 DB 값으로 제안한다. 답 본문을 예약/로그에 중복 저장하거나 평문 답 해시를 로그에 남기지 않는다. 모델·프롬프트 버전은 감사용 메타데이터이며 변경만으로 이미 완료한 판단을 재실행하지 않는다.

현재 AI payload에는 otherAnswers도 있다. 이를 입력 시점 스냅샷으로 취급하는 현행 의미를 유지할지, 다른 답의 수정도 전체 판단을 무효화할지는 별도 합의다. 원답 세대 검증과 혼동해서 암묵적으로 전송량·재호출 수를 늘리지 않는다.

### 단계·lease·fencing

제안 상태는 `reserved → dispatched → complete`와 `cancelled`, `failed_before_dispatch`, `outcome_unknown`이다. 실제 SQL enum/이름은 구현 계획에서 확정한다.

1. **확보:** 공통 AI advisory lock→기존 순서의 workspace 잠금→세션/자료/질문 확인→예약 행 순서로 잠근다. 같은 논리 작업의 기존 예약/완료를 먼저 확인한다. 새 작업만 같은 transaction에서 서비스·문서함 한도를 검사·예약하고 예약 행을 만든다. 어느 단계든 실패하면 카운터와 행 모두 rollback한다.
2. **발송 전:** 짧은 transaction에서 fencing 세대·lease·현재 권한·자료 소속·답 세대·AI 차단 상태를 재확인하고 dispatched로 바꾼다. commit 뒤 네트워크 호출한다. 외부 응답을 기다리는 동안 DB transaction/연결 lock을 점유하지 않는다. 확인 직후 권한 회수가 발생하면 이미 시작한 외부 전송을 회수할 수 없으므로 최종 저장을 반드시 차단한다.
3. **만료:** DB 시간을 사용한다. reserved 상태에서 발송을 시작하지 않은 것이 확인되는 작업만 재확보를 허용하고 fencing 세대를 증가시킨다. dispatched의 lease 만료는 자동 재호출 근거가 아니다. 프로세스 종료 또는 통신 timeout은 outcome_unknown으로 남긴다. 옛 세대의 renew/finalize는 UPDATE 0행이어야 한다.
4. **완료:** 같은 잠금 순서로 현재 세션·자료/버전 소속·권한·원답 세대·미판단·미건너뜀·lease·fencing·상태를 검사한다. 후속 질문/충분함 판단 저장과 예약 complete 전환을 **하나의 transaction**에서 commit한다. 권한/답 변경은 cancelled, 세대 불일치는 저장0으로 끝낸다. 012 제약을 유지한다.
5. **재응답:** commit 뒤 HTTP 응답이 유실되어도 재요청은 권한 확인 후 저장된 질문 상태를 반환하고 외부 호출을 추가하지 않는다. 결과 저장 전 앱이 죽으면 미완료 상태이며 DB 복구가 외부 AI를 자동 재호출하지 않는다.

발송 직전 dispatched commit과 외부 요청 사이도 원자적이지 않다. 그 사이 앱이 죽으면 실제 호출0이어도 outcome_unknown으로 보수적으로 다룬다. 제공자의 공식 idempotency/조회 기능을 별도 검증하지 않은 상태에서 자동 재시도로 정확히 한 번 과금을 보장한다고 설명하지 않는다.

### 한도·비용·오류 관측

현재 `usage_counters`는 성공 수가 아니라 시도 수다. 작업 예약과 카운터 증가는 원자적으로 묶고, 중복 재조회/lease 갱신/finalize는 다시 증가시키지 않는다. 기존 AI_WORKSPACE_LIMITS=off 의미와 서비스 전체 한도는 그대로 유지한다. 후속 판단에 기존 generate/question의 동시2개 제한을 새로 적용하는 것은 별도 정책이며 이번 설계에서 결정하지 않는다.

기존 시도 차감 의미를 보존하여 확보 후 실패/취소도 자동 환급하지 않는 방향을 우선 제안한다. 수락 여부 불명인 provider 요청은 실제 비용0으로 표시하지 않는다. 사용자가 명시 재시도를 선택할 수 있게 할지, unknown을 수동 확인 후 풀지와 일일 한도 재차감 규칙은 합의해야 한다. 숫자·예산·자동 재시도 횟수는 여기서 늘리지 않는다.

실패 관측은 operation kind, 불투명 correlation ID, 단계/상태, 안전한 오류 코드, 시간·경과 시간, 저장0 이유, provider 응답 유무·토큰 메타데이터 존재 여부만 허용한다. 토큰/쿠키·메일·질문/답/프롬프트·원본/이전 셀·원시 DB/provider 오류문은 기록하지 않는다. 로그 실패는 원답 저장을 실패시키지 않는다. 구조화 DB 상태를 1차 근거로 삼고 관측 sink 실패를 별도로 계수한다. 관측 실패까지 전부 삼켜 성공으로 집계하지 않는다.

### 업무 이동·권한 회수와 보관

기존 move 함수는 작성자 답/후속 질문과 게시본·공유 링크를 보존한다. 새 예약 때문에 기존 이동 가능 조건을 넓게 막는 정책은 도입하지 않는 방향을 제안한다. 이동 transaction에서 대상 자료의 미완료 예약을 취소하고 fencing을 무효화한 뒤 기존 소속 변경을 수행한다. 전송 중 요청의 비용 상태는 unknown/응답 관측으로 남되 이전 workspace 권한으로 결과 저장은 금지한다. 이동 후 새 멤버가 이전 예약 결과를 그대로 받지 않는다. 다시 판단하려면 새 권한 검증과 합의된 재시도 규칙을 거친다.

예약의 workspace를 복합 FK로 묶어 이동을 막거나 예약을 새 팀으로 자동 승격하지 않는다. 최종 FK/삭제 계약은 migration 설계에서 확인한다. 세션 삭제로 예약 행까지 사라져 미완료 호출의 중복 방지 기록이 소실되지 않도록 세션 참조 수명도 검토한다. 반대로 자료/계정 삭제 후 개인정보를 무기한 보존하지 않는다. 원문 없는 상태/사용량 기록과 자료 연결 정보의 삭제·익명화·기간은 보존 정책에서 합의한다. 기존 DELETE/cleanup 동작에 걸리는 새 FK와 권한을 격리 DB에서 확인하기 전 적용하지 않는다.

## 5. 격리 mock 검증 명세 — 미실행

실제 AI 키와 운영 DB를 사용하지 않는다. 기존 NODE_ENV=test의 loopback mock transport를 이용한다. 독립 Node 프로세스2개가 같은 전용 DB와 제어 가능한 mock provider를 사용해야 한다. 한 프로세스의 Promise.all만으로 다중 앱 합격을 주장하지 않는다. 호출 도착/발송 단계/commit gate로 순서를 정하고 sleep만으로 경합을 재현하지 않는다.

| 시나리오 | 이진 판정 기준 |
|---|---|
| 서로 다른 앱·세션에서 같은 질문/답 동시 요청 | 활성 논리 예약1, mock 호출1, 각 quota 증가1, 판단 저장1 |
| 같은 요청 키 재전송·다른 키 같은 논리 작업 | 추가 호출0·추가 카운터0. 다른 payload의 키 재사용은 충돌; 다른 팀 요청은 권한 실패 |
| 답 A→B와 A→B→A, skip 중 응답 도착 | 옛 세대 결과 저장0·원답 보존; 성공한 판단 뒤 답 편집은 기존 판단 불변 |
| reserved lease 만료 후 재확보, 옛 worker 완료 | 새 fencing만 유효, 옛 renew/finalize0; quota 중복 차감0 |
| dispatched timeout/앱 kill/provider 수락 후 연결 단절 | unknown 유지·자동 재호출0·성공 판단0·비용을0으로 확정하지 않음 |
| complete commit 직전 kill/DB 오류, commit 직후 HTTP 유실 | 전자는 질문/예약 모두 미완료 rollback; 후자는 질문/예약 모두 완료·재요청 호출0 |
| 팀 탈퇴/제명/로그아웃/AI 차단·세션 전환 | 완료 시 현행 권한 조건에 따라 결과 저장0. 이미 dispatch한 호출의 취소 보장은 주장하지 않음 |
| 이동 중/직후 늦은 응답 | 기존 자료·질문/답·게시 history/공유 보존, 관련 AI 질문 삭제 범위 유지, 옛 reservation 결과 저장0 |
| 여러 질문이 한도 마지막 슬롯 경쟁 | 글로벌·문서함 각각 초과0, 한쪽 실패 시 다른 카운터/예약도 부분 commit0 |
| 중복 완료·expired lease·012 트리거 위반 | 완료 판단1, 제약 유지, 실패가 성공으로 기록되지 않음 |
| DB 재시작/lock timeout/deadlock·관측 sink 실패 | 연결 반환, 제한된 재시도만, 요청 내용 없는 오류 artifact, 원답 소실0 |
| 기존 게시본/reader/history·삭제/cleanup | history v1 선택 필드 호환·공유 원문 차단·잔여 FK 오류0·타 자료 삭제0 |
| payload·로그 sentinel 검사 | 원본 파일명/셀 값/문서 본문 sentinel0; 질문/답 허용 필드만 provider 전송; 로그에는 그 답도0 |

향후 승인된 구현 후 기존 명령 `npm test`, `npm run test:integration`, `npx playwright test tests/e2e/author-followup.spec.ts`, lint/typecheck/build를 실행한다. 다중 프로세스 전용 회귀 파일·실행 명령은 구현 PR에서 추가하고 정확 명령과 종료 코드·mock 호출 수·DB 행/카운터·로그 금지 필드 검사·정리 결과를 artifact로 남긴다. 이 표는 현재 합격 결과가 아니다.

DB001~013과 새 예약 schema를 적용한 전용 DB를 구분한다. 새 schema 없는013에서는 기존 앱/경로가 동작해야 하며, 새 기능은 명시 capability gate로 미활성 상태를 유지하는 안을 검토한다. migration014는 이 작업의 필요조건이 아니다. 새 migration 번호와 런타임 역할 최소권한은 후속 PR에서 배정·검증한다. 구 앱과 새 앱이 동시에 동일 질문을 처리하면 구 앱은 새 예약을 존중하지 않으므로 다중 앱 보장 전환 시 writer 호환·drain 절차도 필요하다.

## 6. 합의가 필요한 항목과 다음 단계

- 권장 전용 예약안을 채택할지, 다중 앱 확장 전까지 단일 앱 조건을 유지할지.
- unknown 상태의 사용자 안내·명시 재시도 허용 및 추가 비용/한도 차감 원칙.
- 원답 세대 도입, 다른 답 스냅샷 변화까지 무효화할지, 이동 중 예약 취소와 후속 재요청 의미.
- lease·처리 제한·기록 보관 기간과 정리 주체. 현재 수치나 정책을 임의 변경하지 않는다.
- 기존 응답200+미판단 계약 유지와 새 상태 노출 여부, 새 schema 전환·구 writer drain 방법.

박기성은 합의 후 DB 예약/제약·원자적 한도·lease/fencing·권한/이동·mock 경합 테스트를 맡는다. 박효민과는 pending/unknown/재시도 안내와 요청 키 호환을 맞춘다. 순서는 설계 합의→정확 migration/런타임 권한 계획→격리 재현 및 구현→전체 CI/독립 검토→별도 승인된 배포다. 이번 문서만으로 구현·운영 변경·실제 AI 호출·정책 결정을 완료한 것으로 처리하지 않는다.
