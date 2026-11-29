// 이송 건 만들기 + 병원에 동시 요청 (SFR-109·086·104·162·129) / 진행 중 이송 불러오기 (SFR-133)
// 상태는 모두 stateMachine.ts 전이 함수를 거친다 (절대 규칙 4). 팀 1건 규칙은 팀 행 잠금 + DB 유니크 인덱스 두 겹.
// 병원 웹으로 request.new를 실제로 보내고 5초 '받았음'을 세는 일은 실시간 모듈(SFR-161)이 맡는다.
import { Router, type RequestHandler } from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { withTransaction } from '../../db/transaction.js';
import {
  AUTO_RADIUS_MIN_TARGETS,
  autoRadiusSteps,
  isInKorea,
  maxRadiusFor,
  RADIUS_KM,
} from '../../domain/geo.js';
import {
  ACTIVE,
  CASCADE,
  TARGET_STATES,
  transitionHreq,
  transitionTransport,
  type TransportStatus,
} from '../../domain/stateMachine.js';
import { AppError } from '../../http/errors.js';
import { parseBody } from '../../http/validate.js';
import { paramedicAuth } from '../auth/guards.js';
import { appendEvents, type EventRecord, type LoggedEvent } from '../realtime/eventLog.js';
import { assessmentSchema, cleanAssessment } from './assessment.js';
import type { Realtime } from '../realtime/server.js';
import { syncTeamDraft } from '../team/draft.js';
import { inheritedExclusions } from '../team/prevPatient.js';
import { currentTeamId } from '../team/routes.js';
import type { EtaLookup } from './eta.js';
import { transportIdParam, transportNotFound } from './access.js';
import { findRequestTargets, insertRound } from './requestTargets.js';
import { closeRoute } from './route.js';
import { forgetScene, recordTransportStat } from '../stats/records.js';
import { refineRoundEtas } from './routeEta.js';
import { loadTransport } from './view.js';

const createSchema = z
  .object({
    id: z.uuid(),
    // 직전 건의 제외 병원 이어받기(SFR-157)는 S4 예외 흐름에서 붙인다. 지금은 받기만 하고 쓰지 않는다
    prevTransportId: z.uuid().nullable().optional(),
    finishPrevious: z.boolean().optional(),
    previousVersion: z.number().int().nullable().optional(),
    radiusKm: z
      .number()
      .int()
      .refine((v) => (RADIUS_KM as readonly number[]).includes(v)),
    location: z.object({ lat: z.number(), lng: z.number() }).nullable().optional(),
    address: z.string().max(120).nullable().optional(),
    locationConsent: z.boolean(),
    assessment: assessmentSchema,
    requestedGrade: z
      .union([z.literal(1), z.literal(2), z.literal(3)])
      .nullable()
      .optional(),
    // 시작 반경 자동: 요청할 병원이 최소 3곳이 되는 가장 작은 반경 (D-142). 켜면 radiusKm 은 무시한다
    autoRadius: z.boolean().optional(),
    // 승인 0곳이면 서버가 반경을 저절로 넓혀 다시 요청 (D-142, 기본 켬)
    autoExpand: z.boolean().optional(),
  })
  // 60·80km 는 대학병원급을 골랐을 때만 (D-141)
  .refine((v) => v.radiusKm <= maxRadiusFor(v.requestedGrade), {
    path: ['radiusKm'],
    message: '반경이 너무 넓어요 (대학병원급만 80km까지)',
  });
type CreateInput = z.infer<typeof createSchema>;

