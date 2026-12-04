# OCR 표·다단 회귀 수정 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 무격자 표·병합 셀·3단 합성 원본의 문자와 읽기 순서를 보존한다.
**Architecture:** 기존 Java raster ink 분석과 tesseract 영역 OCR을 확장한다. 완전한 외곽 표는 행별 경계로 분할하고, 선 없는 짧은 라벨 표는 반복 정렬이 분명할 때만 셀로 읽는다. 복수 여백은 단별로 읽는다. 의미가 모호하면 기존 fallback을 유지한다.
**Tech Stack:** 기존 PDFBox/Java17/ECJ/tesseract kor+eng, Python unittest, 격리 GitHub Actions. 새 의존성 없음.

## 범위·제약
- PR151 b37fa34 검증 기반으로 분리한다. PR151 및 신규 PR 병합 지시 전 draft 유지.
- AI/DB/API/운영/S1/014/backfill/대표지정 변경 없음.
- 입력·출력·페이지·시간·픽셀 상한 및 ocr_uncertain 유지. OCR subprocess 수 제한 유지/보강.
- 무격자 표와 다단의 의미는 이미지로 완벽히 판정할 수 없다. 보수적 조건·음성 회귀와 한계 기록.

## 작업
- [ ] 원본3개 strict RED를 CI에서 확인한다. 기존 단순/격자/2단은 보존한다.
- [ ] 행별 표 경계·복수 단 여백·보수적 선 없는 표를 최소 수정한다.
- [ ] 실제 OCR GREEN 및 축소/비대칭/일반 문단 음성 회귀로 과적합을 확인한다.
- [ ] 보안·격리 제한 독립 검토, 전체 CI, PDF 원본 시각 대조와 가이드/결과 기록.

## 근거
PR151 CI47306009513·47306019229 모두 신규3표본 exactMatch=false 재현. 세로선85%/중앙 단일 gutter/PSM11 fallback의 구체 원인은 코드와 원본 대조로 확인했다. 단순 줄바꿈 정규화나 샘플 문구 하드코딩으로 검사를 통과시키지 않는다.
