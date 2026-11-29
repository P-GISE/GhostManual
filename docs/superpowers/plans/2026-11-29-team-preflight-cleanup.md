# DB 사전 검사 실패 정리 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** team-read의 DB 사전 검사 실패에서도 phase가 있는 실패 보고서와 명시적 연결 종료를 보장한다.
**Architecture:** 기존 전용 DB013/localhost/GHA guard를 유지하고 사전 SQL/단언을 기존 try/finally 안으로 옮긴다. 별도 controller가 임시 마이그레이션 기록 누락과 metadata table rename으로 실제 오류2종을 주입·복구하며 child JSON/실패/연결/fixture0을 대조한다.
**Tech Stack:** 기존 Node26·pg·Playwright. 새 의존성 없음.
**Spec:** 사용자11/29 DB 사전 검사 실패 정리·보고서·오류 주입 지시.

## 제약
- 운영·S1·실제 계정/업무자료·AI/외부메일·014 SQL/backfill·대표 지정은 제외한다.
- assertLatencyTarget은 연결/쓰기 전에 실행한다. 전용 DB001~013의 metadata만 일시 변경하며 실제14 SQL을 적용하지 않는다.
- 오류 주입 후 기록/테이블명을 finally로 복구하고13개/최종013을 대조한다.
- 보고서와 로그에는 phase·개수·boolean만 기록하고 URL/토큰/메일/ID/원문/SQL parameter는 남기지 않는다.

## 검토 초점
- 기존 스키마를 '수정'해 통과시키거나 unknown target에서 접속하지 않는가.
- SQL 실패/스키마 불일치 모두 fixture 생성 전 실패하고 pool.end 및 report를 실행하는가.
- 실패 보고서 rows0/완료false가 stale success artifact로 대체되지 않는가.
- 정상/잠금후 오류/팀원 권한 회수/큰 본문 검증을 유지하는가.
- controller가 다른 예상하지 않은 실패를 통과로 보지 않고 child의 정확한phase와1개 실패를 확인하는가.

### Task 1: 실제 사전 검사 실패 RED
- [x] 기존 team-read에서 스키마 기록 누락 후 보고서가 생성되지 않는 RED46247556860를 확인했다.
- [ ] controller의 metadata 변경·finally 복구와 최대60초 child timeout을 확인한다.

### Task 2: 최소 수정과 GREEN
- [ ] 기존 assertLatencyTarget 밖/DB 사전 검사 안 try/finally 경계를 분리한다.
- [ ] preflight_query/preflight_schema/setup/http/cleanup 단계, fixture 시작/사전검사 통과/연결 종료를 보고한다.
- [ ] 주입2종 각각 완료false/rows0/null percentile/fixture미시작/연결0/fixture0을 확인한다.
- [ ] 원래 DB013 상태 복구 후 정상124 batch·권한회수·cleanup과 기존 Lock 오류를 다시 확인한다.

### Task 3: 마무리
- [ ] 독립 코드 검토·최신 전체CI·PR126 병합 후 CI를 확인하고 가이드를 갱신한다.
- [ ] 새PR은 별도 병합 지시 전 초안으로 유지한다. 운영·014는 계속 보류한다.
