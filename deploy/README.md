# 배포 (S7·S8, 기술정의서 7장)

2026-11-09 결정: **앱 서버 1대 + 관리자 서버 1대 + 데이터 서버 1대**. 로드밸런서는 쓰지 않는다.
2026-11-29 결정: 클라우드는 **Vultr 서울**(가입 크레딧 250달러, 30일). 예전 Lightsail 안내는 이 문서에서 Vultr 로 바꿨다.

```
 구급대원 앱(휴대폰) ────┐
 병원 PC 브라우저 ───────┼─▶ [앱 서버]  Caddy(HTTPS) ─┬─ /api·/socket.io·/health → server (APP_ROLE=main)
                         │                              └─ 나머지                    → web    (APP_ROLE=hospital)
 관리자 (허용 IP만) ─────┴─▶ [관리자 서버] Caddy(HTTPS·IP 제한) ─┬─ /api → server (APP_ROLE=admin, 보내기 전용 실시간)
                                                                 └─ 나머지 → web (APP_ROLE=admin)
            두 서버 ──(사설 IP)──▶ [데이터 서버] PostgreSQL 16 · Redis 7
```

| 폴더 | 서버 | 들어 있는 것 |
|---|---|---|
| `deploy/data/` | 데이터 서버 | PostgreSQL·Redis·매일 DB 백업. 사설 IP 에만 포트를 연다 |
| `deploy/app/` | 앱 서버 | Caddy + 서버(main) + 병원 웹. 주기 작업·타이머·실시간 연결은 여기서만 |
| `deploy/admin/` | 관리자 서버 | Caddy(허용 IP) + 서버(admin) + 관리자 웹 |

## 관리자 서버가 하는 일과 안 하는 일 (T-11)
- 관리자 API(`/api/v1/admin/*`)는 **관리자 서버에서만** 켜진다. 앱 서버에서는 404 (개발 모드 `NODE_ENV=development` 에서만 앱 서버에도 켬).
- 접속 IP 를 **두 번** 막는다: Caddy(`CADDY_ALLOWED_IPS`) + 서버(`ADMIN_ALLOWED_IPS`, 403 `IP_NOT_ALLOWED`). 운영 관리자 서버는 `ADMIN_ALLOWED_IPS` 가 비어 있으면 아예 켜지지 않는다.
- 시연처럼 장소마다 IP 가 바뀔 때는 **모두 허용**으로 열 수 있다: `CADDY_ALLOWED_IPS=0.0.0.0/0 ::/0`, `ADMIN_ALLOWED_IPS=*`. 이때는 비밀번호 + OTP 만 관리자 화면을 지킨다. 실제 운영으로 바꾸면 다시 IP 를 좁힌다
- 실시간은 **보내기 전용**: 앱·병원 웹 연결을 받지 않고, 대원 정지·PC 해제·가입 결과를 Redis 를 거쳐 앱 서버에 붙은 연결로 보낸다. 2분 타이머 같은 작업은 돌리지 않는다.
- 그래서 두 서버의 `JWT_SECRET`·`REDIS_URL` 은 같아야 한다.

## 채울 값 체크리스트 (실제 값은 서버의 파일에만, 여기·채팅에 적지 않는다)
| 서버 | 파일 | 채울 것 | 메모 |
|---|---|---|---|
| 데이터 | `deploy/data/.env` | `PRIVATE_IP` | 데이터 서버 **사설** IP |
| | | `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | `openssl rand -hex 16` |
| 앱 | `deploy/app/.env` | `APP_DOMAIN` | 예: `savetime.example.kr` (DNS 가 이 서버 고정 IP 를 가리킨 뒤 켜야 인증서가 나온다) |
| | `deploy/app/server.env` | `DATABASE_URL`, `REDIS_URL` | 위 비밀번호 + 데이터 서버 사설 IP |
| | | `JWT_SECRET` | `openssl rand -base64 32`. **관리자 서버와 같은 값** |
| | | `ALLOWED_ORIGINS` | `https://앱 도메인,https://admin.앱 도메인` |
| | | `APP_ORIGINS` | **비워 둔다**. 구급대원 앱이 휴대폰 앱이라 브라우저 출처가 없다 |
| | | `PUBLIC_DATA_API_KEY`, `KAKAO_REST_API_KEY`, `FIREBASE_SERVICE_ACCOUNT_BASE64` | 운영 키. Firebase 는 서비스 계정 JSON 을 `base64 -i 파일.json \| tr -d '\n'` 한 줄로 |
| | | `S3_*`, `PHOTO_ENC_KEY` | 가입 사진 저장. 비우면 가입 신청이 503 |
| | | `AI_API_KEY`, `AI_MODEL` | AI 일지 정리. 시연 전 관리자 화면에서 `journal_ai` 켜기 |
| | | `ADMIN_ALLOWED_IPS` | **비워 둔다** (앱 서버) |
| 관리자 | `deploy/admin/.env` | `ADMIN_DOMAIN` | `admin.앱 도메인` |
| | | `CADDY_ALLOWED_IPS` | 관리자 접속 IP. 띄어쓰기로 여러 개, CIDR(`1.2.3.0/24`)도 됨. 모두 허용은 `0.0.0.0/0 ::/0` |
| | `deploy/admin/server.env` | 앱 서버 `server.env` 를 복사한 뒤 `ADMIN_ALLOWED_IPS` | 쉼표로 여러 개. **서버 쪽은 CIDR 을 모르고 정확한 IP 만** 받는다. 모두 허용은 `*` |

