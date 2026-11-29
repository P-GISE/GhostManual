# Overview SQL 측정 Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans inline. One final whole-branch review.

**Goal:** 제품 SQL 변경 없이 여러 팀 전체 업무 집계의 실제 SQL·행 반환량·함수 지연과 실행 계획을 계측한다.
**Architecture:** 기존 getOverview 호출을 transaction spy/Proxy로 관측한다. SQL/매개변수는 메모리에서만 보관하고 SELECT4개의 EXPLAIN ANALYZE BUFFERS JSON을 별도 실행해 조건·원문·계정 ID 없는 요약만 저장한다.
**Tech Stack:** Node26, PostgreSQL18, Vitest, 기존 percentile/CI DB013 setup.
**Spec:** docs/superpowers/specs/2026-11-27-document-latency.md

## Constraints
- GitHub Actions 전용 localhost ghostmanual_latency_test, AI=false,001~013만. 운영/S1/014/backfill/대표 지정 없음.
- 기존 권한·RR 스냅샷·FOR UPDATE·5초 timeout·20팀/10업무 제한 변경 없음.
- 본문·SQL·파라미터·UUID·토큰·이메일은 보고서에 기록하지 않는다. 합성 fixture는 생성 단계와 실패 시에도 정확히 정리한다.
- 함수 시간은 pool/auth/질의/JS 변환+관측 비용이며 HTTP·브라우저·OCR·운영 수용량이 아니다.
- callback SQL10개(SET2/권한3/flag1/데이터4)와 callback 밖 BEGIN/COMMIT을 구분한다. rowCount와 scan/loop는 구분하며 부모/자식 행·buffer를 합산하지 않는다.

## Steps
- [x] #131 병합 후 CI·자동배포 skipped 확인, 가이드4개 최신화.
- [x] 기존 fixture/계측 seam 검토, 소형3팀×12업무와 대형25팀×60업무 + 개인/비소속/만료 경계를 직접 합성 SQL로 준비. 생성 API quota 시험이 아님을 명시.
- [x] clean published·open question·needs_review·draft changed·unpublished·no manual의6상태를 균등 생성. global counts는 filter와 독립이고 todo/published는 겹침을 검증.
- [x] 첫 화면/search/todo/published/다음팀/다음업무 사례별 준비1+30회. 실제 SQL 개수/rowCount/쿼리별시간·함수 p50/p95·JSON bytes 기록.
- [x] 동일 데이터/조건의 실제 캡처 SELECT4개를 별도 EXPLAIN. 노드별 rows×loops 및 root buffer·planning/execution time만 허용 필드로 저장.
- [x] 보고서 cardinality·분위수·소스 해시·001~013 유지·fixture/연결 정리 후검사 및 실패 경로 검사.
- [ ] 집중 CI+전체 CI와 독립 코드 검토. 수치를 PR/가이드에 남기고 새 PR은 초안 유지.

## Ruling 및 실행 기록
팀은 expires_at=infinity DB 제약이 있으므로 만료 팀 fixture를 제외했다. 제약을 바꾸지 않는다. 첫 성공46279947365:434표본/14조건/56계획·실패 보고/정리 통과. root 분위수/원시 artifact/source5개 동일 대조. 최종 workflow는 check-only로 고정하며 최신 CI·검토는 PR132를 따른다.
