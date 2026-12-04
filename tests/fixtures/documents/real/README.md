# 공개 편집 문서 호환성 검증

이 디렉터리는 원본 바이너리를 포함하지 않는다. CI의 `measure-real-documents.ts`가 `manifest.json`의 정확한 upstream commit URL에서 파일을 받고 크기·SHA256을 검증한 뒤, 네트워크 없는 읽기 전용 파서 컨테이너에 한 파일씩 전달한다. 생성·수정·업로드 기능이나 운영 데이터에 접근하지 않는다.

## 출처와 라이선스

| 표본 ID | upstream | 라이선스 | 패키지 작성 앱 표시 | 기대 결과 |
|---|---|---|---|---|
| word-table | mwilliamson/mammoth.js | BSD-2-Clause | Microsoft Office Word 14 | 감지·추출 성공 |
| word-headings | apache/poi | Apache-2.0 | Microsoft Macintosh Word 12 | 감지·추출 성공 |
| hangul-table | edwardkim/rhwp | MIT | Hancom Office Hangul 12 | 활성 콘텐츠로 감지·추출 거부 |
| hangul-title-table | edwardkim/rhwp | MIT | Hancom Office Hangul 13 | 감지·추출 성공 |
| powerpoint-sample | apache/poi | Apache-2.0 | Microsoft Office PowerPoint 12 | 감지·추출 성공 |
| hangul-merged-table | edwardkim/rhwp | MIT | Hancom Office Hangul 13 | 감지·추출 성공 |
| powerpoint-themes | apache/poi | Apache-2.0 | Microsoft Office PowerPoint 14 | 감지·추출 성공 |

