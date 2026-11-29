# 큰 자료·팀 계정 동시 조회와 오류 주입 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** PR125의 한계였던 큰 추출 본문·독립 팀 계정 HTTP 조회·오류 후 정리를 전용 CI DB013에서 검증한다.
**Architecture:** 실제 signup/verify/createTeam/invite/accept/switch 서비스로 합성 계정3개를 구성한다. DOCX small/large 본문을 정상 추출한 뒤1/3 독립 gm_owner 세션의 document GET을 batch로 측정한다. 기존 상태 probe의 held3 단계에서 오류를 주입해 실제 rollback/settle/cleanup/연결 종료를 대조한다.
**Tech Stack:** Node26.13.1·PostgreSQL18·Playwright·기존 file mail/fixtures·새 의존성 없음.
**Spec:** 기존 [지연 측정 범위](../specs/2026-11-27-document-latency.md), 사용자11/29의 큰 자료·실제 팀 계정 동시 조회·오류 주입 지시.

## 제약
- 운영·S1·DB014/backfill·대표 지정·실제 자료/계정·AI/외부메일·OCR·자원 증설은 제외한다.
- 전용 GHA/localhost/ghostmanual_latency_test/DB001~013만 허용한다.
- 실제 계정 모델과 소속·세션을 사용하되 모든 이메일/자료는 합성이다. 토큰/ID/메일/원문은 산출물에 남기지 않는다.
- DOCX는 압축5MiB·XML1MiB·문자200000·블록5000 아래에서 본문 자체를 늘린다. 이를5MiB 경계/모든형식/OCR 검증으로 부르지 않는다.
- 준비·회원가입·파서·사전 권한검사와 HTTP 본문 수신/검증 batch를 분리한다.
-30 batch를 표본으로 삼고3개 응답을 독립90표본으로 과장하지 않는다.

## 검토 초점
- 초대된3명의 독립 세션이 같은 팀 자료만 읽고 소속 회수 시 즉시 차단되는가.
- ready 원문 marker/전체 블록/JSON 크기가 의도한 크기이며 메타데이터만 읽는 착오가 없는가.
- 의도한 오류 단계·미완료 flag·3개 대기 조회 settle·workspace/source/job 삭제·연결0을 확인하는가.
- 실패를 정상 성능 표본으로 섞거나 실제 화면/운영/OCR로 확대 해석하지 않는가.

### Task 1: 오류 주입 RED→GREEN
- [x] 기존 script에 fault env를 줬으나 성공 종료해버리는 RED를46236439337에서 관측했다.
- [x] held3 첫 batch에서 잠금 관측 직후 오류 주입·rollback·읽기3개 settle을46236982371에서 확인했다.
- [ ] cleanup·진단 phase·연결 종료 검증을 추가하고 JSON completed=false/정확한 phase/잔여0을 확인한다.
- [ ] 오류 주입 프로세스 성공/정상 probe 실패/권한 회수 실패를 구분해 CI가 실패하게 한다.

### Task 2: 팀·큰 자료 HTTP 측정
- [ ] 작은/큰 DOCX 각1개와 인증/초대된3개 계정을 만들고 실제 document GET을 실행한다.
- [ ] 각크기×동시성1/3마다 warmup1+30 batch를 기록한다.1회/3회는 서로 다른 계정 context를 사용한다.
- [ ] 큰 본문2000블록/문자한도이내·응답 크기·정확한 marker·내용을 대조한다. 작은 기준과 fixture크기를 모두 기록한다.
- [ ] 권한 회수 후 차단/기존관리자 정상·정상 fixture cleanup·보고서 개인정보 미포함을 확인한다.
- [ ] 실제 HTTP API/full-body 경계이며 브라우저 렌더링·진짜 사람부하·생산제한·다른형식·OCR는 별도다.

### Task 3: 최종 검증·기록
- [ ] 새 하네스·workflow·가이드만 커밋하고 원시 행/commit/hash/표본 수/p50/p95를 검증한다.
- [ ] 독립 최종 코드 검토·전체 CI·병합 후 PR125 CI를 확인한다.
- [ ] 새 PR은 별도 병합 지시 전 초안으로 유지한다. 운영·014는 보류한다.

## 실행 기록과 한계
- 오류 주입 RED46236439337 → held3 fault/정상대조 GREEN46236982371. 최초 typecheck의 config optional/fixture배열 타입은01e870에서 명시했다. 최신 head의 HTTP/전체 CI를 최종 근거로 삼는다.
- Ruling: 실제 서비스 계정 모델을 거친 합성3계정과 HTTP API를 사용한다. 실제 운영 계정/자료·브라우저 렌더·OCR를 건드리지 않기 위함이며 그 경로의 성능은 별도 측정으로 남는다.
- Final: minor (deferred): migration preflight가 메인 try/finally 밖에 있어 preflight 실패 시 보고서/명시적 pool.end가 생략될 수 있다. fixture 생성 전이고 CI는 실패하며 worker 종료로 연결은 끝난다. 이 사전 실패의 별도 fault injection은 후속이다.
