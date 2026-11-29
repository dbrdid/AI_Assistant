# Atria 최종 검수 진행 기록

이어받는 에이전트는 이 파일만 먼저 읽는다. 각 항목은 PASS / FAIL / BLOCKED / NOT TESTED.

## 0. 기준

- 대상: 작업본 `.claude/worktrees/block-renderer-registry` (HEAD `757d879` = origin/main = 태그 v0.0.17) + 미커밋 변경 6파일(필기 표시, 키보드 도구줄, AI 시트 위치, 커서 색).
- 기기: Galaxy S22 `R3CT40VQS8X`, 설치본 `com.stella.notionpreview` 0.0.17(19). 운영 계정으로 로그인된 사용자 기기이므로 기기 테스트는 테스트 문서(`InkSaveQA017`, `REA-*`)와 읽기 위주로 한다. 운영 DB 파괴적 테스트 금지.
- 메인 체크아웃(`stella-ui-ai-integration`, 브랜치 SJW1212/stella-ui-ai-integration, 355ecc0)은 오래된 기준이라 검수 대상 아님.

## 1. 이전 작업 복구 (2026-11-29)

| 항목 | 결과 | 근거 |
|---|---|---|
| origin/main, 태그, 릴리스 일치 | PASS | origin/main = v0.0.17 = 757d879, Release "Atria v0.0.17" 사전 출시, APK SHA-256이 SHA256SUMS와 일치, versionName 0.0.17 / versionCode 19 |
| 태그 커밋 CI | PASS | Integration contract checks, Cloud API checks 성공(run 46253809481, 46253809479) |
| 미커밋 변경 | 확인 | MemoCard.js(필기 미리보기 export), DocumentEditor.js(필기 표시·키보드 도구줄), BlockEditor.js(도구줄 API·이동 후 포커스), BlockAiSheet.js(Android 키보드 이중 오프셋 수정), LocalModelScreen.js·theme.js(커서 색) |
| 설치본 = 릴리스? | 다름(의도) | 설치본은 릴리스 APK에 위 미커밋 JS 번들을 넣은 QA 빌드(`dist/toolbar-fix-device`), 같은 디버그 서명 |

## 2. 자동 검사 (작업본, 2026-11-29)

| 명령 | 결과 |
|---|---|
| `npm run test:local` | PASS 94/94 |
| `npm run test:ai` | PASS 23/23 |
| `npm run test:integration` | PASS 260/260 |
| `backend/cloud: npm test` | PASS 28/28 |
| `npx tsc --noEmit -p frontend/Frontend_UI` | PASS |
| `npx expo export --platform web --platform android` | PASS |
| `npx expo-doctor` | FAIL 19/20 (패키지 버전이 SDK 권장과 다름) → P3 |
| `npm audit --omit=dev` | moderate 3 (minimatch, @expo/fingerprint: 빌드 도구) → P3 |
| Lint | NOT TESTED (lint 스크립트 없음) |
| E2E | NOT TESTED (E2E 도구 없음, 기기 수동 검수로 대체) |
| Release Gradle 빌드 | NOT TESTED (이번 세션, CI 사전 빌드 검증은 PASS) |

## 3. 보안 (정적)

| 항목 | 결과 | 근거 |
|---|---|---|
| 추적 파일의 실제 비밀 키 | PASS | sk-/sk-ant-/AIza/개인키/JWT 패턴 0건, .env는 example만 |
| 앱 번들 비밀 키 | PASS | 설치본 번들에 키·토큰 패턴 없음, 운영 Supabase URL과 공개 anon 키만 |
| Supabase RLS | PASS(정적) | 마이그레이션의 공개 테이블 41개 모두 enable row level security |
| debuggable / allowBackup | PASS | 둘 다 false |
| 외부 노출 컴포넌트 | PASS | MainActivity(런처, 딥링크 ai-assistant-planner), FCM·ProfileInstaller 수신기만 |

## 4. 성능 (S22 실측)

| 항목 | 값 |
|---|---|
| 콜드 스타트 `am start -W` TotalTime | 230 / 154 / 154 ms (첫 프레임 기준, JS 준비 시간 아님) |
| 메모리 | TOTAL PSS 약 152 MB, RSS 약 222 MB (홈 화면) |
| APK 크기 | 143 MB, 이 중 llama 엔진 변형 7종 약 90 MB, Hexagon/OpenCL 라이브러리 약 22 MB(설정상 꺼짐) |

## 5. 기기 기능 검수 (S22, 2026-11-29 21:45~22:00)

