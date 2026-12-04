# 큰 HWPX·PPTX와 추가 OCR 원본 대조 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 기존 엔진과 자원/게시 한도를 유지하면서 큰 HWPX·PPTX의 전량·순서·셀 추출 및 한글 OCR의 정확 회귀/한계를 CI 격리 환경에서 검증한다.

**Architecture:** 기존 native fixture/probe와 측정 artifact를 확장한다. OCR은 기존 pinned extractor Dockerfile과 포함된 ECJ/JRE를 사용해 별도 bounded CI job에서 합성 PDF를 생성·대조한다. 제품 파서나 운영 설정은 변경하지 않는다.

**Tech Stack:** TypeScript/Node, ZIP 합성 fixture, 기존 Docker image, Python unittest, PDFBox/Tesseract/한글 font.

**Spec:** [기존 다중 형식 엔진 설계](../specs/2026-11-04-multi-format-engines-design.md). 이번 검증 범위는 native 큰 합성 자료와 추가 OCR 배치이며 지원 범위·시각 비교 보장을 새로 확장하지 않는다.

## Global Constraints

- 기준 source3580a144e3e06db9652cde4a6c5f9ad7bee41e2f. 운영/S1 빌드·부하·DB·외부 AI·메일 미사용, migration014/backfill/대표 지정 보류.
- native 기존5000블록·200000문자·XML합계1MiB·20초 제품 한도, 측정 전체300초 및 기존app-detect384MiB/worker-read192MiB 프로필을 유지한다.
- 파일5MiB 제한과 격리/권한/원문 AI 전송 금지 계약을 변경하지 않는다. 큰 합성 최소 패키지는 실제 한글/PPT 앱 저장물의 시각 호환성 증거가 아니다.
- OCR 기존 정확 회귀는 엄격 유지하고, 새 무격자/병합/3단 표본의 exactMatch=false를 정확도 통과로 표시하지 않는다.
- CI workflow는 보호 검토 대상이다. 서버 승인 설정을 수정하거나 보호 기준을 완화하지 않는다.

## Review Focus

- 표/문단 하나가 누락·재정렬되거나 셀 하나가 사라지면 전체 tuple digest가 달라야 한다.
- manifest/relationship 목록 역순과 실제 spine/presentation 순서를 구분해야 한다.
- 5001블록은 앱 package 판별 성공과 worker 제한/스냅샷 없음의 차이를 보존해야 한다.
- JRE에는 source-file compiler가 없으므로 포함된 ECJ로 Java 시험 fixture를 먼저 컴파일해야 한다.
- OCR 문자 불일치와 측정 실행 실패를 분리하며 제한 상태·원문/결과·검토 필요 여부를 남겨야 한다.

### Task 1: 큰 native 파일의 독립 원본 oracle

**Files:** tests/fixtures/documents/native/build.ts, scripts/native-document-probe-child.ts, tests/performance/measure-native-documents.ts.

**Interfaces:** fixture가 parts와 독립 expectedBlocks를 만든다. child는 추출된 [kind,path,text,cells-or-null] tuple SHA256을 내보내며 측정기는 블록 수·digest·상태를 검사한다.

- [ ] HWPX/PPTX 각2000/5000/5001개의 고유 한글 번호·표 셀을 여러section/slide에 분산하고 manifest/relationship 목록은 역순으로 만든다.
- [ ] fixture oracle의 누락/역순/문자 변조/셀 누락 self-check가 불일치를 검출하는지 확인한다.
- [ ] 기존46조건과 신규12조건 총58조건을 기존300초 한도 안에서 CI 실행한다. worker5001은 limited/블록0/digest없음, app detect는 accepted를 확인한다.
- [ ] native-document-probe JSON의 실제 케이스 수·실패·시간·자원·정리 결과와 전체 CI를 읽고 기록한다. 실패 시 원인을 수정하되 상한을 높여 통과시키지 않는다.

### Task 2: pinned OCR 격리 회귀와 추가 원문 대조

**Files:** services/document-extractor/tests/Layout.java, services/document-extractor/tests/test_ocr_quality.py, .github/workflows/ci.yml.

**Interfaces:** Java 시험 생성기는 기존 ECJ와 reviewed classpath로 임시 디렉터리에 컴파일한 뒤 실행한다. OCR unittest는 기존 /fixtures 원본 및 생성 PDF를 extract하고 /evidence에 합성 비교를 남긴다.

- [ ] 기존 simple/native PDF·격자 표·2단의 strict 원본 일치 검사를 유지한다. JRE 소스 실행 의존성을 제거하고 한글 font 부재는 실패시킨다.
- [ ] 무격자 표·병합 셀·3단 합성 PDF의 원문/결과/정확일치·상태·reason·해시를 artifact에 남긴다. 제한/본문 없음/실행 오류를 측정 성공으로 숨기지 않는다.
- [ ] security 의존의 별도15분 CI job에서 pinned bytes 준비 후 network-none build 및 480초 OCR 실행을 한다. 컨테이너는 nonroot/RO/network-none/cap-drop/NNP,512MiB/no-extra-swap/.5CPU/PIDs128을 적용한다. 이는 CI 검사 프로필이며 생산 OCR 용량 보증이 아니다.
- [ ] always artifact와 정확 컨테이너 정리를 확인하고, 기존 exact 회귀와 추가 characterization의 결과를 별도로 보고한다.

### Task 3: 검증 기록과 PR

- [ ] 독립 코드 검토와 formatting·문법/CI 결과를 대조한다.
- [ ] 실제 실행 결과·source/run/artifact·범위·제한을 QA 기록에 반영한다. 미실행을 성공으로 표시하지 않는다.
- [ ] 변경을 검토용 PR로 올리고 최신 CI까지 확인한다. 별도 지시 전 병합·운영 반영·014 적용하지 않는다.