- `server.env` 에서 **빈 값 뒤에 설명(`키=   # 설명`)을 붙이지 않는다.** docker compose 는 그 설명 글을 값으로 읽는다(배포 리허설에서 발견). 서버는 `#`로 시작하는 값이 있으면 이름을 알려 주고 켜지지 않는다
- 서버 로그의 `…가 없어 …` 경고(level 40)는 비워 둔 키 목록이다. 켜자마자 `docker compose logs server` 로 확인한다

## 처음 한 번 (강욱) — Vultr 서울
비용: 아래 3대 합쳐 월 약 48달러 + 자동 백업. **가입 크레딧(250달러)은 가입 후 30일에 사라지고**, 그 뒤로는 카드로 나간다 →
발표가 끝나면 서버를 지우거나(데이터 백업 먼저) 계속 쓸지 정한다.

1. **사설망(VPC) 만들기**: Network → VPC Networks → Add → 위치 **Seoul**. 세 서버를 모두 이 VPC 에 붙인다
2. **서버 3대 만들기**: Compute → Deploy → Shared CPU(Cloud Compute) → 위치 **Seoul** → 이미지 **Ubuntu 24.04 x64**
   | 서버 | 사양 | 메모 |
   |---|---|---|
   | 앱 (`savetime-app`) | 2 vCPU · 4GB | 서버 + 병원 웹 이미지를 여기서 빌드해서 4GB |
   | 관리자 (`savetime-admin`) | 1 vCPU · 2GB | 관리자 웹 빌드 |
   | 데이터 (`savetime-data`) | 1 vCPU · 2GB | **Automatic Backups 켜기**(QUR-010) |
   - 만들 때 'VPC Network' 에서 1번 VPC 를 고르고, SSH 키를 넣는다(맥: `cat ~/.ssh/id_ed25519.pub`, 없으면 `ssh-keygen -t ed25519`)
3. **방화벽(Firewall Group)** 2개 만들어 붙이기
   - `web`(앱·관리자): TCP 80 · 443 모두 허용, TCP 22 는 **내 IP 만**
   - `data`(데이터): TCP 5432 · 6379 는 **VPC 대역(예 10.x.x.x/20)만**, TCP 22 는 내 IP 만. 인터넷에는 열지 않는다