| 항목 | 결과 | 근거 |
|---|---|---|
| 전체 탭·하위 탭 진입(홈 오늘/개요/빠른 입력, 업무 캘린더/할 일, 문서 목록/파일 보관함, 프로젝트) | PASS | 강제 종료·오류 로그 없음, 스크린샷 `scratchpad/kb/au-all.png` |
| 키보드 위 블록 도구줄(추가, 형식 변경, 가로 스크롤, 위/아래 이동, 삭제, 되돌리기) | PASS | QA 빌드, 테스트 문서 InkSaveQA017 |
| 키보드 위에서 블록 AI 시트 열기 | PASS(수정 후) | 수정 전 시트가 화면 위로 밀림(P1, 수정함) |
| 휴지통 → 복구 → 목록 반영 → 재시작 후 유지 | PASS | InkSaveQA017 |
| 입력 후 백그라운드 → 복귀 → 강제 종료 → 재실행 시 입력 유지 | PASS | 'BGtest' 유지 |
| 테스트 문서 4개가 21:43~21:49 사이 휴지통으로 이동 | 확인 필요 | 삭제 날짜만 표시. 그 사이 이 세션은 앱 재시작·탭 순회만 함. 다른 기기/웹 삭제가 재시작 때 동기화된 것으로 추정(정상 동작일 가능성). 운영 서버 기록은 조회하지 않음 |
| 로그인·회원가입·로그아웃·세션 | NOT TESTED | 운영 계정 로그인 상태 유지 필요 |
| 여러 기기 동시 수정·오프라인·재연결 동기화 | NOT TESTED | 두 번째 기기 없음, 운영 DB 보호 |
| AI 실제 응답·앱 작업 실행·권한 | NOT TESTED | 기기 모델 미설치(모델 필요), 클라우드 AI는 운영 이용량 사용 |
| 사진·파일 첨부 | NOT TESTED | 시스템 파일 선택 창에 사용자 개인 파일이 노출되어 중단 |
| 알림·딥링크 | NOT TESTED | |
| 320/390px 웹 | NOT TESTED(이번 회차) | Codex 기록에는 통과로 적혀 있으나 이번 세션에서 재확인 못 함 |
| 신규 설치·0.0.16에서 업데이트 | NOT TESTED | 사용자 기기 데이터 보호, 별도 기기 필요 |

## 6. 발견 사항

