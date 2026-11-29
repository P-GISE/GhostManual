# 팀별 업무 조회 반복 읽기 개선 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline; one final whole-branch review.

**Goal:** source_revisions 전체 순차 읽기21회를 줄이고 기존 응답/권한/페이지와 같은 조건의 전후 지연을 검증한다.
**Architecture:** 선택 문서함의 일치 업무를 workspace별 created_at/id 순서로 rank해11개만 상세 투영한다. 기존 SQL4개/인증/RR/잠금/5초 한도는 유지한다. 비교는 같은 fixture/runner/DB에서 baseline9528582의 정확한 모듈과 candidate를 AB/BA로 번갈아 호출한다.
**Tech Stack:** Node26.13.1/PostgreSQL18/Vitest, 기존 overview fixture/trace/plan 요약.
**Spec:** docs/superpowers/specs/2026-11-27-document-latency.md, docs/qa/2026-11-30/overview-sql.md

## Constraints
- GitHub MCP 원격 브랜치/Actions만 사용. 로컬 프로젝트·운영/S1/014 SQL/backfill/대표 지정 미실행.
- 기존 자료·공유 링크·응답 필드·전역 중첩counts·팀20/업무10+sentinel·UUID/마이크로초 cursor·NFKC검색·미응답 질문(전체이력)/최초 작성자 보존.
- 필터/cursor는 rank 전에 적용, latest revision/1:1 join과 RR snapshot 유지. 전역 counts/statistics SQL은 변경하지 않는다.
- 임의 planner switch/권한 캐시/새 인덱스·migration·외부 AI/메일 추가 없음.
- 지연은 함수/클라이언트 관측이며 운영/HTTP/OCR/다중 사용자 성능 보증이 아니다.

## Files
- src/lib/overview.ts: works SQL만 rank + bounded final join으로 변경.
- tests/performance/overview-probe.test.ts: 실제 계획의 source_revisions full-scan 방문량 회귀 및 기존14조건 동일 fixture A/B 비교.
- tests/integration/overview.test.ts: 여러 팀·동률 시각·현재/과거 revision·원본 질문/최초 작성자·필터 후 페이지를 검증.
- .github/workflows/overview-page-read.yml: RED→후보 검증, baseline 모듈은 CI에서 pinned git show로만 생성, product source rewrite 없음.
- docs 가이드4개 + QA: #132 병합/CI·전후 조건/수치/한계 기록.

## Steps
- [x] #132 최신 CI6 통과/변경 없음 확인, 사용자 지시로 병합95285827d3c70a392c2a97c397a0caac8e228477. 자동 배포 false 확인.
- [ ] 기존SQL 그대로 대형 첫 화면 EXPLAIN의 revision Seq Scan 방문량 <= 테이블행수×2 회귀가 실패하는지 확인. 이는 고유 자료 수가 아닌 같은 물리 scan leaf의 rows×loops 합이다.
- [ ] rank SQL 최소 수정 및 다중 팀/과거이력 회귀 추가. 업무 순서는 source created_at/id이며 revision timestamp가 아니다.
- [ ] 기존14조건 준비1+30회씩 baseline/candidate 교차 측정. 동일 응답 digest·건수·권한과candidate scan budget 검증. baseline plan은 측정하며 budget 통과를 요구하지 않는다.
- [ ] 실패 보고·정리·연결·001~013 유지·원본 해시·고정baseline/dependency 검증, 원시값 독립 재계산.
- [ ] 최신 전체CI·E2E/접근성·독립 코드 검토. 새 PR은 초안으로 남긴다.

## Acceptance
동일 응답과 실제 스캔 회귀를 먼저 요구한다. 대형 첫 화면의 works/함수 p50/p95를 전후 비교해 실제 개선을 확인하고, 다른 조건의 퇴행은 숨기지 않는다. CI timing을 모든 환경의 보장으로 해석하지 않는다.

## Ruling after first paired run
46291003345에서 기존32508>3096 방문의 RED를 확인했다. 46291573730은 응답 동일/scan2 및 대형 함수18.43→13.94ms를 확인했으나 소형에0.3~0.5ms 고정 비용이 추가됐다. 4개/6개 문서함 프로필 사이의5개까지 기존 bounded LATERAL을 유지하고6개 이상에 rank를 적용한다. 5개는 미측정 경계라 보수적으로 기존 경로를 택한다. 전체 metadata 물질화는 후보 수에 비례한 저장/메모리 비용을 늘릴 수 있어 추가하지 않는다. 새 이력 회귀는5팀+개인(6그룹) 첫 화면과 단일팀 후속 페이지를 함께 검사한다. scan leaf방문은 rowVisits+filteredVisits를 합산하고2배 기준을 유지한다.
