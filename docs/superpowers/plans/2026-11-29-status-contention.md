# 상태 조회 DB 잠금 비용 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 기존 성능 계획의 SQL/잠금 분리 중 상태 조회 한 경로를 전용 DB013에서 측정한다.
**Architecture:** 제품 코드를 바꾸지 않고 direct getDocumentStatus의1/3 동시 호출·통제된200ms workspace 잠금 대기를 비교한다. HTTP/UI/독립 사용자/OCR로 일반화하지 않는다.
**Tech Stack:** Node26.13.1·PostgreSQL18·기존 pg/Zod/CSV fixture. 새 의존성 없음.
**Spec:** [측정 범위](../specs/2026-11-29-status-contention.md)

## Global Constraints
- GitHub Actions·localhost·ghostmanual_latency_test·DB001~013·AI=false만 허용한다.
- 운영·014/backfill·대표 지정·자원 증설·권한 잠금 제거는 제외한다.
- 개인 자료/공유·원본/용량·pending 다운로드409를 보존한다.
- 로그·JSON에 ID·토큰·연락처·원문·SQL parameters를 기록하지 않는다.

## Review Focus
- 관측한 잠금이 지정한 holder에 직접 막힌 app client인지 확인한다.
- Pool8과 별도 holder/observer를 사용해 관측용 연결 때문에 정체를 만들지 않는다.
- 모든 실패 경로에서 holder rollback 후 읽기를 settle하고 fixture·연결을 정리한다.
- batch 표본30개를 요청90개의 독립 표본으로 과장하지 않는다.
- 부분 실패·누락 표본·잘못된 target이 완료 보고로 남지 않는다.

### Task 1: 잠금 원인 분리 probe와 검증
**Files**
- Create: tests/performance/measure-status-contention.ts
- Create: .github/workflows/status-contention.yml
- Reuse: latency-metrics.ts·setup-latency.ts·getDocumentStatus·createWorkspace·createFileSource

- [x] assertLatencyTarget으로 잘못된 환경의 실패를 확인하고 해당 거부 이유만 검증한다.
- [x]4그룹 워밍업1+측정30 batch를 실행한다. holder PID는 관측 인과에만 사용하고 산출물에는 남기지 않는다.
- [x] Lock wait 및200ms hold·모든 status 성공·pending 다운로드409·정상 cleanup을 첫 실행46234936574에서 확인했다. 예외 경로는 정적 검토이며 오류 주입은 후속이다.
- [ ] 실행 SHA·하네스 해시·완료 flag·124행·4그룹 각30·재계산 p50/p95를 검증한다.
- [ ] 독립 검토와 기존 전체 CI를 확인하고 PR에 실제 결과·한계를 반영한다.

### Task 2: 기록 최신화
- [x] docs99와 프로젝트 가이드에 PR120~124 완료·SQL/잠금 측정 착수·실제 OCR/대형/독립 사용자 미측정을 구분한다.
- [x] 과거의 미완료 문구로 완료 작업을 다시 생성하지 않도록 현재 우선순위를 맨 위에 둔다.

## 첫 실행과 최종 gate
첫 실행46234936574는4그룹30 batch/총124행·완료 flag·target 거부를 통과했다. 원인 표시를 명확히 하려고 uncontended 명칭을 no_external_holder로 정정한다.3개 읽기 자체의 짧은 직렬화 가능성을 부정하지 않는다.
독립 코드 검토에서 제품/권한 차단 결함은 없었다. formatter 정규화·runner source 수정 단계 제거 뒤 최신 commit의 전체 CI와 probe를 다시 확인한다. Final: minor (deferred): error.name만 남겨 실패 단계 구별이 제한됨. 오류 주입 cleanup 시험은 후속이며 실행했다고 주장하지 않는다.
