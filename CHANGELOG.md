# Changelog

## 버전 체계 안내

- **Atria 0.0.x (2026-11-25~)**: 구 Stella 테스트 배포(`v1.0.0-preview.1` ~ `v1.1.0-preview.1`)에서 **Atria**로 리브랜딩하면서 앱 버전을 `0.0.0-atria.1`부터 `0.0.x` 사전 출시 계열로 재시작했습니다.
- **Android `versionCode`**: 기존 설치 앱 위에서 바로 업데이트할 수 있도록 버전 리셋과 무관하게 `2`부터 `22`까지 단조 증가합니다(`applicationId`: `com.stella.notionpreview` 유지).
- **브리지(`bridge-v0.1.0`)**: 앱과 독립적으로 SemVer를 적용합니다.

## [0.0.20] - 2026-11-30 (versionCode 22)

- **AI 채팅 연속 전송 수정**: 답변을 한 번 받은 뒤 다음 메시지를 보낼 수 없던 문제를 고쳤습니다(0.0.18부터 있던 문제). 응답을 받거나 실패하면 진행 중 요청 표시를 지웁니다.

## [0.0.19] - 2026-11-30 (versionCode 21)

- **AI 채팅 요청 해석 구조 변경**: 클라우드·자체 서버 AI를 쓰면 요청을 표현 규칙 대신 AI 도구 호출로 해석합니다(게이트웨이 `/agent`). 문서 만들기·이름 변경·블록 추가·즐겨찾기·이동, 할 일·일정 만들기(여러 날 포함)·완료·이름·날짜·삭제·우선순위·알림, 프로젝트 만들기·상태·연결, 화면 열기를 AI 채팅에서 할 수 있고, 여러 작업은 작업마다 확인 카드가 뜹니다. 조회는 기기에서 하고(AI 제외·공간 권한 유지), 모든 변경은 확인 카드 승인 후에만 실행됩니다.
- **값 검증과 자동 복구**: 날짜·시각은 AI가 고른 근거 구절을 앱이 다시 읽어 확정하고, 애매한 날짜("다음 주", "다음 달 초")는 되묻습니다. 요청에 없는 값·대상, 빠진 시각, 변경 의도가 없는 요청(질문·부정·문서 안 지시)을 막고, 고칠 수 있는 오류는 AI가 다시 고치게 합니다. 평가 69건에서 정확도 58%→90%(Terra), 틀린 작업 카드 25건→2건(`docs/validation/ai-chat-interpretation-eval.md`).
- **사용량**: AI 채팅 요청 1건은 후속 호출이 있어도 1회로 셉니다. 기기 AI만 쓰는 설정은 이전 규칙 해석을 유지하고, 설정 `ai.agent = false`로 이전 방식으로 돌아갈 수 있습니다.
- **AI 채팅 문서 만들기 표현 보완**: "Test문서 만들어줘", "A 문서와 B 문서를 만들어줘"(카드 2장), 제목 없는 문서 요청.

## [0.0.18] - 2026-11-30 (versionCode 20)

- **AI 일정 기간 해석**: AI 채팅에서 "다음 주 전부 시험공부 일정 추가해줘"처럼 한 주 전체를 말하면 그 주 월~일 여러 날 일정으로 만듭니다(이번 주는 오늘부터). 날짜로 바꿀 수 없는 기간 표현이 남은 일정은 오늘로 넣지 않고 날짜를 다시 묻습니다. 승인 카드에 기간을 표시합니다.
- **문서 편집 도구줄**: 별도 도구 화면 대신 키보드 위 한 줄에서 AI 요청, 블록 추가, 종류 변경, 실행 취소/다시 실행, 이동, 복제, 삭제를 옆으로 넘겨 고릅니다. 이동 후에도 입력 위치를 유지하고, 키보드가 열린 상태에서 AI 시트가 화면 밖으로 밀려나던 문제와 도구줄 겹침을 고쳤습니다. 입력 커서와 선택 핸들을 무채색으로 맞췄습니다.
- **Android 릴리스 빌드 재현성**: 기기 모델 모듈의 백업 규칙이 `expo-secure-store` 규칙과 충돌해 깨끗한 prebuild 빌드가 실패하던 문제를 고쳤습니다(모델 폴더는 계속 백업 제외). 릴리스 APK를 Linux CI에서 prebuild부터 새로 빌드하고, 사진·동영상 권한(`READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`)과 무채색 강조색이 최종 APK에 들어갔는지 검사합니다.

## [0.0.17] - 2026-11-29 (versionCode 19)

