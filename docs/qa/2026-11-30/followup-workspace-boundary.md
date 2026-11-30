# PR135 후속 질문 권한 경합 보완

## 기준·범위
원본 PR135/d8e38ba를 main3100dbb에서 별도 통합 브랜치로 보존한다. 원 작성자 브랜치·운영 앱/worker·운영 migration014/backfill은 변경하지 않는다. 후속 질문은 기존012 칸을 사용한다. 실제 AI·메일·운영 DB를 사용하지 않는 GitHub 격리 검증이다.

## 실제 재현
[RED46347663394](https://github.com/P-GISE/GhostManual/actions/runs/46347663394), head4d46d91에서281개 통합 검사 통과·신규1개 실패를 확인했다. 로컬 mock HTTP의 AI 응답을 Promise gate로 보류한 동안 실제 moveSource로 개인→팀 이동 후 removeMember로 원 요청자의 팀 권한을 회수했다. 옛 개인 세션은 여전히 유효하고 최종 요청은404였지만, DB followup_checked_at/followup_question은 null 대신 판단 시각/질문으로 저장됐다. 응답404만 확인해서는 이 저장 누락을 발견하지 못한다.

앞선46347451601 실패는 회귀 파일의 줄바꿈/포맷 오류였으며 행동 RED 근거로 사용하지 않는다. 해당 포맷은 수정했다. 회귀는 자료 소속·구성원 제거·옛 세션 유효·원래 답 유지와 후속 결과 미저장을 함께 검사한다. 고정 지연 대신 실제 provider 요청 도착과 명시 gate 해제를 사용한다.

## 최소 수정과 검사
AI 결과 저장 transaction의 기존 assertSession 뒤 sourceInTransaction으로 현재 자료/버전의 workspace 소속을 재검증하고, UPDATE에도 workspace_id 조건을 추가한다. 기존 workspace 잠금·멤버십 재확인·답 변경 시 폐기·판단 한 번 저장·원래 답 보존은 유지한다. 자료 이동은 같은 workspace 잠금 계약을 사용하므로 재검증과 저장 사이의 이동도 직렬화된다.

기존 전체 integration에서12개 후속 질문 검사를 유지하면서 integration-013 프로젝트에도 같은 파일을 추가했다. 두 DB에서의 최종 GREEN과 lint/typecheck/build/E2E/세션/쿠키/접근성 결과는 PR137 최신 head CI를 따른다. 이 문서 작성 시 GREEN을 선행 선언하지 않는다.

## 남은 검토와 배포 경계
원본135의 AI payload는 질문/답·필터링한 변경 메타데이터이며 원본 파일/셀/문서 본문/파일명을 직접 넣지 않는다. 일일 사용량 예약·012 트리거·게시 history v1 선택 필드 호환성을 유지한다. 다중 프로세스 중복 AI 호출 방지는 별도다.

AI 응답으로 followup 값이 바뀔 때 질문 카드 key가 변해 편집 중인 원답변·포커스가 사라질 수 있는 UI 문제는 아직 남는다. DB 오류까지 포함한 catch의 관측성도 후속 검토다. 따라서 이 통합 PR을 원본 전체의 무조건 승인/배포 완료로 취급하지 않고 초안으로 유지한다. 집계/시연 예산은 공동 결정 대상이며 운영 설정을 임의 변경하지 않는다.