| 등급 | 내용 | 상태 |
|---|---|---|
| P1 | 키보드가 올라온 상태에서 블록 AI 시트를 열면 시트가 화면 위로 밀려 보이지 않음. 원인: 문서 화면 KeyboardAvoidingView가 Android에서 `height`로 줄어드는데 `BlockAiSheet`가 키보드 높이를 다시 더함 | 수정·기기 확인(BlockAiSheet.js) |
| P2 | 키보드 도구줄과 AI 시트 하단 겹침 | 수정(시트 열린 동안 도구줄 숨김) |
| P2 | 내 서버 http는 localhost·.local·.lan만 허용하는데 `atria-bridge`는 `http://192.168.x.x` 연결 문자열을 출력. 같은 네트워크 직접 연결은 항상 막히고 중계(relay) 연결로만 동작 | 미수정: 브리지가 `<호스트>.local` 안내 또는 앱 오류 문구 보강 필요 |
| P2 | app.config의 `READ_MEDIA_IMAGES`/`READ_MEDIA_VIDEO`가 최종 매니페스트에 없음(선택 사진 권한만). Android 13+ 사진 보관함 불러오기 범위 제한 가능 | 미수정·기기 미검증 |
| P3 | `llama.rn` `enableOpenCLAndHexagon:false`인데 Hexagon/OpenCL 라이브러리 약 22 MB 포함 | 미수정 |
| P3 | expo-doctor 패키지 버전 불일치, npm audit moderate 3(빌드 도구) | 미수정 |
| P3 | 앱 아이콘 배경 흰색(#ffffff), 딥링크 스킴이 예전 이름 `ai-assistant-planner` | 미수정 |
| P3 | 편집기 입력란 Android 기본 청록 커서·손잡이 | JS로 편집기·AI 입력란 수정, 나머지는 정식 prebuild 빌드에서 `with-neutral-accent` 반영 필요 |
| P3 | 휴지통 선택 모드에서 '영구 삭제' 버튼이 복구 옆에 상시 노출(확인 문구는 있음) | 미수정 |

## 7. 판정 (2026-11-29 22:00)

NOT READY. P0는 발견되지 않았고 발견한 P1은 수정했지만, 인증·다기기 동기화·오프라인·AI 실행·첨부·신규 설치/업데이트·Release Gradle 빌드가 NOT TESTED라 완료 기준(15장)을 충족하지 못함.

다음 에이전트: 6장 P2 두 건(브리지 연결 문자열, 미디어 권한) 수정 → 테스트 계정(스테이징 `dklcbitfexkolspauauc`, tests/sync-verify)으로 동기화·인증 검증 → 별도 기기 또는 에뮬레이터로 신규 설치·0.0.16→0.0.17 업데이트 → prebuild 포함 Release 빌드.

## 8. 1번 작업: prebuild·Release 빌드·미디어 권한 (2026-11-29 23:40)

| 항목 | 결과 | 근거 |
|---|---|---|
| Windows에서 `npx expo prebuild --platform android` | BLOCKED | `@expo/config-plugins` 58.0.13의 `withPackageRefactor`에서 무한 대기. `getCurrentPackageForProjectFile`이 `path.join`으로 만든 Windows 절대 경로(백슬래시)를 tinyglobby `globSync` 패턴으로 넘김 → 백슬래시가 이스케이프로 해석되어 끝나지 않음. 재현: `node %TEMP%/g2.cjs`(20초 초과). CPU만 사용하며 30분 넘게 진행 없음. Linux CI에서는 정상 |
| Release Gradle 빌드 | BLOCKED | prebuild 불가. WSL 없음 |
| 미디어 권한 누락 원인 | 원인 추정 | node_modules 라이브러리 매니페스트와 설정 플러그인 중 READ_MEDIA_IMAGES/VIDEO를 제거하는 곳 없음, `expo-media-library` 플러그인은 오히려 추가. 설치본 styles.xml에 `with-neutral-accent`의 colorAccent도 없음 → 릴리스 APK가 최신 app.json 플러그인이 반영되지 않은 예전 android 프로젝트로 빌드된 것으로 판단(Windows에서 prebuild가 끝나지 않기 때문) |

등급 상향: **P1** — 릴리스 APK의 네이티브 설정(권한, 강조색 등)이 저장소 설정과 다를 수 있음. 해결: 릴리스 APK를 Linux(CI 또는 WSL)에서 prebuild 후 빌드. 대안: Windows 로컬은 경로를 슬래시로 바꾸는 Expo 패치(패키지 업데이트 확인 필요).

작업 중 정리: 메모리 부족·대기로 남은 prebuild node 프로세스 6개 종료. 중단된 prebuild가 바꾼 package.json 스크립트 2줄 원복. `frontend/Frontend_UI/android`(git 제외 폴더)는 중간 상태로 재생성되어 있음 — 다음 빌드 전 Linux에서 다시 prebuild 필요.

## 9. CI Release 빌드 (PR #11, 2026-11-30)

- 첫 실행(run 46273108964): clean prebuild·하드닝 검사 PASS, `assembleRelease` FAIL — `processReleaseMainManifest` 병합 충돌. `stella-model-device` 모듈 매니페스트가 `application@fullBackupContent`/`dataExtractionRules`를 지정해 `expo-secure-store` 규칙과 충돌.
- 판정: **P0(릴리스 재현성)** — 저장소 코드로는 출시 APK를 새로 빌드할 수 없음. v0.0.17 APK는 충돌 이전의 오래된 native 프로젝트로 빌드된 것(앞 8장 가설 확인).
- 수정(커밋 b386d5c, 브랜치 ci/android-release-build): 모듈 매니페스트의 백업 속성과 규칙 파일 2개 제거. secure-store 규칙은 sharedpref만 include하므로 `filesDir/qwen35` 모델은 클라우드 백업·기기 간 이전 모두에서 계속 제외(결정12 유지). 테스트 '결정12'를 실제 보장(모듈 속성 없음, secure-store 백업 설정 유지, allowBackup=false)으로 교체. integration 260/260.
- 다음: 브랜치 push 후 PR #11 재실행 결과 확인 → APK 권한(READ_MEDIA_*)·colorAccent 확인 → S22 설치 검증.
- 재실행(run 46274882069): **PASS** — clean prebuild, 하드닝 검사, `assembleRelease` 17분 52초, 최종 APK에 READ_MEDIA_IMAGES/VIDEO/VISUAL_USER_SELECTED 포함, AppTheme colorAccent·colorControlActivated = #d9d9d6, 서명 SHA-256 fac61745…(기기 설치본과 동일), allowBackup=false, secure-store 백업 규칙 적용. Hexagon/OpenCL 라이브러리 7개는 여전히 포함(P3 유지).
- S22: CI APK의 native + 작업본 JS 번들(`dist/ci-native-qa/Atria-ci-native-QA.apk`)을 업데이트 설치. 데이터 유지(InkSaveQA017), 콜드 스타트 387 ms(첫 실행), 강제 종료 없음, 기기에 READ_MEDIA_IMAGES/VIDEO 권한 선언 확인, 일반 입력란(문서 검색) 커서가 무채색으로 표시.
- 남은 일: PR #11 병합 여부(사용자 결정), 2단계(브리지 .local), 3단계(스테이징 동기화·인증), 사진 불러오기 실제 동작(권한 요청 흐름) 기기 확인.

## 10. AI 일정 기간 해석 결함 (2026-11-30)

- 증상: AI 채팅 "다음주 전부 시험공부 일정 추가해줘" → 제목 '다음주 전부 시험공부', 날짜 오늘인 일정 생성. 원인: `taskChatIntent.parseTaskAction`이 해석하지 못한 기간 표현을 제목에 남기고 날짜를 오늘로 기본 설정. **P1**.
- 수정: "이번/다음/다다음 주 + 전부·내내·동안·전체·매일" → 여러 날 일정(월~일, 이번 주는 오늘부터). 해석 못한 기간 표현이 남은 일정은 날짜를 되물음. 할 일은 여러 날 불가라 되물음. 승인 카드에 기간 표시.
- 검증: task-actions 테스트 케이스 6개 추가, integration 260/260 PASS. S22에 새 번들 설치 후 실행·AI 채팅 화면 열림·JS 오류 없음 PASS. 한글 입력이 adb로 불가해 기기에서 해당 문장 입력은 **NOT TESTED**(사용자 확인 필요).
- 0.0.18(versionCode 20)로 올려 PR #11 브랜치에 포함.
