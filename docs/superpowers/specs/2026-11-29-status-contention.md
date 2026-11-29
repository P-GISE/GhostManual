# 상태 조회 DB 잠금 후속 측정

기존 [지연 측정 범위](2026-11-27-document-latency.md)의 SQL/잠금 분리를 작게 실행하는 첫 측정이다. 기능·권한 변경 설계가 아니다.
기준은 PR124 병합 c43ce211b88bc3e072f5bad85ed6dd45002946b8. GitHub Actions의 전용 PostgreSQL18/DB001~013·Node26.13.1·AI=false만 사용한다.

## 선택과 범위
전체 문서·사용자·OCR 행렬을 한번에 늘리면 파서/DB/화면 원인을 구분하기 어렵다. 먼저 getDocumentStatus의 기존 assertSession/FOR UPDATE 경로만 직접 호출한다.
createWorkspace/requireSession/createFileSource(csv)로 작은 합성 legacy owner fixture1개를 만든다. 실제 사용자 계정·메일·AI·외부 OCR·운영 서버를 사용하지 않는다.
한 문서함의1개 또는3개 동시 조회를 비교한다. 이는3명의 사용자나3개의 독립 표본이 아니다. 별도 DB client의 FOR UPDATE를 약200ms 유지해 관측 가능한 잠금 대기를 만든다.
app pool과 잠금/관측 client를 분리한다. 별도 autocommit 관측 client로 application_name·현재 DB·holder의 pg_blocking_pids 직접 인과를 제한한 Lock 대기가 관측된 뒤 잠금을 풀고 모든 읽기가 동일 queued 상태를 반환하는지 확인한다.
원시 표본은 batch 전체 완료 시간, 동시 조회 수, 상태 성공 수, holder에 직접 막힌 Lock 관측 개수만 저장한다. ID·토큰·원문·연락처·SQL parameter는 기록하지 않는다.

## 행렬·완료 조건
- no_external_holder/held200ms × concurrency1/3 =4그룹. 각 워밍업1+측정30 batch, 총124행·측정120행.
- 각 batch는 하나의 표본이다. p50/p95를30 batch로 계산하고3개 요청을90개의 독립 표본으로 보고하지 않는다.
- held 그룹은 Lock 대기 관측이 없으면 실패한다. pending 원본 다운로드409도 시작 시 확인한다.
- 실행 commit·하네스 해시·Node/CPU·마이그레이션/명시적 시간 경계·completed flag를 남긴다. 관측값을 앱/운영/전체 SQL/자연 부하 병목으로 일반화하지 않는다.
- 정상 완료 시 합성 workspace만 정리한다. 오류 시 완료로 기록하지 않으며 프로세스는 실패한다.
- measured commit은 제품 코드가 바뀌지 않으므로 변경 전후 개선율이 아니라 원인 분리 측정이다. 성능 임계값을 CI 통과 조건으로 임의 도입하지 않는다.

## 후속
큰 native fixture·독립3사용자·overview EXPLAIN/집계·실제 OCR/네트워크는 별도 행렬이다. 이번 시험으로 해당 작업을 완료 처리하지 않는다.
운영 배포·DB014/backfill·대표 지정·권한 잠금 제거·새 의존성·자원 증설은 실행하지 않는다.

## 검증 한계
정상 실행의 fixture 삭제와 연결 종료는 실행 확인한다. 예외 경로의 rollback/settle/cleanup은 코드 검토 범위이며 오류 주입 실험은 아직 없다. 실패 로그는 비밀 노출 억제를 위해 error.name만 남겨 단계 진단이 제한된다.
