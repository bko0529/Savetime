import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { envelope, FakeSocket } from '@/testing/fakeSocket';
import { apiError, fakeServer, renderWithQuery } from '@/testing/render';
import { HospitalHome } from './HospitalHome';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const HOSPITAL = { hospital: { id: 1, name: 'A병원' }, pc: { id: 7, name: '접수대' } };
const SHIFT = { id: 5, staffName: '김간호', alarmOn: true };
const LIST = 'GET /hw/requests?status=open';

const now = Date.now();
function item(id: number, respondInSec: number, status = 'waiting') {
  return {
    id,
    label: `R-${id}`,
    status,
    chiefComplaint: id === 101 ? '흉통' : '호흡곤란',
    etaMin: 8,
    respondUntil: new Date(now + respondInSec * 1000).toISOString(),
    version: 1,
  };
}
function list(...items: ReturnType<typeof item>[]) {
  return { status: 200, body: { items, nextCursor: null, serverNow: new Date().toISOString() } };
}

let socket: FakeSocket;
let server: ReturnType<typeof fakeServer>;

beforeEach(async () => {
  vi.clearAllMocks();
  document.title = '세이브타임';
  socket = new FakeSocket();
  server = fakeServer({
    'GET /hw/session': { status: 200, body: { ...HOSPITAL, shift: SHIFT } },
    [LIST]: list(),
    'GET /hw/incoming': { status: 200, body: { items: [] } },
  });
  renderWithQuery(<HospitalHome createSocket={() => socket.asSocket()} />);
  await screen.findByRole('tab', { name: /요청/ });
  socket.serverConnect();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// 서버가 request.new 를 보냈을 때. ack 함수를 돌려줘서 바로 불렸는지 볼 수 있게 한다
function newRequest(id: number) {
  const ack = vi.fn();
  socket.fire(
    'request.new',
    envelope({ requestId: id, label: '새 이송 요청', respondUntil: new Date().toISOString() }),
    ack,
  );
  return ack;
}

describe('새 요청 받기 (SFR-117·135·161)', () => {
  it('받자마자 ack 를 보내고, 목록을 다시 받아 목록 카드·탭 제목·오른쪽 위 작은 알림으로 알린다 (빨간 덮개 창은 없음)', async () => {
    server.set(LIST, list(item(101, 110)));
    const before = server.callsTo(LIST).length;
    const ack = newRequest(101);

    // 목록을 받기 전에 이미 ack 를 보냈어야 한다
    expect(ack).toHaveBeenCalledWith({ received: true });

    const cards = await screen.findByRole('list', { name: '요청 목록' });
    await waitFor(() => expect(cards.textContent).toContain('R-101 · 흉통'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(server.callsTo(LIST).length).toBeGreaterThan(before);
    expect(screen.getByText('새 이송 요청 1건')).toBeDefined();
    expect(document.title).toBe('🔴 새 이송 요청 1건');
    // 작은 알림은 목록이 그려진 다음 화면 갱신에서 뜬다. 느린 CI 에서도 되도록 뜰 때까지 기다린다
    const toasts = screen.getByRole('list', { name: '새 요청 알림' });
    await waitFor(() => expect(toasts.textContent).toContain('R-101 · 흉통 · 도착 약 8분'));
    expect(toasts.textContent).toContain('새 이송 요청');
  });

  it('여러 건이 오면 작은 알림이 요청마다 1개씩 최신이 위로 쌓이고, 목록에 둘 다', async () => {
    server.set(LIST, list(item(101, 110)));
    newRequest(101);
    await screen.findByText('새 이송 요청 1건');

    server.set(LIST, list(item(101, 110), item(102, 60)));
    newRequest(102);
    await screen.findByText('새 이송 요청 2건');

    const cards = within(screen.getByRole('list', { name: '요청 목록' })).getAllByRole('listitem');
    expect(cards.map((c) => c.textContent?.slice(0, 5))).toEqual(['R-101', 'R-102']);
    // 작은 알림은 목록이 그려진 다음 화면 갱신에서 뜬다 (느린 CI 에서 1개만 세던 문제)
    const toastIds = () =>
      within(screen.getByRole('list', { name: '새 요청 알림' }))
        .queryAllByRole('listitem')
        .map((t) => t.textContent?.match(/R-\d+/)?.[0]);
    await waitFor(() => expect(toastIds()).toEqual(['R-102', 'R-101']));
    expect(document.title).toBe('🔴 새 이송 요청 2건');
  });

  it('다른 PC 응답·만료로 요청이 끝나면(request.changed) 작은 알림·제목·건수가 사라진다', async () => {
    server.set(LIST, list(item(101, 110)));
    newRequest(101);
    await screen.findByText('새 이송 요청 1건');

    server.set(LIST, list(item(101, 110, 'approved')));
    socket.fire(
      'request.changed',
      envelope({
        requestId: 101,
        status: 'approved',
        closeReason: null,
        byName: null,
        pcName: '처치실',
      }),
    );

    await waitFor(() => expect(screen.queryByText(/새 이송 요청 \d+건/)).toBeNull());
    expect(screen.getByRole('list', { name: '새 요청 알림' }).children).toHaveLength(0);
    expect(document.title).toBe('세이브타임');
  });

  it('다시 연결되면 목록을 새로 받는다 (놓친 요청 대비)', async () => {
    const before = server.callsTo(LIST).length;
    socket.serverDisconnect();
    socket.serverConnect('sock-2');
    await waitFor(() => expect(server.callsTo(LIST).length).toBeGreaterThan(before));
  });
});

describe('요청 목록·상세 (SFR-135·118)', () => {
  const DETAIL = 'GET /hw/requests/102';
  const detailBody = {
    id: 102,
    label: 'R-102',
    status: 'waiting',
    version: 1,
    respondUntil: new Date(now + 60_000).toISOString(),
    serverNow: new Date().toISOString(),
    assessment: { chiefComplaint: '호흡곤란', spo2: 85, unknownFields: [] },
    abnormalFields: ['spo2'],
    etaMin: 8,
    etaSource: 'route',
    ourHospital: { capability: null, beds: { er: '5/20', icu: null, or: null } },
  };

  it('목록에 요청 카드가 보이고, 누르면 그 요청 상세가 열린다', async () => {
    server.set(LIST, list(item(102, 60)));
    server.set(DETAIL, { status: 200, body: detailBody });
    newRequest(102);
    fireEvent.click(await screen.findByRole('button', { name: 'R-102' }));

    const panel = await screen.findByRole('region', { name: '요청 상세' });
    await waitFor(() => expect(panel.textContent).toContain('⚠ 85%'));
    expect(server.callsTo(DETAIL)).toHaveLength(1);
  });

  it('새 요청 카드는 열기 전까지 깜빡이고, 열면 멈춘다', async () => {
    server.set(LIST, list(item(102, 60)));
    server.set(DETAIL, { status: 200, body: detailBody });
    newRequest(102);
    const button = await screen.findByRole('button', { name: 'R-102' });
    const card = button.closest('li')!;
    await waitFor(() => expect(card.className).toContain('request-new'));
    // 위쪽 '새 이송 요청 1건'이 깜빡인다
    expect(screen.getByText('새 이송 요청 1건').parentElement!.className).toContain(
      'request-new-blink-text',
    );
    expect(screen.getByText('새 요청 1건')).toBeDefined();

    fireEvent.click(button);
    await waitFor(() => expect(card.className).not.toContain('request-new'));
    expect(screen.queryByText('새 요청 1건')).toBeNull();
    // 위쪽 '새 이송 요청 N건'도 다 열어 보면 사라진다. 응답 전까지 대기 건수·탭 제목은 그대로
    expect(screen.queryByText(/새 이송 요청 \d+건/)).toBeNull();
    expect(screen.getByText(/응답 대기 1건/)).toBeDefined();
    expect(document.title).toBe('🔴 새 이송 요청 1건');
  });

  it('대원이 환자 정보를 고쳐 보내면(request.updated) 열린 상세를 새로 받아 새 값을 보여 준다 (SFR-105)', async () => {
    server.set(LIST, list(item(102, 60)));
    server.set(DETAIL, { status: 200, body: detailBody });
    newRequest(102);
    // 덮개 창은 없어졌으니(#111) 목록 카드를 눌러 상세를 연다
    fireEvent.click(await screen.findByRole('button', { name: 'R-102' }));
    await screen.findByText('⚠ 85%');

    server.set(DETAIL, {
      status: 200,
      body: { ...detailBody, assessment: { ...detailBody.assessment, spo2: 77 } },
    });
    socket.fire('request.updated', envelope({ requestId: 102, changedFields: ['spo2'] }));
    expect(await screen.findByText('⚠ 77%')).toBeTruthy();
    expect(server.callsTo(DETAIL)).toHaveLength(2);
  });

  it('길찾기로 도착 예상이 바뀌면(request.eta) 목록을 다시 받는다 (SFR-129)', async () => {
    const before = server.callsTo(LIST).length;
    socket.fire('request.eta', envelope({ requestId: 102, etaMin: 5, etaSource: 'route' }));
    await waitFor(() => expect(server.callsTo(LIST).length).toBeGreaterThan(before));
  });

  it('열어 둔 요청이 다른 PC 응답으로 끝나면 상세도 끝난 요청으로 바뀐다', async () => {
    server.set(LIST, list(item(102, 60)));
    server.set(DETAIL, { status: 200, body: detailBody });
    newRequest(102);
    fireEvent.click(await screen.findByRole('button', { name: 'R-102' }));
    await screen.findByText('⚠ 85%');

    server.set(LIST, list());
    server.set(DETAIL, { status: 409, body: apiError('REQUEST_CLOSED', { status: 'closed' }) });
    socket.fire(
      'request.changed',
      envelope({
        requestId: 102,
        status: 'closed',
        closeReason: 'other_hospital',
        byName: null,
        pcName: null,
      }),
    );

    expect(await screen.findByText(/이미 끝난 요청이에요 \(닫힘\)/)).toBeDefined();
    expect(screen.queryByText('⚠ 85%')).toBeNull();
  });
});

describe('남은 시간은 서버 시각 기준', () => {
  it('PC 시계가 10분 늦어도 서버 기준으로 남은 시간을 보여준다', async () => {
    const serverNow = Date.now() + 10 * 60 * 1000;
    server.set(LIST, {
      status: 200,
      body: {
        items: [{ ...item(101, 0), respondUntil: new Date(serverNow + 90_000).toISOString() }],
        nextCursor: null,
        serverNow: new Date(serverNow).toISOString(),
      },
    });
    newRequest(101);
    // PC 시계로 계산했다면 11분 넘게 남았다고 나온다
    expect(await screen.findByText(/^1:(2\d|30)$/)).toBeTruthy();
  });
});
