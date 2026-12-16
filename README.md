# 세이브타임 (SaveTime)

119 구급대원이 환자를 받을 응급실을 **실시간으로 요청·확정**하고, 병원은 웹에서 바로 승인·거절하는 시스템 (졸업 프로젝트)

| 파트 | 기술 | 담당 | 폴더 |
|---|---|---|---|
| 구급대원 백엔드 · 서버 · PM | Node.js 24 / Express 5 · PostgreSQL 16 · Socket.IO 4 | 백강욱 | `server/` |
| 구급대원 앱 프론트 | React Native (Android + iOS) | 진아 | `app/` |
| 병원 웹 + 관리자 웹 | Next.js 16 | 승언 | `web/` |
| 공통 타입 | TypeScript | 모두 | `shared/` |

## 사용 방법 (배포판)
배포된 서비스를 직접 써 보려면 **[docs/사용방법.md](docs/사용방법.md)** 를 보세요. 병원 웹·관리자 웹 주소, 구급대원 앱(APK) 설치, 사용 순서가 있어요. 계정 비밀번호와 병원 라이선스 키는 담당자(백강욱)에게 요청해 주세요.

- 병원 웹: https://158-247-237-227.sslip.io/hospital
- 관리자 웹: https://64-176-239-86.sslip.io/admin
- 구급대원 앱(안드로이드 APK): [Release v1.0.0](https://github.com/bko0529/Savetime/releases/tag/v1.0.0)

## 발표 자료
`docs/발표자료/` 에 발표·시연 자료를 모아 두었어요. pptx·hwp 는 GitHub 에서 미리보기가 안 되니 내려받아 열어 주세요.

| 구분 | 파일 |
|---|---|
| 최종 발표 | [세이브타임 최종 프로젝트 발표.pptx](<docs/발표자료/발표/세이브타임 최종 프로젝트 발표.pptx>) · [세이브타임 발표 (2026-12-06).pptx](<docs/발표자료/발표/세이브타임 발표 (2026-12-06).pptx>) |
| 경진대회 | [2026 선문대학교 캡스톤디자인 경진대회 판넬.pptx](<docs/발표자료/발표/2026 선문대학교 캡스톤디자인 경진대회 판넬.pptx>) · [발표 초안 ver1.pptx](<docs/발표자료/발표/발표 초안 ver1.pptx>) |
| 시연 영상 | [구급대원앱.mp4](<docs/발표자료/시연영상/구급대원앱.mp4>) · [병원웹.mp4](<docs/발표자료/시연영상/병원웹.mp4>) · [관리자웹.mp4](<docs/발표자료/시연영상/관리자웹.mp4>) |
| 디자인 | [세이브타임_UXUI(구급대원용).pdf](<docs/발표자료/디자인/세이브타임_UXUI(구급대원용).pdf>) |
| 신청서·보고서 | [기업연계 프로젝트 계획서](<docs/발표자료/신청서·보고서/2026-2 기업연계 프로젝트 계획서.hwp>) · [결과보고서](<docs/발표자료/신청서·보고서/2026-2 기업연계 프로젝트 결과보고서.hwp>) · [CLEVERON 우수사례 공모 신청서 (hwp)](<docs/발표자료/신청서·보고서/2026 CLEVERON 우수사례 공모 신청서.hwp>) · [(pptx)](<docs/발표자료/신청서·보고서/2026 CLEVERON 우수사례 공모 신청서.pptx>) |
| 사진 | [2026-12-16 사진.jpeg](<docs/발표자료/사진/2026-12-16 사진.jpeg>) |

## 폴더 구조
```
savetime/
├─ docs/개발준비.md         개발 시작 가이드 (처음 받으면 여기부터)
├─ docs/기술정의서.md        쓰는 기술·버전·이유 (v0.8)
├─ docs/요구사항분석서.xlsx   요구사항 원장 (v1.4.2, 버전은 표지 탭에서 확인)
├─ docs/design-v0.2/        설계 문서
│   ├─ 1_상태전이표.md        이송 건 6개 상태 · 병원 요청 9개 상태
│   ├─ 2_DB설계_설명.md       테이블 42개 설명
│   ├─ 3_실시간통신설계.md     Socket.IO 이벤트 · 타이머
│   ├─ 4_API명세.md          API 88개 요약 · 오류 코드
│   └─ openapi.yaml          API 전체 명세 (editor.swagger.io 에 붙여 넣으면 보기 좋음)
├─ server/
│   ├─ src/domain/stateMachine.ts       상태 전이 (서버에 그대로 사용)
│   ├─ src/domain/stateMachine.test.ts  테스트 31개
│   ├─ db/schema.sql                    DB 생성 SQL (PostgreSQL 16)
│   └─ .env.example                     환경 변수 예시
├─ docker-compose.yml       로컬 PostgreSQL 16 + Redis 7
├─ shared/events.ts         서버·앱·웹이 같이 쓰는 실시간 이벤트 타입
├─ app/                     구급대원 앱 (예정)
├─ web/                     병원·관리자 웹 (예정)
└─ tools/crosscheck.py      설계 문서끼리 안 맞는 곳 자동 점검
```

## 처음 받는 법
```bash
git clone https://github.com/bko0529/savetime.git
cd savetime
```

## 로컬 DB·Redis 켜기
```bash
docker compose up -d
cp server/.env.example server/.env
npm install                     # 저장소 맨 위에서
npm run migrate                 # 테이블 생성 (마이그레이션 순서대로)
```

`server/.env`의 `JWT_SECRET`은 비어 있으면 서버가 켜지지 않아요. 아래 명령은 무작위 값을 화면에 보이지 않게 넣어요.
```bash
cd server && printf 'JWT_SECRET=%s\n' "$(openssl rand -base64 32)" >> .env
```

## 앱에서 로그인 시험하기 (개발용 계정)
가입·승인 기능(S5) 전까지 쓰는 계정이에요. 운영 환경에서는 실행되지 않아요.
```bash
cd server
npm run account:dev -- dev1     # 비밀번호를 무작위로 만들어 한 번만 보여 줘요
```

## 테스트 돌려 보기 (서버)
```bash
cd server
npm test          # DB·Redis를 켜 둔 상태로. 상태 전이 31개 + 서버 뼈대 10개 + 마이그레이션 4개 + 주기 작업 4개 + 수집기 48개 + 병원 상세 6개 + 로그인 15개 + 로그아웃·이송 취소 9개 + 추천 13개 + 예상 이동시간 7개 + 주소→좌표 7개
```

## 설계 점검
```bash
pip install pyyaml
python tools/crosscheck.py   # 상태·DB·실시간·API 34개 항목 대조
```

## 꼭 지킬 규칙
1. **API 키·비밀번호는 `.env`에만** 넣어요. `.env`는 커밋 금지 (`.gitignore`에 들어 있음). 새 키가 생기면 `.env.example`에 이름만 추가해요.
2. **환자 이름·주민번호·전화번호는 어디에도 저장하지 않아요.** 실시간 이벤트에도 환자 정보는 넣지 않아요.
3. **병원 웹에는 요청한 구급대 소속을 보여주지 않아요.**
4. 상태를 바꾸는 코드는 반드시 `stateMachine.ts`의 함수를 거쳐요. 표에 없는 전이는 전부 거부돼요.
5. `main`에 바로 올리지 말고 브랜치를 만들어 PR로 합쳐요. 브랜치 이름·커밋·PR 규칙은 `docs/개발준비.md` 4장.
