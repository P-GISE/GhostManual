# PR137 통합 릴리스 검증

## 최종 운영 반영 — 2026-11-30 14:01 KST 검증 기록

PR134·135·136·137·138은 모두 MERGED다. 문서136의 commit을 PR137 ancestry로 보존해 최신35f2d0e 위에 통합했고, 최종 기본 브랜치·운영 소스는 `246213c6dd892322f9e58a5a612421cac92a6f65`다. 아래 “통합한다/배포 대기” 문구는 준비 당시의 이력이다.

[최초 main CI46354560972](https://github.com/P-GISE/GhostManual/actions/runs/46354560972) attempt1 성공 후 검증 이미지 `sha256:6ac17aea2c344e4bd75964be1a3f6e3e6d736cd08cd63fa75f7a1c8cfb11fa36`를 고정 실행기로 앱에 직접 반영하고, 워커는 stop→정확 CID 부재→pin 갱신→start 순서를 지켰다. 통합 head6580b3b의 CI6개와 집중 회귀도 성공했다. main E2E264·세션11·HTTPS 쿠키7·접근성117을 확인했다. 이전 권한 보완의 전체/DB013 후속12개씩 검사도 유지했다.

### 운영 실제 검증
- 작은 합성 DOCX/HWPX/PPTX 각1개: 업로드202→비동기 ready→native 한글 정확 일치·다운로드 원본 SHA256 일치, attachment/private-no-store/nosniff.
- 팀 생성/전환·옛 owner 토큰401, 팀원 이름 수정403·개인 문서함에서 팀 원문404, overview의 정확한 업로드3개 ID.
- 합성 계정만 ai_allowed=false로 만들고 원답 저장 후 후속 판단200·미판단/원답 보존을 확인했다. 호출은 사용량 예약·provider 생성 전에 차단되는 코드 경로다. 후속 질문이 없는 상태의 후속 답 저장은404였다. 실제 사용자 AI 설정은 바꾸지 않았다.
- 예제 게시/합성 공유·reader 원문403, 로그아웃 시 owner/reader 쿠키 폐기·옛 토큰 각각401.
- 총85개 assertion 모두 통과. 85개 독립 E2E 시나리오, 실제 AI 품질/성능 또는 서비스 전체 통신 측정이라는 뜻은 아니다. 실제 AI·메일을 사용하지 않은 경로를 검증했다.
- 정확한 실행 소유 UUID·팀원·자료 작성자 확인 후 합성 계정/개인 문서함/팀/자료/게시·공유 기록을 정리했고 잔여0.
- Aside 기존 로그인에서 /library 정상·트리↔팀별 묶음·접기/펼치기, /sources/new 팀 등록 안내, /templates 기존 개인 양식 화면 정상. 실제 팀·업무 선택/자료 상세·데이터 변경·화면 캡처는 하지 않았다.

### 보존·백업·공간
신규 S3 백업의 InvocationID·요청 이후 실제 시작/완료 monotonic 시각·해당 invocation의 SHA256 포함 성공 로그·검토된 백업 스크립트 blob을 묶어 확인했다. 이전 성공 로그의 파일 mtime만으로 통과시키지 않았다.

앱 교체 전·워커 교체 전·워커 교체 후 컨테이너/터널의 정규화 비교 자료3개가 일치했다. Mounts는 Destination으로 정렬하고 transient ExecIDs/health log만 기존 고정 실행기와 같은 범위에서 제외했다. 전체 행·필드별 hash를 root 전용으로 보존해 실제 환경 값은 보고서/Git에 넣지 않았다. 정규화 순서 변경 통과, image/ID/환경/mount/RW/제한/상태9개 변경 감지와 사전 자료 누락 거부 검사도 통과했다. PR133의 사전 raw 자료 누락 한계를 소급해서 해결했다고 주장하지 않는다.

실측 부족분479,257,088bytes 확인 후 사용자 조건부 승인 `a26ee7d766a9` 한 개만 다시 참조 검사해 삭제했고919,887,872bytes를 확보했다. 적재 중1초 간격128표본의 최소 여유2,861,166,592bytes(약2.66GiB), 검증 종료3,261,825,024bytes(약3.04GiB)를 기록했다. 표본 사이 순간이나 이후 사용량은 보장하지 않으며 다음 작업 전에 다시 측정한다. 현재6ac17aea·직전b2a4b97c와 추가0330d1b6/31899d6c·DB/백업/OCR은 보존했다. 추가 삭제 승인이 아니다.

독립 운영 조회에서 실제 receipt·app/worker ID/image·Node26.13.1·worker UID1000/cap0/NNP/RO/192MiB/추가 swap0/CPU25%/Pids64와 실제 cgroup effective BPF를 확인했다. 기존 config/legacy guard 통과, 다른 실행 서비스10개 OOM0·unhealthy0, 진행·복구 fence 없음·배포 lock 비점유를 확인했다. 공유 서버 빌드·고정 실행기 재설치·가드 완화·다른 서비스 변경은 없었다. 자동 배포는 false이고 별도 OCR 이미지는 그대로다.

**운영 DB001~013·대표 지정0 유지. migration014 SQL/backfill·대표 지정은 미실행이다.** DB013의 기존 관리자 정책과 대표 이양 미준비 상태를 유지한다.

### 근거·후속
서버 root 전용 `/var/lib/ghostmanual-deploy/event/deployed.json` 및 `event/pr137-release-20261130/`의 complete/verification-complete/browser-verification/space-observation/backup/approved-cleanup과 others-before-app/others-before-worker/others-after-worker 기록을 대조했다. 실제 업무 자료·개인 연락처·키·토큰은 복사하지 않았다. 인프라 채팅에 새 보존 참조·완료와 작업 창 반환을 공유했다.

권한 경합·미저장 원답변·이번 배포·정규화 보존 검사는 완료다. 트리 다음 페이지 포커스/선택 보정은 아직 실제 UI 재현/회귀 전인 비차단 후속이다. 큰 형식/OCR 추가 대조·다중 앱 AI 예약·집계/예산·장기 보존 정책과014 별도 승인은 [현재 할 일](../../99_해야할일.md)을 따른다.

## 이하 통합 준비 당시 기록


## 통합 기준과 승인
사용자가 열린 PR 정리·운영 직접 배포를 지시했다. 기본35f2d0e에는134·135·138이 이미 병합돼 있다. PR137에서 권한 보완과 PR136의 배포 기록을 merge parent로 보존해 통합한다. 원 작성자 브랜치는 수정/폐쇄하지 않는다. 운영은 현재133/3100dbb·DB013이며, 이 기록은 배포 완료를 선행 선언하지 않는다.

## 미저장 입력 실제 RED와 최소 수정
[집중 RED46352366019](https://github.com/P-GISE/GhostManual/actions/runs/46352366019),826c096에서 데스크톱·모바일2개 모두 실패했다. mock AI POST의 도착을 확인한 뒤 응답을 Promise gate로 보류하고 원답변을 편집했다. 응답 재개 후 후속 폼은 표시됐으나 원답변 textarea가 사라져 미저장 값 검사141행이 실패했다. 고정 지연에 의존하거나 테스트 준비 실패를 행동 RED로 취급하지 않았다.

기존 질문 카드 key에서 followup 값만 분리하고, 기존 후속 폼/편집 상태를 keyed FollowupCard로 옮겼다. AI 응답과 후속 저장은 후속 폼만 초기화한다. 원답변 저장에 따른 초기화·공통 busy·읽기 전용·질문/후속 저장·건너뛰기 계약은 유지한다. 새 회귀는 원답변의 미저장 값과 포커스, 후속 폼 등장, 후속 저장/건너뜀 뒤 원답변 보존, 원답변 정상 저장까지 검사한다.

이전 권한 RED46347663394와 sourceInTransaction/workspace_id 보완·DB013/전체 스키마12개씩 회귀는 그대로 유지한다. 새 GREEN·전체 CI 결과는 PR137 최신 head를 따른다. 실제 AI/메일·운영 DB를 사용한 시험이 아니다.

## PR138 검토
병합35f2d0e의 canonical CI46350418348 성공·자동배포 skipped를 확인했다. 변경4개 파일은 트리 UI/CSS/회귀이며 새로운 API/SQL/권한 변경은 없다. 기존 제한 overview와 workspace enter를 재사용하며 독립 검토에서 HIGH/CRITICAL 차단을 찾지 못했다. 다음 업무 페이지에서 포커스 target/선택 fallback을 개선할 항목은 비차단 후속이다. 그 키보드 경합을 실제 브라우저로 재현한 결과라고 주장하지 않는다.

## 배포 조건과 보류
최초 기본 브랜치 push canonical CI의 immutable image만 사용하고 공유 서버 빌드는 하지 않는다. 신규 S3 백업의 실제 invocation·완료 시각·checksum 성공을 묶어 확인한다. 앱은 고정 실행기, worker는 exactCID stop→부재→pin→start·실패 복구를 지킨다. 다른 컨테이너/터널의 root 전용 정규화 baseline·필드별 hash를 단계별 보존하며 기존 fixed entry 경계를 약화하지 않는다. 최소2GiB 공간, 현재/직전/OCR/영수증 보존과 정확 대상별 추가 삭제 승인을 유지한다.

운영 migration014 SQL/backfill·대표 지정은 적용하지 않는다. 후속 질문은 기존012를 사용한다. AI 예산/계정/전송 정책을 임의 변경하지 않는다. 실제 배포·운영 검증 수치는 별도 완료 영수증을 대조해 후속 기록한다.
