# 여러 팀 업무 집계 SQL 측정

기준 제품은 PR131 병합 `43e821bb5b5be30cc50632df242479d309cb1911`이다. 첫 성공 측정 [46279947365](https://github.com/P-GISE/GhostManual/actions/runs/46279947365), source `8196fb9ee7b48f0b0c4f2c158ea406ce58bf8835`의 결과다. 최종 check-only 실행과 전체 CI는 [PR132](https://github.com/P-GISE/GhostManual/pull/132)의 최신 head를 따른다. 초기 포맷·타입·잘못된 만료 팀 fixture 실패를 통과 근거로 쓰지 않았다.

## 조건·경계

GitHub Actions PostgreSQL18/Node26.13.1 localhost 전용 DB001~013·AI=false. 단일 합성 인증 계정의 getOverview 직접 함수 호출이다. pool/transaction BEGIN·권한 재확인/SQL·JS 변환·COMMIT·관측 비용을 포함하고, 반환 후 검증·JSON 직렬화·EXPLAIN 시간은 포함하지 않는다. HTTP·브라우저·실제 OCR·동시 사용자·운영 수용량 지표가 아니다.

소형3팀×12업무+개인12개(허용48개), 대형25팀×60업무+개인12개(허용1512개)다. 제외 자료는 미가입2팀과 다른 계정 개인 각12개이며 전체 테이블 source/revision 행수는84/1548개다. 각 팀의6상태(정상게시/정상게시+미응답/검수필요/게시후수정/미게시초안/매뉴얼없음)는 균등하다. todo와 published는 중첩되며 counts는 검색·페이지와 무관하게 유지한다. 팀 무기한 만료 DB 제약을 유지하므로 만료 팀 fixture는 만들지 않는다. bulk fixture이며 생성 API quota 시험은 아니다.

각 조건 준비1회+측정30회(총434개, 측정420개), 고정 small→paged/조건 순서다. 프로필마다 ANALYZE를 수행한다. 기존 cursor 준비 호출과 앞선 측정/EXPLAIN에 의한 캐시 영향을 포함하고 cold-cache·무작위 교차 실험이 아니다. p50/p95는 nearest-rank(30개 중15번째/29번째)다.

## 함수 지연과 출력

| 조건 | 표본 | p50 ms | p95 ms | 출력 팀/업무 | JSON bytes |
|---|---:|---:|---:|---:|---:|
| small/first | 30 | 6.35 | 7.53 | 3/40 | 15300 |
| small/search | 30 | 6.01 | 6.20 | 3/8 | 3770 |
| small/miss | 30 | 5.16 | 6.89 | 0/0 | 217 |
| small/todo | 30 | 7.20 | 8.07 | 3/40 | 14932 |
| small/published | 30 | 5.84 | 7.05 | 3/16 | 6646 |
| small/work_next | 30 | 4.84 | 6.66 | 1/2 | 1044 |
| paged/first | 30 | 19.09 | 27.51 | 20/210 | 80993 |
| paged/search | 30 | 18.09 | 19.38 | 20/202 | 78032 |
| paged/miss | 30 | 13.00 | 15.46 | 0/0 | 222 |
| paged/todo | 30 | 24.15 | 24.67 | 20/210 | 80901 |
| paged/published | 30 | 22.75 | 23.79 | 20/204 | 80570 |
| paged/work_next | 30 | 8.18 | 9.06 | 1/10 | 3965 |
| paged/team_next | 30 | 11.15 | 12.31 | 5/60 | 23029 |
| paged/late_search | 30 | 13.51 | 14.25 | 1/1 | 817 |

JSON bytes는 압축하지 않은 직렬화 크기이며 네트워크 전송량이 아니다. 모든 조건의 실제 callback SQL은10개(SET2·권한3·014준비flag1·데이터4)였다. BEGIN/COMMIT은 transaction wrapper 내부·관측 callback proxy 밖이므로 개별 쿼리 기록에 포함하지 않는다. 실제 HTTP 요청의 최초 requireSession도 별도다.

첫 화면 데이터 SQL 반환량은 소형 spaces4/counts1/statistics4/works44, 대형22/1/21/231행이다. 화면 업무는 sentinel 제거 뒤40/210개다. 출력 제한과 SQL 내부 처리량을 혼동하지 않는다.

첫 화면 쿼리별 **클라이언트 관측 평균**은 소형 spaces0.747/counts1.239/statistics0.721/works1.918ms, 대형0.781/4.207/2.281/10.308ms다. 쿼리 왕복·결과 디코딩·관측 비용이 포함되고 DB execution time만이 아니다. 검색 불일치의 대형 함수 p50은13.00ms이며 출력 업무0개라도 전역 counts를 계산한다.

## 별도 실행 계획 관측

동일 fixture/매개변수의 실제 캡처 데이터 SELECT4개를 별도 RR·권한 확인 안에서 EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON)으로 실행했다. 각 case별 단일 계획이며 반복 실행의 p50/p95가 아니다. SQL과 조건 값은 메모리에서만 유지하고, allowlist 요약으로 노드 종류/관계/인덱스명/rows/loops 및 루트 buffer·계획/실행 시간만 저장한다.

