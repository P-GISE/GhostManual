# PR148 운영 배포·검증 기록 — 2026-12-04 KST

## 기준과 출처

이 문서는 이미 수행한 운영 검증을 [PR148 완료 댓글](https://github.com/P-GISE/GhostManual/pull/148#issuecomment-7406242664), [PR147 완료 댓글](https://github.com/P-GISE/GhostManual/pull/147#issuecomment-7298689933) 및 아래 서버 전용 증거 위치와 연결한 기록이다. 문서 갱신 과정에서 운영 시험을 새로 실행했다는 뜻은 아니다.

| 항목 | 확인한 기준 |
| --- | --- |
| PR148 검토 head | `4e8d124dfab34a6fc0282bb34cc7ad963d10b6f0` |
| 운영 source | `3580a144e3e06db9652cde4a6c5f9ad7bee41e2f` |
| canonical CI | [47295087667](https://github.com/P-GISE/GhostManual/actions/runs/47295087667), attempt1, success |
| 앱·문서 워커 image | `sha256:d5da2d8976193cbc0fc5dba2e2d4e6ef8d7ea2a1ecf5ade816577aa32eafa42f` |
| 직전 source / image | `0d091f2044bd7028fc24ecf149fd46854d4a3316` / `sha256:7c8b8825e41c075d6ebf903ca00e3e3b269ac9141e6d80018de413a0bbbb8c49` |
| 실제 DB | 001~013, 대표 지정 0, 014 SQL/backfill·대표 지정 미실행 |
| 실행 환경 | 기존 AWS 운영; GitHub 검증 이미지를 직접 반영, 공유 서버 빌드 없음 |

PR145~147의 트리 선택·포커스와 팀 세션 정렬 전 진행 링크 보완은 직전 배포에 포함된다. PR148은 동일 게시 내용 안내·재검수 분기, 표 스크롤/표시, 삭제/취소 문구, 없는 업무·매뉴얼·팀의 안내를 보완했다. 기존 자료·공유 링크와 자동 승계 없음은 유지한다. Oracle 무료 이전용 격리 DB 복원 시험은 운영 전환·실제 로그인/공유/OCR 검증 완료와 구분한다.

## 실제 시나리오와 관측

| 시나리오 | 관측 결과 | 범위·한계 |
| --- | --- | --- |
| 합성 운영 API | 99개 assertion 통과; 작은 DOCX/HWPX/PPTX 업로드→비동기 native 추출·한글/원본 대조, 팀/공유 권한, 게시/편집/재게시, 로그아웃의 양 세션 폐기 | 99개 독립 브라우저 E2E가 아님. 큰 파일/OCR 추가 조건이나 실제 AI 품질을 증명하지 않음 |
| 실제 UI 첫 게시 | 별도 합성 팀과 예제로 최초 게시 버전 1 생성 | 기존 업무 자료 수정 없음 |
| 초안=게시본, 재검수 불필요 | `needsReview=false`, 동일 내용 안내 1개·게시 버튼 0개 | 실제 운영 수동 검증. 새 CI assertion 추가 아님 |
| 초안=게시본, 재검수 필요 | 합성 원본 제목만 새 버전으로 변경 후 `needsReview=true`, 체크박스 2개·게시 버튼 1개·이전 동일 안내 0개, 게시 버전 1 보존 | 초안 내용이 같아도 필요한 검수를 건너뛰지 않음 |
| 모바일·없는 항목 | 390px 가로 넘침 없음; 업무·매뉴얼·팀 404의 alert와 내 문서함 복귀 링크 확인 | 확인한 화면/폭의 결과 |
| 합성 자료 정리 | UI 시험의 팀·멤버십·원본·버전·매뉴얼·게시 기록 6집계 잔여 0; 기존 개인 문서함·로그인 유지 | 초기/중간 cleanup 대기 기록보다 최종 cleanup 기록을 우선 |

API probe의 실제 AI·메일 호출은 0이며 UI에서도 AI 버튼이나 초대 메일을 사용하지 않았다. 서비스 전체 AI를 끄거나 실제 AI 품질·메일 수신함을 검증한 것이 아니다.

## 배포 보호·공간

신규 DB 백업과 체크섬 검증을 완료했다. 승인된 미사용 이미지 `043d33d77d7d` 한 개만 컨테이너·영수증·운영 설정 미참조를 재검사한 뒤 정리했고 실제 회수량은 914,329,600B였다. 다른 이미지·캐시·DB·백업·OCR의 삭제 승인을 확대하지 않았다. 현재/직전과 추가 보존 참조는 유지한다.

독립 운영 감사에서 앱·워커 Node26.13.1, 워커 제한 사용자·읽기 전용 파일시스템·capability 제거·NNP·자원 제한과 실제 BPF, 앱/워커 제한 DB 역할을 확인했다. 승인 설정 원문과 helper 해시를 보존했고 다른 컨테이너·터널 변화 0, 진행 마커/잠금 종료를 확인했다.

1초 간격 947표본의 최소 여유는 2,720,505,856B(약 2.53GiB), 검증 종료는 3,121,389,568B(약 2.91GiB)였다. 표본 사이 미관측 순간의 절대 최소나 이후 가용 공간을 보장하지 않는다. 자체 관측을 종료하고 인프라 작업 창을 반환했다. 다음 작업에서는 잠금·진행 마커·외부 작업·현재 참조와 공간을 새로 확인해야 한다.

## 증거 위치와 해석

서버의 root 전용 `/var/lib/ghostmanual-deploy/event/deployed.json`과 `/var/lib/ghostmanual-deploy/event/pr148-release-20261204/`에 배포·검증 자료를 보관했다. 공개 문서에는 비밀 값·개인 연락처·실제 업무 자료를 옮기지 않는다.

- `complete.json`, `verification-complete.json`: 배포/최종 검증 완료 상태.
- `browser-verification.json`, `ui-publish-verification.json`: 브라우저 확인과 동일 초안/재검수 분기 관측.
- `ui-cleanup.json`: UI 합성 자료의 최종 정리와 6집계 0. 초기 `ui-fixture.json` 또는 중간 게시 기록의 정리 대기 값은 그 시점 이력이다.
- `backup.json`, `approved-cleanup.json`, `space-observation.json`: 신규 백업·승인 대상 정리·공간 표본 근거.
- `helper-manifest.json`, `review-before.json`: helper/보호 설정 대조 근거.

## 남은 검증·설계

큰 HWPX/PPTX·격자선 없는 표/병합 셀/불명확한 다단 OCR의 추가 원본 대조, 다중 앱 AI DB 예약 설계, 보존 정책 초안을 진행한다. 동일 초안/재검수의 수동 검증은 향후 CI 회귀로 고정할 후보다. 미응답 후속 질문 집계·AI 품질 기준/시연 예산은 공동 결정, 알림 실제 수신함 확인은 사용자 보류다. **migration014 SQL·backfill·대표 지정은 계속 보류하며 이번 문서 갱신으로 운영·삭제·AI 한도를 변경하지 않는다.**