- **안건 변경 감지, AI 요약 및 AI 채팅 연동**: 전 워크스페이스 프로젝트 안건 변경 감지 엔진(`AgendaNoticeEngine`, `agendaNoticeDiff`, `bridge.isSyncing`), 통합 알림함(`NoticeStore`, `NoticeScreen` 안건 필터), `AgendaCompareScreen` 항목별 체크박스 선택 및 AI 변경 요약(`summarizeAgendaChangesForDevice`), `AiChatScreen` 안건 변경 질문 분기(`askAgendaChangesFromDevice`) 및 출처 열기 시 워크스페이스 전환을 추가했습니다.
- **Stella UI 정합 및 자연스러운 한국어 정리**: `안건 비교`와 `알림` 화면을 모노크롬 아이콘, 언더라인 탭, 헤어라인 행, 균일한 다크 요약 카드(`×` 닫기)로 통일하고 `·`/`/` 기호 표현을 자연스러운 한국어 문구로 정리했습니다.
- **빠른 입력 개선**: 입력 내용이 있을 때만 초안 항목을 표시하도록 수정하고, 메모 제목 입력칸, `전체` 옆 항목 종류(`일정`, `할 일`, `메모`, `파일`) 리스트 선택기 및 우측 `+` 빠른 생성 버튼을 추가했습니다.
- **심층 검수 후속 안정화 및 CI**: `accept_invite` 이메일 일치 검증 마이그레이션(`20261129000200_accept_invite_email_guard.sql`), `BriefingScreen`/`SpaceHomeScreen`/`CameraScreen`/`ProjectListScreen`/`WorkspaceStore`/`NotificationSettingsScreen` 안전성 보완 및 Android prebuild 하드닝 CI 검증을 반영했습니다.

## [0.0.16] - 2026-11-29 (versionCode 18)

- **데이터·동기화·저장소 안정성** Android/iOS(Hermes) 공유 워크스페이스 동기화가 `newId` 누락으로 차단되던 P0 결함 수정, 공유 공간 로컬 사진 업로드(`photos.upload`) 연결, 공유 즐겨찾기 부수 행 자동 동기화 및 지수 백오프 재시도 수정, 회원탈퇴 시 SQLite 삭제 후 초안 재기록(`flushSessionDrafts`)·API 키 잔류 해결, `stella-documents.js` 단일 SQLite 트랜잭션 원자 저장, `trashDocument` 휴지통 부모 우회 승격, `readPreference` 폴백 캐시 오염 방지, `ProjectStore.itemAccessOf` 콜드 캐시 가드, `FileStore` 웹 `getFileHandle` `await` 및 iOS 북마크 참조 수정.
- **보안·인증·릴리즈 하드닝** 네이티브 Supabase 세션을 청크 `expo-secure-store`로 자동 이전(기존 로그인 유지), 로그인 중 딥링크 세션 덮어쓰기 차단, 로그아웃/탈퇴 시 중계 채널·키 정리, `AndroidManifest.xml` `allowBackup="false"` 및 릴리즈 `SYSTEM_ALERT_WINDOW` 제거, 환경변수 기반 릴리즈 키스토어 서명 구조 추가, `doc-extract` Zip Bomb 무압축해제 헤더 스캔, `bridge` ID 토큰 `exp` 검증, `atria-mcp` `ai-excluded` 제안 차단 및 `blocks` 출력 상한 적용, Supabase 보안 하드닝 마이그레이션(`20261129000000_audit_security_hardening.sql`, `20261129000100_disable_fake_billing.sql`) 및 `/ai-gateway/command` 프롬프트 검증 추가.
- **AI·채팅·UI/UX 수정** 블록 프롬프트 인젝션 검증 우회 및 인라인 채팅 승인 TOCTOU 수정, `itemCommands` 달력·연도·숫자 경계·오전/오후 검증 강화, `chatReadTools` 날짜 없는 할 일 `"0월 0일"` 수정, 빠른 입력 `[전체/일정/할 일/메모/파일]` 필터 및 파일-프로젝트 `"[object Object]"` 오염·중복 업로드 수정, `TaskEditScreen` `projectId` 누락 및 `DatePickerModal` 키보드 클리핑/애니메이션 복구, `Icon.js` `arrowUp↔stop` SVG 재사용 깨짐 해결, `BlockEditor` 닫힘 중 크래시·`CalendarSheet` 숨김 `BackHandler`·`ChatPanels` 내부 탭 닫힘·320px 오버플로·VIEWER 권한 가드 수정.
- **빌드·회귀 테스트** `tsconfig.json` `exclude` 추가로 `tsc --noEmit` OOM 해소(오류 0건), 신규 통합 회귀 테스트 14건(`final-audit-regressions.test.mjs`) 추가(전체 352/352 통과).

## [0.0.15] - 2026-11-29 (versionCode 17)

- **캘린더·날짜 선택** 연도(1900~2100)·월(1~12월 무한 순환) 2열 네이티브 드라이버 스크롤 휠(`YearMonthWheel`) 바텀 시트를 추가하고 앱의 Stella/Notion 무채색 디자인 토큰(`4~6px` 모서리, `44px` 버튼, 표면 리프트 선택 바)으로 통일했습니다.
- **UI/UX·안정성 정밀 개선** 프로젝트·할 일·문서·파일·설정·AI 요청 전반의 54개 화면/컴포넌트에서 중복 테두리·구분선, 터치 영역(`44dp`), 키보드/Safe Area 겹침, 에러/빈 상태 안내, 메모리·상태 복구 경로를 정비했습니다.
- **빠른 입력·프로젝트 패널** 빈 프로젝트 패널 유지 및 상단 `+` 버튼 추가, 패널 밖으로 드래그 시 프로젝트 연결 해제, 드래그 취소 시 잔류하던 흰 테두리 제거.
- **AI 요청·홈/더보기 정리** AI 채팅 명령 및 문서 제안 인라인 승인 지원, 홈 개요·프로젝트 추가·더보기 메뉴·검토 진입점 중복 정리.