commit·파일 URL·크기·SHA256·라이선스 URL과 해시는 manifest에 고정했다. 라이선스와 Apache NOTICE의 원문은 저장소에 포함하거나 수정하지 않는다. CI는 고정 upstream URL의 원문 4개를 크기·해시 검증 후 원본 표본과 같은 전용 임시 디렉터리에 그대로 보관하며, 검증 종료 시 생성한 디렉터리만 정리한다. 원문을 stdout이나 artifact에 내보내지 않는다. 고정 라이선스 출처는 [mammoth BSD-2-Clause](https://raw.githubusercontent.com/mwilliamson/mammoth.js/5171a9072f8b7343ab1c9ed3a15d6d372cb59b67/LICENSE), [Apache POI Apache-2.0](https://raw.githubusercontent.com/apache/poi/2915fbea02307270f9137d678ffaa79343f97f18/legal/LICENSE), [Apache NOTICE](https://raw.githubusercontent.com/apache/poi/2915fbea02307270f9137d678ffaa79343f97f18/legal/NOTICE), [rhwp MIT](https://raw.githubusercontent.com/edwardkim/rhwp/981ce66b4183b13c1a3b5907e04a8969c8c42034/LICENSE)이다.

정부·업무 보고서 대신 공개 테스트 표본을 골랐다. 패키지의 작성 앱 메타데이터는 위조될 수 있으므로 저장 과정을 직접 관찰했다는 뜻이 아니다. 다만 `hangul-title-table`의 upstream commit `2c3a81f…`는 한글 2024에서 HWPX·HWP로 다시 저장한 시험 자료라고 명시하며, `hangul-merged-table`의 commit `e9e4fcb…`는 한글 2024 저장본·A4·채움 글자라고 명시한다. 이는 upstream의 보고이며 직접 관찰은 아니다.

`powerpoint-themes`는 원본 슬라이드 10개·압축322,325B·XML745,446B로, 작은 기본 표본보다 상대적으로 큰 실제 편집 문서 패키지다. XML1MiB 한도의 약71%이며 활성 part·외부 relationship·숨김 본문·특수 텍스트 요소가 없는 것을 독립 검사했다. 이것을 모든 회사 대형 프레젠테이션의 대표 표본이나 실제 저장 과정을 직접 관찰한 증거로 확대하지 않는다.

## 활성 콘텐츠 거부 회귀

`hangul-table` 원본에는 `Scripts/headerScripts.js`(158B)와 `Scripts/sourceScripts.js`(90B)가 있고, HWPX manifest도 둘을 `application/x-javascript ;charset=utf-16`으로 선언한다. 현재 `documentPackage`의 Scripts/`.js` 경로와 script media-type 차단 정책에 따라 감지·추출 모두 `rejected`여야 한다. 최초 CI의 이 표본 거부는 추출 호환성 버그나 자원 초과가 아니라 이 안전 규칙에 따른 결과였다.

해당 원본의 크기·SHA256은 유지하고 스크립트를 제거하거나 안전 가드를 완화하지 않는다. 이 표본은 거부 회귀이며 추출 성공으로 집계하지 않는다. manifest의 `sourceOracle`은 원본 구조 조사 정보일 뿐, 제품이 그 내용을 추출했다는 뜻이 아니다. 정상 표형 호환성은 스크립트 경로·manifest script 항목이 없는 별도의 `hangul-merged-table`로 검사한다.

## 독립 원본 구조 oracle

제품 파서를 실행하거나 제품 코드를 복제해 기대값을 만들지 않았다. 별도 Python 표준 라이브러리 XML 구조 조사와 선택한 원본 구조 검토로 아래 값을 고정했다. 비교 항목은 원본 순서의 블록 종류, UTF-16 문자 길이, 셀별 문자 길이와 `contentDigest`다. 이 digest는 원본 순서의 `[kind,text,cells 또는 null]` 배열을 공백 없는 UTF-8 JSON으로 직렬화한 SHA256이다. 실제 출력의 경로까지 포함한 `digest`는 별도로 기록하며 정답으로 재사용하지 않는다.

| ID | 문단/슬라이드 블록 | 표 행 | 셀 |
|---|---:|---:|---:|
| word-table | 2 | 2 | 4 |
| word-headings | 6 | 0 | 0 |
| hangul-table | 0 | 3 | 18 |
| hangul-title-table | 4 | 5 | 9 |
| powerpoint-sample | 10 (슬라이드 2개) | 0 | 0 |
| hangul-merged-table | 3 | 3 | 6 |
| powerpoint-themes | 22 (슬라이드 10개) | 0 | 0 |

위 표의 `hangul-table` 수치는 원본 XML의 3행·18셀 구조로, 제품 기대 결과는 거부다. 선택한 본문에는 중첩 표와 `br/tab/del/vanish` 같은 특수 텍스트 요소가 없다. 정상 HWPX 두 개는 각각 각주 문단 1개(각164자)를 기존 본문 추출 계약에 따라 제외했다. 제목·표 HWPX의 본문 마지막 문단 전체 XML 텍스트 302자와 각주 제외 본문 138자를 구분했다. Word는 본문 요소 순서, HWPX는 단일 section의 직접 본문 문단·표 순서, PPTX는 presentation의 slide ID/relationship 순서와 각 slide의 문단 순서를 검토했다. 표 셀 안의 문단은 LF, 행 안의 셀은 TAB으로 결합하며 CR/CRLF는 LF로, 문자열은 NFC로만 정규화한다. 공백·빈 문단을 trim하거나 합치지 않는다.

`contentDigest`는 같은 길이의 문자 교체·블록 순서 변경·셀 유실도 검출한다. child의 실제 digest 함수에 같은 길이 변형·순서 역전·본문 text를 유지한 셀 유실 self-check를 둔다. 독립 Python oracle의 일곱 digest가 같은 tuple 규약의 Node24 직렬화와 일치하는 것도 확인했다. 제품 결과와의 내용 비교는 정상 표본 6개에 적용하고, 거부 표본은 부분 결과 없이 `rejected`인지 확인한다. 본문 원문·원본 파일은 저장소나 결과 artifact에 포함하지 않는다. 이는 선택한 본문 텍스트·셀의 내용 및 순서 검증이며 서식·이미지·병합 모양·레이아웃의 시각적 fidelity 검증은 아니다.

## 실행·격리

기존 CI에서 빌드한 `ghostmanual:${GITHUB_SHA}`로 다음을 실행한다.

```sh
node tests/performance/measure-real-documents.ts ghostmanual:${GITHUB_SHA}
```

7개 파일 × app 감지·worker 추출 2개 프로필 = 14건이다. 정상 추출 기대 표본 6개와 활성 콘텐츠 거부 기대 표본 1개를 구분한다. app은 384MiB/CPU0.75/heap256MiB, worker는 192MiB/CPU0.25/heap128MiB이며 두 프로필 모두 추가 swap 없이 실행한다. 두 컨테이너 모두 network none/read-only/UID1000/cap-drop ALL/no-new-privileges/PIDs64/core dump0이다. 45초 사례 watchdog과 300초 전체 시작·자식 실행 예산을 둔다. 정리 작업 자체와 동기 파일 쓰기의 즉시 선점까지 보장하지 않는다.

다운로드는 host에서 고정 URL만 사용하고 파일당 5MiB·전체20MiB를 넘기지 않는다. 전체 상한에는 라이선스·NOTICE 4개도 포함한다. 현재 일곱 문서 합계는 539,820B(법적 문서 포함558,186B)이며 XML 합계가 각각1MiB 미만이다. 파서의 입력·XML·문자·블록 제한은 변경하지 않는다. 원문·파일 내부 작성자·전체 파일명은 stdout/artifact로 내보내지 않으며 공개 표본 ID·해시·구조 길이·자원 측정과 검증한 법적 문서 ID만 기록한다.

실패 시에도 `real-document-probe.json`에 완료 건수와 제한된 진단 정보를 남긴다. 정리는 생성한 이름·랜덤 실행 label·정확한 container ID를 확인한 대상만 수행한다. 광역 prune은 사용하지 않는다.

## 검증 한계

이 표본은 실제 회사의 대용량 자료·복잡한 기울임 스캔·모든 문서 생성 앱을 대표하지 않는다. 호스트의 실제 자원과 동시 요청을 포함하지 않은 파서 단독 진단이며 운영 응답 시간 SLA를 증명하지 않는다. 패키지 내 이미지·스타일·병합 모양·각주·노트·애니메이션의 시각 비교도 별도 범위다. 최초 실제 제품 실행 결과는 CI artifact와 QA 기록을 따르며, 이 문서만으로 통과했다고 간주하지 않는다.

실제 대형 HWPX의 새 검증은 아직 수행하지 않았다. 추가 조사한 큰 공개 HWPX는 XML 한도를 넘거나 내용이 익명 채움 자료라는 근거가 부족해 이 목록에 자동 편입하지 않았다. 별도의5,000블록 합성 검사를 실제 한글 앱의 대형 저장본 검증으로 대신 표시하지 않는다.
