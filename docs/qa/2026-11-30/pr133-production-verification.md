# PR133 운영 배포·검증 — 2026-11-30

## 승인·버전·출처
사용자 지시로 PR133을 병합하고 앱·문서 큐 워커를 직접 배포했다. 기본 브랜치 commit은 `3100dbb1b1e504fe53a081145c821e3cdfcfaf61`, 이미지 ID는 `sha256:b2a4b97c5e380b635ceb27aad121ad65373af6e0987016ec67f421f52579308f`다. [최초 기본 브랜치 CI46341372795](https://github.com/P-GISE/GhostManual/actions/runs/46341372795) attempt1 성공과 단일 artifact15342613756·ZIP SHA256·OCI revision/layers를 검증했다. 자동 배포46342957821은 skipped, 자동 배포 설정은 false다.

고정 실행기로 앱을 교체한 뒤 워커 stop→정확 CID 부재→immutable pin 갱신→start 순서를 지켰다. 보호 목록은 검토된 신규 측정 workflow15개 blob만 추가했다. 실행기 재설치·검사 완화·공유 서버 빌드는 없었다. 별도 OCR 추출기와 환경·Compose를 변경하지 않았다. 새 현재/직전 앱은 b2a4b97c/0330d1b6이며 종전31899d6c도 보존했다.

## 백업·DB·공간
새 DB dump의 S3 암호화 업로드·체크섬 응답을 확인했다. 운영 DB는001~013 정확히13개이며 대표 pointer 개수도 전후 동일했다. **migration014 SQL·backfill·대표 지정은 실행하지 않았다.** DB013에서는 대표 이양 미준비 상태와 기존 관리자 정책을 유지한다.

사용자가 승인한 미사용58e9e257(source96913c4) 한 개만 모든 컨테이너·현재/직전 영수증·worker pin·운영 설정에서 미참조를 재검사해 삭제했다. 실제 확보량927,690,752bytes다. ZIP·내부 gzip·target content blob·새 snapshot chain·64MiB 부대 여유·2GiB 하한을 포함한 보수 계획3,750,461,950bytes를 충족한 뒤 적재했다. 현재 앱의 전체 layer prefix가 일치하는 snapshot만 재사용 공제했다.

1초 간격133개 표본의 최소 여유2,880,815,104bytes(약2.68GiB), 검증 종료 시3,272,929,280bytes(약3.05GiB)를 확인했다. 표본 사이 순간의 수치나 이후 여유를 보장하지 않는다. 추가 이미지·백업·복구본 삭제 승인이 아니다.

## 실제 검증과 범위
2026-11-30 12:16 KST에 완료 기록을 남겼다. 합성 계정2개·팀1개와 작은 DOCX/HWPX/PPTX 각1개를 사용하는 서버 내부 API 검사에서79개 assertion이 모두 통과했다. 독립79개 E2E 시나리오라는 뜻은 아니다.

- 로그인200·Secure/HttpOnly/SameSite 쿠키, 팀 생성·전환·옛 owner 토큰401.
- 팀원 업로드202→queue worker 비동기 ready→native snapshot 한글 정확 일치. 내려받은 원본 SHA256도 업로드와 동일, attachment/private-no-store/nosniff 확인.
- 관리자 원문200, 팀원 팀 이름 수정403, 본인 개인 문서함으로 전환 후 팀 원문404.
- overview에 현재 팀과 업로드한3개 업무 ID가 정확히 표시됨. 운영에6개 이상 문서함 fixture를 만들지 않았으며 PR133 rank 경로 동등성은 별도 CI 근거를 따른다.
- 예제 게시·합성 공유 링크 발급·reader 접속, reader 원문403.
- 로그아웃 후 owner/reader 쿠키 모두 폐기, 보관한 두 옛 토큰 각각401.
- 정확한 실행 소유 UUID·구성원·작성자를 확인한 뒤 합성 계정·팀·자료·게시/공유 기록 정리, 잔여0. AI 호출0·실제 메일0.

Aside 기존 로그인 화면에서 /library·/sources/new·/templates HTTP200, /teams→/library 이동과 팀 중심 메뉴를 확인했다. 개인 문서함의 신규 등록은 팀 선택·생성 안내로 유도됐다. 브라우저403/오류 화면은 없었다. 서버 Python 공개 요청403은 브라우저 결과와 구분했다. 파일 업로드 자체는 서버 내부 API 검사이며 브라우저 파일 선택/실제 Office 저장 파일/큰 문서/스캔 OCR·동시 부하·운영 지연 재측정은 이번 결과에 포함하지 않는다.

독립 운영 조회에서 앱·worker의 실제 SHA/image/영수증 일치·running/OOM false, worker UID1000/cap ALL 제거/NNP/RO·192MiB/추가 swap0/CPU25%/Pids64와 실제 worker.slice 하위 Docker scope의 effective BPF를 확인했다. 주소는 localhost/정확 DB IP만 허용한다. 현재 다른 실행 컨테이너10개는 OOM0·unhealthy0이었다. 이번에 능동 네트워크 거부 시험을 다시 실행한 것은 아니다.

## 보존 증명 한계와 다음 배포 전 보강
고정 앱 실행기는 앱 교체 구간의 정규화된 다른 컨테이너 보존 검사를 통과하고 영수증을 발급했다. 워커의 정확한 ID·image·환경 hash·HostConfig·정렬된 mount 비교도 통과했다.

별도 보조 스크립트의 마지막 전체 raw hash 비교는 실패했다. 후속3회 관측에서 raw hash는 변하고 Mounts 정규화 hash는 같았으나, 최초 raw 자료를 보존하지 않아 그 baseline과의 정규화 비교는 재구성할 수 없다. 실패 원인을 Mounts 순서만으로 확정하거나 전체 구간 타 컨테이너 불변이 증명됐다고 기록하지 않는다. 실제 영수증·앱/worker·DB013·공간·전역 fence와 현재 서비스 상태를 재대조한 수동 reconciliation으로 종료하고 원 worker 표지를 별도 보존했다.

박기성의 다음 배포 검사 보강 조건:
1. 변경 전에 root 전용0700 디렉터리/0600 파일에 최소 비교 항목과 정규화 baseline을 함께 저장한다. 원문 환경/키/실제 업무 자료는 보고서·Git·진단 출력에 넣지 않는다.
2. container ID/name·image·설정·환경 hash·mount source/destination/RW·자원 제한을 항목별 비교한다. 순서 없는 Mounts는 Destination으로 정렬하고 transient ExecIDs/health log는 기존 고정 실행기와 같은 범위에서만 제외한다.
3. 순서만 다른 fixture는 통과, image/ID/환경 hash/mount source/RW/제한 변경은 실패하는 격리 회귀를 만든다. 사전 자료 누락은 성공이 아니라 검증 불가로 보고한다.
4. 기존 fixed runner/fingerprint 경계를 유지한다. 이 문서 PR에서 운영 실행기·보호 설정을 다시 변경하거나 배포하지 않는다.

## 근거 위치
운영 root 전용 `/var/lib/ghostmanual-deploy/event/deployed.json`, `event/pr133-20261130/{inspection,approved-cleanup,app-complete,space-observation,reconciliation,complete,verification-complete}.json`, backup.txt 및 smoke-output.jsonl을 대조했다. 비밀 값·사용자 자료·개인 연락처는 이 문서로 복사하지 않았다. 인프라 채팅에 새 보존 참조와 완료·작업 창 반환을 공유했다.