## [0.0.14] - 2026-11-28 (versionCode 16)

- **보안** Android 전역 `usesCleartextTraffic="true"`를 제거하고 `network_security_config.xml`로 HTTPS를 기본 강제(`localhost`, `127.0.0.1`, `10.0.2.2`, `.local`, `.lan`, `.home.arpa`만 예외 허용).
- **CI** `integration.yml`에서 `bridge-relay.test.mjs`가 `@noble/ciphers`를 찾지 못해 실패하던 문제 수정.
- **AI 채팅** 자연어 할 일·일정 파서 어순·시간·요일·단축 완료 표현 지원 확대 및 미매칭 요청의 `ai-gateway` LLM 액션 초안 폴백 연결.
- **리팩터링** `AiChatScreen.js`의 초안 카드·말풍선·시트 패널·채팅 액션 핸들러 모듈 분리.

## [0.0.13] - 2026-11-28 (versionCode 15)

- **추가** AI 채팅에서 문서 생성·블록 편집, 할 일·일정 수정·삭제, 프로젝트 연결·해제, 마감 프로젝트 미완료 업무 문서 초안(복합 요청)을 검토·승인 후 기존 저장 경로로 반영.
- **추가** 자연어 의미 검색 진입 경로 및 외부 AI 연동용 로컬 MCP 도구(`tools/atria-mcp.mjs`) 실시간 SQLite 조회 모드.
- **개선** 동일 제목 문서 구분 표시(최근 문서·문서 목록·검색에서 중복 제목에만 수정 시각/발췌 표시), 하단 통합 `SearchDock`에 일정·할 일·프로젝트·파일 검색 추가 및 홈 상단 중복 검색 버튼 제거.
- **수정** AI 제안·검토 화면 UI 통일, 명령 검토 후 채팅 복귀 시 대화 유지, 할 일/프로젝트 입력 검증 오류를 키보드 위 제목 입력칸 바로 아래로 이동, 검색→AI 질문 전달 및 빠른 입력 화면 정리.

## [0.0.12] - 2026-11-28 (versionCode 14)

- **추가** AI 채팅 문서 제목 즉시 검색 및 다른 표기 제목 후보 검증, 프로젝트·파일 이름 및 작성일·수정일 조건 검색 지원.
- **수정** 연필 메뉴의 캘린더 진입 수정, 이전 첨부 파일이 새 질문의 앱 기록 검색을 막던 문제 수정, 문서 열기 요청이 프로젝트 생성으로 오인되던 문제 수정.

## [0.0.11] - 2026-11-28 (versionCode 13)

- **개선** 프로젝트·할 일 연결 드래그/높이 조절 및 녹음 저장 UX 정리.

## [0.0.10] - 2026-11-27 (versionCode 12)

- **개선** 일정·캘린더·설정 및 선택 시트 UI 통일, 자연어 문서 생성 요청 인식 보강.

## [0.0.1 ~ 0.0.9] - 2026-11-25 ~ 2026-11-27 (versionCode 3 ~ 11)

- Atria 리브랜딩(`v0.0.0-atria.1`) 이후 홈·업무·문서·파일·공유 공간 동기화·블록 편집기·바텀 시트·AI 게이트웨이 기능 통합 및 실기기 검증 사전 출시.

---

## 이전 Stella 테스트 배포 (리브랜딩 전)

### [1.1.0-preview.1] - 2026-11-24 (versionCode 2)

- **추가** AI 게이트웨이(온디바이스 Gemma 4 E2B, 로컬 LLM, 클라우드 AI, OpenAI/Anthropic), 문서 블록 길게 누르기 AI 요청, Android Q5 압축 실행 설정.
- **변경·제거** AI 연결 탭을 연결 설정 전용으로 개편.
- **수정** 웹 설정 테이블 재열기, 블록 번호 대조 및 요청 문자열 전달 수정.

### [bridge 0.1.0] - 2026-11-24

- 브리지 첫 배포. Windows 독립 실행 파일 `stella-bridge.exe`와 Node.js 20 이상용 npm 패키지(`.tgz`) 제공 ([bridge/README.md](bridge/README.md)).

### 초기 미리보기

- `v1.0.0-guest.2` — `355ecc0` UI를 복원한 로그인 없는 테스트 APK.
- `v1.0.0-guest.1` — 로그인 없는 Android 테스트 버전.
- `v1.0.0-preview.1` — 첫 Android 미리보기.
