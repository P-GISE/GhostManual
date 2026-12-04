# 후속 질문 DB 예약 구현 계획과 검증 계약

기준: c617c77c31eefd876fe50bb04d084f727c691b0b. PR150 설계의 구현 준비이며 운영 적용 기록이 아니다.

## 확정 경계
- AI_FOLLOWUP_RESERVATIONS는 기본 off. true인데 015가 없으면 AI 호출 없이 기존 미판단 응답을 반환한다. DB013의 legacy 경로는 flag off일 때만 유지한다.
- 015는 별도 번호다. 014 SQL, backfill, 대표 지정은 변경하거나 적용하지 않는다.
- 기존 prompt·응답 형식·일일 quota·AI 설정·질문 단위 한 번 성공 정책을 유지한다. 실제 AI 대신 loopback 합성 응답만 사용한다.

## 트랜잭션과 fencing
- 예약 시 workspace와 질문 행을 먼저 잠그고 answer_generation과 prompt(otherAnswers 포함)를 같은 트랜잭션에서 읽는다. 오래된 prompt에 새 generation을 붙이지 않는다.
- 잠금 순서는 관리자 advisory 782403 → quota/move advisory 782402 → workspace → 유효 AI 사용자 FOR SHARE → session FOR SHARE → 질문 → 예약이다. 기존 관리자 AI 차단(782403 및 target user FOR UPDATE), 이동(782402)과 직렬화한다.
- 예약·dispatch·완료는 별도 짧은 트랜잭션이다. 네트워크 await는 DB 트랜잭션 밖에 둔다.
- lease는 60초, provider timeout은 기존 15초다. heartbeat와 자동 재호출은 넣지 않는다.
- reserved만 lease 만료 후 재확보한다. charged_day(UTC), charged_workspace_id, charged_generation이 모두 같으면 기존 charge를 사용한다. 하나라도 달라지면 현재 글로벌·문서함 한도를 다시 확보한다. 환불하지 않는다.
- dispatched 만료/실패/프로세스 종료는 outcome_unknown으로 보존한다. 질문의 답변·날짜·문서함이 바뀌어도 unknown은 자동 재시도하지 않는다.
- 답변 A→B→A는 generation으로 구분한다. 답변/skip 변경과 업무 이동은 trigger로 active fence를 폐기한다. 완료된 후속 판단과 원답·게시 이력은 유지한다.
- session 삭제는 reservation 삭제가 아닌 SET NULL이다. 늦은 완료는 session·권한·AI 허용·workspace·generation·fence·lease를 재검사한다.

## 015 독립 적용 경로
일반 migrate 실행은 014까지 적용하므로 사용하지 않는다. scripts/apply-followup-migration.ts는 명시한 SHA256·DB 이름·현재 사용자·테이블 소유자 및 001~013 상태를 확인한 뒤 하나의 트랜잭션에서 015만 실행한다. 실패하면 rollback하고 연결을 종료한다. 재실행, 014가 있는 DB, 다른 baseline은 거절한다. 적용 후 이름 목록의 기존 13개 보존과 014 부재를 확인한다. runtime grant는 새 테이블 DML만 추가한다. 운영 실행·flag 활성화는 별도 검증/승인 단계다.

## 검증 순서 및 산출물
1. RED: 같은 DB의 독립 Node 프로세스 두 개와 loopback barrier에서 호출 2회 오류를 확인한다. followup-reservation-process-evidence.json.
2. GREEN: 같은 테스트에서 호출 1회·각 quota +1·완료 1회. 프로세스 강제 종료 후 추가 호출 0회·unknown 보존은 followup-reservation-crash-evidence.json.
3. 예약 원자 snapshot, lease reclaim/fence, UTC day·workspace·generation charge, ABA, 실패 rollback, 관리자 차단 dispatch/complete barrier, logout, move, 마지막 quota 경합. followup-reservation-evidence.json.
4. 격리 DB013에서 hash/owner 거절, 의도한 SQL 실패 전체 rollback, 정확 015만 적용, 재적용 거절, 014 파일 불변. followup-migration-evidence.json.
5. DB013 flag true 호출0·flag false legacy 호출1. followup-reservation-compat-evidence.json.
6. canonical CI typecheck, Biome, 단위/통합/013 호환을 검증한다. Temp 구문/format 검사는 DB 실행 증거가 아니다.

현재 이 문서 작성 시 실제 DB/CI 결과는 아직 없다. 운영 DB·실제 AI 호출·014 적용은 수행하지 않았다.

## 015 이후 flag OFF와 배포 경계
015 테이블 또는 적용 기록이 있으면 flag OFF의 모든 신규 판단을 unjudged로 차단한다. 예약 행 없는 새 질문도 legacy로 우회하지 않는다. 원답 저장·기존 판단 조회는 유지한다. 013-only 및 flag OFF에서만 기존 legacy 유료 호출을 허용한다. capability 조회 실패는 차단한다. 기존 author-followup.test.ts는 삭제/완화하지 않고 원래 013 프로젝트에서만 실행한다. 새 015 테스트는 개별 시나리오에서 명시적으로 flag ON을 설정한다.
실제 오래된 바이너리는 새 guard가 없으므로 015 적용 및 flag 변경 전 모든 기존 AI writer를 drain하고 동일 검증 바이너리로 교체해야 한다. 이전 바이너리 rollback은 AI를 비활성화한 상태로만 허용한다. 혼합 ON/OFF 새 바이너리에서는 OFF의 provider 호출이 0이다.