// '이동 중'인 이전 건을 도착(finish_previous)으로 끝낸다 (부록 A23). 새 건을 만드는 같은 트랜잭션에서 부른다
async function finishPrevious(
  client: pg.PoolClient,
  now: Date,
  previous: { id: string; status: TransportStatus; version: number },
  clientVersion: number | undefined,
): Promise<EventRecord[]> {
  const { to, history } = transitionTransport(previous.status, 'FINISH_PREVIOUS', {
    now,
    version: previous.version,
    clientVersion,
  });
  const { rows } = await client.query<{ version: number; arrived_at: Date }>(
    `UPDATE transport
        SET status = $2, arrived_at = now(), arrival_method = 'finish_previous', version = version + 1
      WHERE id = $1 RETURNING version, arrived_at`,
    [previous.id, to],
  );
  // 병원 웹에 보낼 이벤트. 일반 도착(finish.ts)과 같은 모양: 요청 상태가 바뀌었고, 도착 예정 목록에서 도착으로 (SFR-121)
  const hospitalEvents: EventRecord[] = [];
  await client.query(
    `INSERT INTO transport_status_history (transport_id, from_status, to_status, event, reason, at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [previous.id, history.from, history.to, history.event, history.reason, history.at],
  );
  // 이전 이송의 위치 기록 → 익명 경로, 원본 삭제 (SFR-039·041)
  await closeRoute(client, previous.id, { cancelled: false });
  // 익명 소요시간 통계 1줄 (SFR-126). 이동 거리는 바로 위 closeRoute 가 채운 값을 쓴다
  await recordTransportStat(client, previous.id);
  // 통계를 남긴 뒤 출발 좌표·현장 주소 원본을 지운다 (SER-002·012)
  await forgetScene(client, previous.id);
  // 연쇄: 확정 병원 요청 → 도착 (부록 A-2 46)
  for (const { target, event } of CASCADE.FINISH_PREVIOUS ?? []) {
    const { rows: requests } = await client.query<{
      id: string;
      hospital_id: string;
      status: 'confirmed';
      version: number;
    }>(
      `SELECT hr.id, hr.hospital_id, hr.status, hr.version
         FROM hospital_request hr JOIN request_round r ON r.id = hr.round_id
        WHERE r.transport_id = $1 AND hr.status = ANY($2::hreq_status[])
        ORDER BY hr.id FOR UPDATE OF hr`,
      [previous.id, TARGET_STATES[target as keyof typeof TARGET_STATES]],
    );
    for (const request of requests) {
      const result = transitionHreq(request.status, event, { now, version: request.version });
      const { rows: arrived } = await client.query<{ version: number }>(
        `UPDATE hospital_request SET status = $2, arrived_at = $3, version = version + 1, updated_at = now()
          WHERE id = $1 RETURNING version`,
        [request.id, result.to, rows[0].arrived_at],
      );
      // ID·상태·시각만 (절대 규칙 5). 이게 없으면 병원 웹 '도착 예정'에 환자가 계속 남는다
      const room = `hospital:${request.hospital_id}`;
      hospitalEvents.push(
        {
          room,
          name: 'request.changed',
          entityType: 'hospital_request',
          entityId: request.id,
          entityVersion: arrived[0].version,
          payload: {
            requestId: Number(request.id),
            status: result.to,
            closeReason: null,
            byName: null,
            pcName: null,
          },
        },
        {
          room,
          name: 'incoming.arrived',
          entityType: 'hospital_request',
          entityId: request.id,
          payload: {
            requestId: Number(request.id),
            arrivedAt: rows[0].arrived_at.toISOString(),
            method: 'finish_previous',
          },
        },
      );
    }
  }
  return [
    {
      room: '',
      name: 'transport.arrived',
      entityType: 'transport',
      entityId: previous.id,
      entityVersion: rows[0].version,
      payload: { transportId: previous.id, method: 'finish_previous' },
    },
    ...hospitalEvents,
  ];
}

// 커밋한 뒤 실시간으로 보낼 것: 기록된 이벤트와 병원에 보낼 회차
type CreateOutcome = { transportId: string; events: LoggedEvent[]; roundId: string | null };

export async function createTransport(
  client: pg.PoolClient,
  paramedicId: string,
  input: CreateInput,
): Promise<CreateOutcome> {
  const { rows: clock } = await client.query<{ now: Date }>('SELECT now()');
  const now = clock[0].now;

  const teamId = await currentTeamId(client, paramedicId);
  if (!teamId) throw new AppError(404, 'NOT_IN_TEAM', '근무 중인 팀이 없어요');
  // 팀 행을 잠가 같은 팀의 '병원에 요청'을 한 줄로 세운다. 두 팀원이 동시에 눌러도 이송 건은 1개 (SFR-104)
  await client.query('SELECT id FROM team WHERE id = $1 FOR UPDATE', [teamId]);

  // 같은 id로 다시 보내면(응답을 못 받은 앱의 재시도) 처음 결과를 돌려준다
  const { rows: same } = await client.query<{ team_id: string | null }>(
    'SELECT team_id FROM transport WHERE id = $1',
    [input.id],
  );
  if (same[0]) {
    if (same[0].team_id !== teamId) {
      throw new AppError(400, 'VALIDATION_FAILED', '입력 형식이 맞지 않아요', { fields: ['id'] });
    }
    // 이미 보낸 이벤트·요청은 다시 보내지 않는다
    return { transportId: input.id, events: [], roundId: null };
  }

  const { rows: active } = await client.query<{
    id: string;
    status: TransportStatus;
    version: number;
    hospital_name: string | null;
  }>(
    `SELECT t.id, t.status, t.version, h.name AS hospital_name
       FROM transport t LEFT JOIN hospital h ON h.id = t.confirmed_hospital_id
      WHERE t.team_id = $1 AND t.status = ANY($2::transport_status[])
      FOR UPDATE OF t`,
    [teamId, ACTIVE],
  );
  const previous = active[0];
  const events: EventRecord[] = [];
  if (previous) {
    // '이동 중'이고 대원이 '이전 이송 끝내기'를 확인했을 때만 이어서 만든다. 아니면 그 화면으로 보낸다
    if (!(input.finishPrevious && previous.status === 'moving')) {
      throw new AppError(409, 'ACTIVE_TRANSPORT_EXISTS', '팀에 진행 중 이송이 있어요', {
        activeTransport: {
          id: previous.id,
          status: previous.status,
          version: previous.version,
          hospitalName: previous.hospital_name,
        },
      });
    }
    events.push(
      ...(await finishPrevious(client, now, previous, input.previousVersion ?? undefined)),
    );
  }

  if (!input.location) {
    // 위치를 못 쓰면 앱이 주소→좌표 변환(GET /geocode) 결과를 location으로 보낸다
    throw new AppError(409, 'LOCATION_REQUIRED', '출발 위치를 알 수 없어요');
  }
  const { lat, lng } = input.location;
  if (!isInKorea(lat, lng)) {
    throw new AppError(400, 'VALIDATION_FAILED', '좌표 범위 오류: 대한민국 밖 좌표예요', {
      fields: ['location'],
      reason: 'coords_out_of_korea',
    });
  }

  // 10분 안에 끝난 같은 팀 직전 건의 수용 불가 병원은 이번에도 요청하지 않는다 (SFR-086·157).
  // 다른 팀 건·10분 지난 건이면 이어받지 않는다 (오류 아님)
  const inherited = await inheritedExclusions(client, teamId, input.prevTransportId);
  const grade = input.requestedGrade ?? null;
  const target = (radiusKm: number) =>
    findRequestTargets(client, {
      lat,
      lng,
      radiusKm,
      grade,
      excludeHospitalIds: inherited?.hospitalIds,
    });
  // 시작 반경 자동 (D-142): 가까운 반경부터 늘려 가며 요청할 병원이 3곳 이상인 가장 작은 반경을 고른다.
  // 끝까지 3곳이 안 되면 등급별 최대 반경 (대학병원급 80km · 나머지 40km). 도시는 좁게, 지방은 넓게 저절로 맞춰진다
  let radiusKm: number = input.radiusKm;
  let targets = await target(radiusKm);
  if (input.autoRadius) {
    for (const r of autoRadiusSteps(grade)) {
      radiusKm = r;
      targets = await target(r);
      if (targets.length >= AUTO_RADIUS_MIN_TARGETS) break;
    }
  }
  const event = targets.length > 0 ? 'CREATE_WITH_TARGETS' : 'CREATE_NO_TARGET';
  // 위에서 진행 중 건을 끝냈으니 다른 진행 중 건은 없다. 그래도 전이 함수가 한 번 더 확인한다
  const { to, history } = transitionTransport(null, event, {
    now,
    version: 1,
    teamHasOtherActive: false,
  });

  // 요청 반경과 예비 추천 반경은 따로 저장한다. 처음에는 같은 값으로 시작 (SFR-012)
  await client.query(
    `INSERT INTO transport (id, team_id, status, request_radius_km, fallback_radius_km, requested_grade,
                            origin_lat, origin_lng, location_consent, address, fallback_reason, auto_expand)
     VALUES ($1, $2, $3, $4, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      input.id,
      teamId,
      to,
      radiusKm,
      input.requestedGrade ?? null,
      lat,
      lng,
      input.locationConsent,
      input.address ?? null,
      to === 'fallback' ? history.reason : null,
      input.autoExpand ?? true,
    ],
  );
  // 이어받은 직전 건과 제외 병원을 이번 건에도 남긴다: 반경 넓히기·다시 요청·추천도 같은 제외 병원 규칙을 쓴다
  if (inherited) {
    await client.query('UPDATE transport SET prev_transport_id = $2 WHERE id = $1', [
      input.id,
      inherited.prevId,
    ]);
    for (const hospitalId of inherited.hospitalIds) {
      await client.query(
        `INSERT INTO excluded_hospital (transport_id, hospital_id, reason) VALUES ($1, $2, 'unacceptable_prev')
         ON CONFLICT DO NOTHING`,
        [input.id, hospitalId],
      );
    }
  }
  await client.query(
    `INSERT INTO transport_status_history (transport_id, from_status, to_status, event, reason, at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [input.id, history.from, history.to, history.event, history.reason, history.at],
  );

  // 병원에 보낸 환자 평가 1번째 (보낼 때마다 1행). 요청을 못 보냈어도 예비 흐름 기록용으로 남긴다
  const a = input.assessment;
  await client.query(
    `INSERT INTO assessment (transport_id, seq, chief_complaint, sex, age_band, consciousness, bp, pulse,
                             resp, spo2, pain_site, pain_score, onset, trauma, trauma_cause, history, temp,
                             glucose, ktas, unknown_fields)
     VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
    [
      input.id,
      a.chiefComplaint?.trim(),
      a.sex ?? null,
      a.ageBand ?? null,
      a.consciousness ?? null,
      a.bp ?? null,
      a.pulse ?? null,
      a.resp ?? null,
      a.spo2 ?? null,
      a.painSite ?? null,
      a.painScore ?? null,
      a.onset ?? null,
      a.trauma ?? null,
      a.traumaCause ?? null,
      a.history ?? null,
      a.temp ?? null,
      a.glucose ?? null,
      a.ktas ?? null,
      a.unknownFields ?? [],
    ],
  );

  // 팀원 화면에 'OOO 님이 요청했어요'. 대원 이름이라 환자 정보가 아니다 (DAR-013: 누가 보냈는지는 실시간 이벤트에만)
  const { rows: me } = await client.query<{ name: string }>(
    'SELECT name FROM paramedic WHERE id = $1',
    [paramedicId],
  );
  events.push({
    room: '',
    name: 'transport.created',
    entityType: 'transport',
    entityId: input.id,
    entityVersion: 1,
    payload: {
      transportId: input.id,
      status: to,
      byName: me[0].name,
      fallbackReason: to === 'fallback' ? history.reason : null,
    },
  });
  // 팀 작성 중 정보 = 방금 보낸 환자 정보. '변경 사항 보내기(n)'를 0에서 시작한다 (SFR-105)
  events.push(
    await syncTeamDraft(client, {
      teamId,
      paramedicId,
      byName: me[0].name,
      data: cleanAssessment({ ...a, chiefComplaint: a.chiefComplaint?.trim() }),
    }),
  );

  let roundId: string | null = null;
  if (to === 'requesting') {
    // 회차 1: 2분 응답 제한·5분 승인 유효는 DB 시각 기준으로 고정한다 (절대 규칙 6)
    const round = await insertRound(client, {
      transportId: input.id,
      kind: 'first',
      radiusKm,
      targets,
      now,
      entityVersion: 1,
    });
    roundId = round.roundId;
    events.push(round.event);
  }

  // 방을 아직 안 정한 이벤트(room '')만 우리 팀 방으로. 병원 방 이벤트는 그대로 둬야 병원 웹에 간다
  const logged = await appendEvents(
    client,
    events.map((e) => (e.room ? e : { ...e, room: `team:${teamId}` })),
  );
  return { transportId: input.id, events: logged, roundId };
}