대형 첫 화면의 단일 plans:
- counts: planning0.623/execution4.078ms, 루트 shared-hit3261/read0. source와source_revisions 각1548행 Seq Scan 노드 관측.
- statistics: planning0.281/execution1.956ms, 루트 hit325. 선택 그룹의 source1212행과 source_revisions1548행 노드 관측.
- works: planning0.531/execution12.568ms, 루트 hit10760/read0. source_revisions의1548행 Seq Scan 노드가21회 실행되어 해당 노드의 rows×loops가32508이었다.
- 검색 불일치 spaces: execution5.119ms, source의60행 노드가25회 및 revision 인덱스 조회1500회 관측.

rows는 PostgreSQL의 루프당 평균/반올림 값일 수 있다. rows×loops는 고유 자료 수가 아니고, 부모/자식 노드 행이나 buffer를 합산하지 않는다. 루트 hit도 고유 block 수/디스크 byte와 다르다. 물리 계획이 제외 자료를 읽더라도 반환 권한 경계가 완화된 것은 아니며 결과·counts에서 제외됨을 별도로 검사했다.

## 검증·해석·다음 순서

14조건 각각 정확한 팀/업무 수·전체 counts·필터/페이지 일치·타인 개인/미가입 제외·개인 작성자 비공개·DB013 leadReady=false를 검사했다. 다음 업무 페이지는 중복 없이 반환되며21번째 이후 팀의 특수 검색도 찾는다. 데이터 SQL rowCount 상한22/1/21/231을 확인했다.

의도한 after_fixture 실패는 completed=false/rows0/실패 단계 기록/cleanupVerified=true/connectionsClosed=true로 종료했다. 정상 보고서는434개·EXPLAIN56개·합성 자료/연결 잔여0·migration001~013 유지이며 root가 원시 JSON의 표본·분위수·행수와 source artifact를 독립 대조했다. 초기 formatter 단계의 normalized5파일은 커밋 원문과 동일했고 최종 workflow는 --write 없이 검사한다.

다음 후보는 **works의 팀별 반복 revision 읽기**와 검색 spaces의 후보 검사다. SQL/인덱스 후보를 같은 fixture에서 전후 비교한 뒤 필요한 최소 개선만 채택한다. 정확한 전역 counts의 비용도 유지 관측한다. 이번 측정만으로 인덱스·잠금·권한·캐시를 바꾸거나 운영이 빨라졌다고 주장하지 않는다.

운영/S1·앱/워커·migration014/backfill·대표 지정은 미실행이다. 기존 자료·공유 링크 유지, 자동 승계 없음. 원시 JSON artifact 보관7일 뒤에도 핵심 조건/수치는 이 기록과 PR에 남는다.
