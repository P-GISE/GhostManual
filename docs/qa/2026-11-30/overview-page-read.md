# 팀별 업무 조회 반복 읽기 전후 검증

기준은 PR132 병합 `95285827d3c70a392c2a97c397a0caac8e228477`이다. 기존 [회귀 RED46291003345](https://github.com/P-GISE/GhostManual/actions/runs/46291003345)는 실제 source_revisions Seq Scan 방문32508이3096(전체1548행×2)을 초과해 실패했다. 정리/실패 보고를 보존했고 이 실패를 성공으로 대체하지 않았다.

## 구현·보존 범위
선택된 문서함이6개 이상일 때 workspace별 source.created_at/id의 row_number로11개(sentinel포함)를 고르고 상세를 재조인한다. 필터/마이크로초 cursor는 순위 계산 전에 적용한다. id 순위만 보관해 원문/JSON 본문 전체를 물질화하지 않는다.5개 이하는 기존 bounded LATERAL을 유지한다. 최초4/6문서함 프로필 사이5는 미측정 경계이므로 보수적으로 기존 경로를 유지하며 모든 규모의 최적 기준이라고 주장하지 않는다.

고정 rank 후보의 초기 [비교46291573730](https://github.com/P-GISE/GhostManual/actions/runs/46291573730)는 대형을 개선했으나 작은 조회에0.3~0.5ms 고정 비용을 추가했다. 최종 분기는 이 비용을 피한다. 공통 상세 projection을 공유하며 전역 counts/statistics·권한/RR/문서함 잠금·5초 제한·팀20/업무10페이지·응답 필드를 바꾸지 않는다. 최초 작성자는 revision1, 미응답 질문은 전체 이력을 기준으로 유지한다.

## 같은 자료의 교차 측정
첫 성공한 최종 구조 [46292184163](https://github.com/P-GISE/GhostManual/actions/runs/46292184163), source578d995 기준이다. 마지막 check-only 실행·전체 CI는 [PR133](https://github.com/P-GISE/GhostManual/pull/133) 최신 head를 따른다.

- 같은 runner/PostgreSQL18/Node26.13.1·동일 DB001~013·동일 fixture/계정에서 baseline/candidate를 표본별 AB/BA로 교차 호출한다. 기준 모듈은 pinned git show 원문을 CI에서만 별도 생성하고 SHA256을 확인한다. 공통 DB/세션/정책/fixture/계획 요약/분위수 코드는 기준과 동일한지 검사한다.
- 소형3팀×12+개인12(허용48), 대형25팀×60+개인12(허용1512), 제외된2팀/타인개인 각12. 원본 fixture/14조건은 PR132와 같다.
- 각 버전14조건×(준비1+30) = 총868표본/실측840개, summary28개·별도EXPLAIN112개. 측정 표본30개씩의 nearest-rank p50/p95다. 준비표본은 분위수 집계에서 제외한다. cursor 준비 호출·별도EXPLAIN·JSON 직렬화는 측정 호출의 함수 시간에 포함하지 않는다.
- 함수 시간은 pool·BEGIN/COMMIT·권한·SQL·JS변환·관측 비용을 포함한다. HTTP/브라우저/동시 사용자/OCR/운영 지연은 아니다. 같은 프로필/조건 순서와 앞선 호출의 캐시·CI 변동을 포함한다.

| 조건 | 기존 함수 p50/p95 ms | 수정 함수 p50/p95 ms | 업무 SQL p50 ms |
|---|---:|---:|---:|
| small/first | 6.22 / 7.67 | 6.15 / 7.70 | 1.87 → 1.83 |
| small/search | 5.67 / 6.47 | 5.81 / 6.74 | 1.28 → 1.28 |
| small/miss | 5.06 / 5.73 | 5.00 / 5.51 | 1.00 → 1.00 |
| small/todo | 6.81 / 8.12 | 6.87 / 7.95 | 1.85 → 1.85 |
| small/published | 6.01 / 6.45 | 5.96 / 6.50 | 1.44 → 1.44 |
| small/work_next | 4.73 / 5.51 | 4.67 / 5.93 | 1.06 → 1.06 |
| paged/first | 18.85 / 25.11 | 14.47 / 16.67 | 10.29 → 5.61 |
| paged/search | 19.29 / 27.55 | 16.21 / 22.78 | 8.51 → 5.32 |
| paged/miss | 13.55 / 14.24 | 13.75 / 14.25 | 1.25 → 1.25 |
| paged/todo | 24.70 / 25.72 | 21.11 / 24.38 | 10.25 → 6.79 |
| paged/published | 23.42 / 25.11 | 19.59 / 20.69 | 10.07 → 6.51 |
| paged/work_next | 8.17 / 9.28 | 8.17 / 9.60 | 1.44 → 1.45 |
| paged/team_next | 11.30 / 12.59 | 10.41 / 11.21 | 3.74 → 2.91 |
| paged/late_search | 13.45 / 14.74 | 13.46 / 14.58 | 1.57 → 1.56 |

대형 첫 화면 함수 p50은18.85→14.47ms(약23.2%), p95는25.11→16.67ms였다. 업무 SQL p50은10.29→5.61ms(약45.4%)다. 소형의 작은 양방향 차이는 보편적 개선으로 주장하지 않는다. 검색 불일치 등은 기존 경로/전역 건수를 계속 사용하므로 큰 개선을 주장하지 않는다.

## 실행 계획·조회량·동등성
대형 첫 화면의 각 버전 단일 EXPLAIN에서 source_revisions Seq Scan은21회→각1회인2개 노드, 방문량32508→3096이었다. 해당물리scan leaf만 rowVisits+filteredVisits를 합하며 고유 자료 수와 다르다. 부모/자식 노드 전체 행·buffer를 합산하지 않는다. 기존/수정의 단일 DB execution12.734/4.766ms·루트shared-hit10756/2702·임시블록0/0이며, 이 단일 계획 수치는 함수의 표본 p50/p95와 다르다.

callback SQL10개/호출과 데이터SQL4개·works 반환231행/화면210개를 유지했다. BEGIN/COMMIT은 callback proxy 밖이라 개별 쿼리 기록에서는 제외하지만 함수 시간에는 포함된다. 모든868개 표본에서 같은 조건/표본 두 버전의 응답 digest·카테고리별 반환 행수가 일치했고, works를 제외한 SQL 해시도 동일했다.

5팀+개인(6그룹)·각23업무·revision1/2·동률 마이크로초·반대 순서의 최신 revision 날짜를 합성한 집중 회귀를 통과했다. 최신 제목/버전, 과거 revision의 미응답1개(답변/건너뜀 제외), 최초 작성자, 필터 전에 보이지 않던13개 일치업무·각 팀 독립10개 페이지와 다음 cursor를 검증했다. 기존 권한 회수/동일 스냅샷·Reader/개인 경계·게시 상태 회귀도 유지한다.

고의 after_fixture 실패는 completed=false/rows0/단계 기록 및 정리·연결 종료true였다. 정상 작업과 외부 후검사에서도 합성 자료/관측 연결0·migrations13 유지·소스 해시를 검증했다. 원시 JSON의 표본·분위수·AB/BA·응답/행수는 별도 Node 검사로 재계산했다.

운영/S1·앱/워커 배포·운영014/backfill·대표 지정은 미실행이다. 기능 회귀용 별도 CI DB는 기존 전체 CI 스키마를 따르고 측정 DB와 분리한다. 최종 workflow는 source rewrite 없이 커밋 소스를 검사하고 pinned baseline 생성물만 정확히 정리한다.