export function transportRouter(
  pool: pg.Pool,
  guards: RequestHandler[],
  realtime?: Realtime,
  // 카카오 키가 없으면 비어 있다. 그러면 직선거리 추정값만 쓴다 (SFR-129)
  eta?: EtaLookup,
): Router {
  const router = Router();

  router.post('/transports', ...guards, async (req, res) => {
    const input = parseBody(createSchema, req.body);
    // 주 증상은 병원이 받아 볼 최소 정보라 비어 있으면 보내지 않는다 (SFR-108)
    if (!input.assessment.chiefComplaint?.trim()) {
      throw new AppError(422, 'ASSESSMENT_INCOMPLETE', '주 증상을 입력해 주세요', {
        fields: ['assessment.chiefComplaint'],
      });
    }
    const { paramedicId } = paramedicAuth(res);
    const outcome = await withTransaction(pool, (client) =>
      createTransport(client, paramedicId, input),
    );
    // 커밋된 뒤에만 보낸다. 팀원 화면 갱신 + 병원 PC에 request.new (SFR-109·161) + 2분 타이머 (SFR-124)
    realtime?.publish(outcome.events);
    if (outcome.roundId) {
      realtime?.startRound(outcome.roundId);
      // 10km 안 병원은 길찾기로 도착 예상을 바꾼다. 느릴 수 있어 응답을 기다리게 하지 않는다.
      // 실패하면 추정값이 그대로 남을 뿐이라(SFR-129) 오류를 밖으로 내지 않는다
      if (eta) {
        refineRoundEtas(pool, eta, outcome.roundId)
          .then((events) => realtime?.publish(events))
          .catch(() => {});
      }
    }
    res.status(201).json(await loadTransport(pool, outcome.transportId, paramedicId));
  });

  router.get('/transports/current', ...guards, async (_req, res) => {
    const { paramedicId } = paramedicAuth(res);
    const noActive = new AppError(404, 'NO_ACTIVE_TRANSPORT', '진행 중 이송이 없어요');
    const teamId = await currentTeamId(pool, paramedicId);
    if (!teamId) throw noActive;
    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM transport WHERE team_id = $1 AND status = ANY($2::transport_status[])',
      [teamId, ACTIVE],
    );
    if (!rows[0]) throw noActive;
    res.json(await loadTransport(pool, rows[0].id, paramedicId));
  });

  // 이송 건 보기 (SFR-110). 실시간 이벤트에는 ID 만 오므로 앱은 이벤트를 받으면 이걸로 다시 읽는다.
  // 끝난 건(도착·취소)도 볼 수 있어야 도착 뒤 일지 화면으로 넘어간다. /current 보다 뒤에 둬야 'current' 가 여기로 오지 않는다.
  // 우리 팀 건이 아니면 404 (있는지조차 알리지 않음, SER-010)
  router.get('/transports/:transportId', ...guards, async (req, res) => {
    const transportId = transportIdParam(req.params.transportId);
    const view = await loadTransport(pool, transportId, paramedicAuth(res).paramedicId);
    if (!view) throw transportNotFound();
    res.json(view);
  });

  return router;
}