4. **도메인**: 무료면 [DuckDNS](https://www.duckdns.org) 에서 이름 2개(예 `savetime-app`, `savetime-admin`)를 만들어 각각 앱·관리자 서버 공인 IP 를 넣는다.
   https 인증서는 Caddy 가 자동으로 받는다(80 이 열려 있고 DNS 가 맞아야 함)
   - 이 문서의 '앱 도메인'·'admin.앱 도메인'은 DuckDNS 를 쓰면 `savetime-app.duckdns.org`·`savetime-admin.duckdns.org` 처럼 따로 만든 두 이름이다
5. **세 서버 공통 준비** (SSH 로 접속해서)
   ```bash
   curl -fsSL https://get.docker.com | sh          # Docker · Docker Compose
   fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile \
     && echo '/swapfile none swap sw 0 0' >> /etc/fstab   # 빌드 때 메모리 부족 막기
   git clone https://github.com/bko0529/Savetime.git && cd Savetime   # main 브랜치
   ```
   - 사설 IP 는 `ip -4 addr` 에서 VPC 쪽(10.x.x.x) 주소
6. **데이터 서버**
   ```bash
   cd deploy/data && cp .env.example .env   # PRIVATE_IP(데이터 서버 사설 IP)·비밀번호 채우기
   docker compose up -d
   docker compose logs backup               # '백업 완료' 가 보이면 매일 백업이 돈다
   ```
6. 앱 서버
   ```bash
   cd deploy/app && cp .env.example .env && cp ../server.env.example server.env   # 값 채우기 (ADMIN_ALLOWED_IPS 는 비워 둠)
   docker compose build
   docker compose run --rm server npm run migrate   # DB 구조 만들기 (처음·마이그레이션이 늘 때마다)
   docker compose up -d
   ```
7. 관리자 서버
   ```bash
   cd deploy/admin && cp .env.example .env && cp ../server.env.example server.env   # ADMIN_ALLOWED_IPS·CADDY_ALLOWED_IPS 같은 주소로
   docker compose build && docker compose up -d
   ```
8. 확인: `https://앱 도메인/health`, `https://admin.앱 도메인/health` 가 200. 허용하지 않은 곳(휴대폰 데이터)에서 `https://admin.앱 도메인` 은 403.
9. **감시**: [UptimeRobot](https://uptimerobot.com)(무료)에 두 `/health` 주소를 5분 간격으로 등록하고, 내려가면 메일 받기
10. **카카오 콘솔**: 내 애플리케이션 → 플랫폼 → Web 사이트 도메인에 `https://admin.앱 도메인` 추가 (관리자 화면의 응급실 입구 지도). 앱 안 지도(WebView)용 `http://localhost` 는 그대로 둔다
11. **구급대원 앱**: 실서버 주소로 다시 빌드한다 → `mobile/.env.local` 의 `EXPO_PUBLIC_API_BASE_URL=https://앱 도메인`, 시연용 고정 위치(`EXPO_PUBLIC_FIXED_*`)는 지운다

## 새 버전 올리기
```bash
git pull
docker compose build
docker compose run --rm server npm run migrate   # 앱 서버에서만. 새 마이그레이션이 있을 때
docker compose up -d
```
서버는 종료 신호를 받으면 처리 중인 요청을 끝내고(최대 30초) 내려간다. 서버가 1대라 다시 켜지는 몇 초 동안은 연결이 끊기고, 앱·병원 웹은 다시 붙어 놓친 이벤트를 받는다 (INR-003).

## 백업·복구 (QUR-010, CR-012)
- 백업은 두 겹이다
  1. **DB 덤프**: 데이터 서버의 `backup` 컨테이너가 매일 새벽 4시(서울) `deploy/data/backups/savetime-날짜.dump` 를 남기고 7일치를 보관한다
  2. **Vultr 자동 백업**: 데이터 서버 디스크 전체(DB·Redis 볼륨 포함)를 통째로 남긴다
- DB 만 되돌릴 때 (덤프로)
  ```bash
  cd deploy/data
  docker compose exec db dropdb -U savetime savetime && docker compose exec db createdb -U savetime savetime
  docker compose exec -T db pg_restore -U savetime -d savetime < backups/savetime-YYYYMMDD-HHMM.dump
  ```
  덤프 파일은 가끔 맥으로도 받아 둔다: `scp root@데이터서버:Savetime/deploy/data/backups/*.dump .`
- 서버째 되돌릴 때 (Vultr 자동 백업으로)
  1. Vultr 콘솔 → 데이터 서버 → Backups → 되돌릴 날짜에서 Restore (또는 새 서버로 복원, 서울·같은 VPC)
  2. 새 데이터 서버의 사설 IP 를 확인하고 `deploy/data/.env` 의 `PRIVATE_IP` 를 바꾼 뒤 `docker compose up -d`
  3. 데이터 서버 방화벽을 처음과 같이 (5432·6379 는 앱·관리자 서버 사설 IP 만)
  4. 앱·관리자 서버의 `server.env` 에서 `DATABASE_URL`·`REDIS_URL` 주소를 새 사설 IP 로 바꾸고 `docker compose up -d`
  5. 확인: `https://앱 도메인/health` 200, 병원 웹·앱 로그인
- **복구 연습 1번**: 시연 전에 위 순서를 한 번 해 보고 1번~5번에 걸린 시간을 `docs/perf/`에 적는다 (목표 4시간 안). 연습이 끝나면 새로 만든 서버는 지운다
- 스냅샷 시각 이후의 데이터(최대 하루치)는 되돌릴 수 없다. 시연 데이터라 받아들인다

## 하지 말 것 (데이터가 날아가는 경우는 대부분 사람 실수)
- **`docker compose down -v` 금지.** `-v` 는 DB·Redis 볼륨을 지운다. 내릴 때는 `docker compose down` 또는 `stop`
- **데이터 서버를 지우거나 다시 만들지 않는다.** 디스크가 같이 사라진다. 바꿔야 하면 먼저 수동 스냅샷(Snapshots)을 찍는다
- **디스크 용량을 본다.** 가득 차면 DB 가 멈춘다. 배포할 때마다 `df -h` 로 80% 아래인지 보고, 넘으면 `docker image prune` 으로 안 쓰는 이미지를 지운다
- 운영 DB 에 직접 SQL 을 쓸 일이 있으면 먼저 수동 스냅샷(또는 `docker compose exec backup sh -c 'pg_dump …'`)을 찍고, `BEGIN` 으로 시작해 결과를 본 뒤 `COMMIT` 한다
- 부하 테스트·개발용 스크립트(`perf:*`·`*:dev`)는 운영 DB 를 가리키는 `.env` 로 돌리지 않는다 (`NODE_ENV=production` 이면 대부분 스스로 멈추지만 테스트·마이그레이션 되돌리기는 막혀 있지 않다)

## 비밀 값
`server.env`·`.env` 는 커밋하지 않는다 (`.gitignore` 에 있음). 이미지에도 들어가지 않는다 (`.dockerignore`).
