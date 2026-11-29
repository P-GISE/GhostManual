# 1초 폴링 동시 브라우저 검증 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** PR129 이후1초 폴링의 요청·DB 잠금·자원 비용을 격리 CI에서 관측한다.

**Architecture:** 제품은 변경하지 않는다. 가입·인증·초대·팀 전환을 거친 합성3계정으로 독립 Chromium 프로세스1/3개를 사용한다. idle30초와 각5초 준비+30초 steady 관측을 나눈다. 실제 DOCX job을 processing으로 유지하고 native 추출 결과는 미리 준비한다. 실제 OCR 처리 성능이 아니다.

## 측정 계약
- 같은 팀/같은 자료를 보는 고정1→3 순서다. 각 조건의30초 창은 독립30회 반복이 아니다. p50/p95는 해당 창의 개별 status HTTP 응답 기준이다.
- 브라우저가 보낸 정규화 API 종류·status 요청/응답·바이트·실패·viewer별 최대 진행 수를 기록한다. 토큰·계정/자료ID·URL·원문·trace를 남기지 않는다.
- 앱 listener PID의 /proc CPU·RSS와 CI PostgreSQL 컨테이너 cgroup v2 CPU·memory.current·oom_kill을1초마다 읽는다. CPU100%=1코어, RSS와 cgroup 메모리는 다른 범위다. 브라우저/측정 프로세스 사용량은 포함하지 않는다.
- 앱 DSN의 application_name을 분리하고1초마다 pg_stat_activity의 Lock/active 수를 읽는다. 짧은 잠금은 놓칠 수 있어 관측0을 잠금 부재로 주장하지 않는다. DB 자원에는 관측 쿼리 비용도 포함한다.
- 각1/3 조건 뒤5회 exact workspace FOR UPDATE를 잡아 실제 직접 blocker가 관측된 뒤200ms 보류하고 rollback한다. 자연 창과 제어 잠금 표본은 분리한다.
- 완료 전 원본409/작성 차단·완료 후 모든 허용 viewer의 링크·작성 활성화·status 정지를 확인한다. 3명 조건에서는1명 권한 회수 뒤401/오류·추가 폴링 정지도 확인한다.
- 모든 실패 경로에서 holder rollback→브라우저 종료→fixture 삭제/잔여0→연결 종료를 시도하고 실패 보고서를 보존한다.

## 작업
- [ ] 기존 team-read-fixture에 메모리 전용3개 세션 전달을 추가하고 기존 첫 token 반환은 유지한다.
- [ ] Linux resource parser·CPU delta에 작은 단위/self-check와 실제 계측을 추가한다.
- [ ] 독립 브라우저/요청 관측, steady 자원/잠금 표본, 제어 잠금 positive control을 구현한다.
- [ ] GitHub Actions 전용 DB001~013·AI=false에서 실행하고 원시 표본/코드 해시·정리 상태를 검증한다.
- [ ] 가이드4개와 PR에 PR129 병합 후 CI46260541647 성공·배포46261584744 skipped 및 이번 결과의 해석 한계를 반영한다.
- [ ] 전체 CI와 독립 코드/수치 검토 후 커밋·푸시·초안 PR로 완료한다. 새 PR 병합은 별도 지시 대상이다.

운영·S1·migration014/backfill·대표 지정·실제 계정/자료·AI/외부 메일·운영 빌드는 실행하지 않는다. 로컬 프로젝트 파일도 변경하지 않는다.

## 실행 근거

- 실제 관측46263401144/445cdff 성공. 1/3브라우저 steady29/88회·HTTP200/전송실패0·maxstatus1·리소스90표본·직접 blocker 관측10회·권한 회수401/정지·자료/연결 정리 성공. 독립 검산과 원본9파일 해시 일치.
- 초기 lsof listener 조회 실패를0으로 대체하지 않고 실제 /proc LISTEN socket inode→fd 소유자로 식별하도록 보완했다.
- canonical46263401181의 기존 모바일 대표 이양1/248 실패는 세션 정렬 전에 클릭해 후속 reload가 성공 문구를 지우는 경합이다. 같은head PR CI46263406178은 성공했다. 테스트 준비만 정렬된 document load 이후로 보강하며 실제 UI 경합은 별도 후속으로 남긴다.
- 최종 전체 CI/최신 head 결과는 PR130을 따른다. 제품·운영·014는 변경하지 않는다.
