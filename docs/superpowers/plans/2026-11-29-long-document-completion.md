# 긴 처리 완료 표시 지연 단축 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 완료 저장 후 최대2초인 상태 감지 대기를 줄이고 권한·버전·오류 경계를 보존한다.

**Architecture:** waitForDocument의 순차 대기250/500/1000/2000ms에서 상한만1000ms로 줄인다. 초기250/500ms, 응답 후 다음 타이머, 종료 시 상세 권한 재검사·선택 세대 확인·abort/명시적 오류 재시도는 그대로다. 장기 처리 중 이상적 조회 상한은 화면당0.5→1회/초이며 네트워크 시간만큼 실제 빈도는 낮다. SSE·새 API·서버 잠금 완화·쿼리 캐시는 추가하지 않는다.

**Tech Stack:** 기존 Node26·Vitest·Playwright·GitHub Actions·전용 PostgreSQL DB001~013.

## 실행
- [ ] tests/unit/document-progress.test.ts의1000ms 기대와 상한 도달 뒤 취소 회귀를 먼저 추가하고 기존2000ms에서 RED를 확인한다.
- [ ] src/lib/document-progress.ts의 상수 한 곳을1000ms로 변경한다.
- [ ] tests/e2e/document-progress.spec.ts에4회 이상 상태 응답 뒤 다음 pending 응답 직후 완료시키는 긴 작업 회귀를 추가한다. 완료 전 작성/다운로드 차단과 완료 후1500ms 내 링크 확인을 검증한다.
- [ ] 기존 오류/abort/권한·선택 revision 경합 회귀와 전체 CI를 실행한다.
- [ ] 같은 runner의 baseline4ef4f633b54d78f295f857134815838834c7b04d / candidate 독립 DB에서 기존 render-latency 하네스를 byte-identical로 사용한다. 두 앱을 순서대로 빌드/측정하고 warmup1+30/그룹·93행·정리·source hash를 대조한다. 5/5.5/6/6.5초 보류는 실제 OCR 처리시간이 아니다.
- [ ] p50/p95와 processing 응답 수 증가를 함께 보고한다. 작은 자료/큰2000블록은 실제100블록 표시 기준이다. 고정 순서/CI 관측을 운영 SLA나 정확한 paint로 일반화하지 않는다.
- [ ] 가이드4개·실행 근거·PR에 결과를 남기고 독립 검토한다. 후속 PR은 초안으로 두며 병합은 별도 지시 대상이다.

운영·S1·워커·DB014/backfill·대표 지정·실제 계정/자료·AI/외부 메일은 실행하지 않는다. 로컬 프로젝트를 변경하거나 빌드하지 않고 GitHub 커넥터와 Actions만 사용한다.

## 실행 기록

- RED: [46258216208](https://github.com/P-GISE/GhostManual/actions/runs/46258216208). 기존2000ms에서 4번째 조회가 아직3회여서 새1000ms 기대가 실패했고 다른6개 검사는 통과했다.
- 구현: 순차 대기 상한 한 곳만1000ms로 변경했다. 최종 GREEN·전후 측정은 후속 PR 최신 head의 실행 결과를 따른다.
