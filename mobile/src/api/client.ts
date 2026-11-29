/**
 * 세이브타임 서버 연결 (REST, openapi.yaml 기준 /api/v1).
 * - 서버 주소는 EXPO_PUBLIC_API_BASE_URL, 없으면 노트북 개발 서버(http://localhost:4000)
 * - 로그인 토큰(15분)이 만료돼 401 이 오면 refresh 토큰으로 한 번만 갱신하고 다시 보낸다
 * - 응답 헤더 X-Server-Now 로 서버 시각과의 차이를 기억한다 → 2분·5분 남은 시간은 serverNow() 로 계산
 * - 오류는 서버의 { error: { code, message, details } } 를 ApiError 로 바꿔 던진다. message 는 화면에 그대로 보여도 되는 한국어
 */
import type { components } from './schema';

export type Tokens = components['schemas']['Tokens'];
export type Me = components['schemas']['Me'];

export const API_BASE_URL: string = (
  process.env.EXPO_PUBLIC_API_BASE_URL || 'http://localhost:4000'
).replace(/\/$/, '');

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown> | null,
  ) {
    super(message);
  }
}

/**
 * 토큰을 어디에 두는지는 auth 쪽이 정한다 (refresh 는 secure-store).
 * 이 파일은 꺼내 쓰고, 새로 받은 값을 돌려주기만 한다 → 테스트에서 가짜로 바꾸기 쉽다.
 */
export type TokenHooks = {
  get: () => Tokens | null;
  set: (t: Tokens) => void | Promise<void>;
  /** refresh 도 실패 = 근무가 끝났거나 정지됨 → 로그인 화면으로 */
  lost: () => void;
};
let hooks: TokenHooks = { get: () => null, set: () => {}, lost: () => {} };
export function setTokenHooks(h: TokenHooks) {
  hooks = h;
}

// ---- 서버 시각 (규칙 6: 시간 판정은 서버 기준) ----
let clockOffset = 0;
/** 서버 기준 지금(ms). 휴대폰 시계가 틀려도 남은 시간이 서버와 같게 보인다 */
export const serverNow = () => Date.now() + clockOffset;
export function noteServerTime(iso: string | null | undefined) {
  if (!iso) return;
  const t = Date.parse(iso);
  if (!Number.isNaN(t)) clockOffset = t - Date.now();
}

// ---- refresh: 동시에 여러 요청이 401 을 받아도 갱신은 한 번만 ----
// 갱신할 때마다 refresh 토큰이 새 값으로 바뀌고 예전 값은 못 쓰기 때문에, 두 번 보내면 두 번째가 실패한다
//
// 결과를 셋으로 나눈다. 서버에 닿지 못한 것(offline)은 '로그인이 끝난 것'이 아니다 → 저장된 로그인을 지우면 안 된다
// (실제로 있었던 버그: 서버가 잠깐 꺼진 사이 앱을 다시 열면 로그인이 풀렸다)
export type RefreshResult = 'ok' | 'rejected' | 'offline';
let refreshing: Promise<RefreshResult> | null = null;
export function refreshTokensResult(): Promise<RefreshResult> {
  const t = hooks.get();
  if (!t?.refreshToken) return Promise.resolve('rejected');
  refreshing ??= (async (): Promise<RefreshResult> => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: t.refreshToken }),
      });
      netHooks.online();
      // 서버 고장(5xx)도 로그인이 끝난 게 아니다
      if (res.status >= 500) return 'offline';
      if (!res.ok) return 'rejected';
      await hooks.set((await res.json()) as Tokens);
      return 'ok';
    } catch {
      netHooks.offline();
      return 'offline';
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}
export async function refreshTokens(): Promise<boolean> {
  return (await refreshTokensResult()) === 'ok';
}

/** 실시간 연결이 TOKEN_EXPIRED 로 거절됐을 때: 토큰을 새로 받고, 안 되면 로그인 화면으로 */
export async function ensureFreshToken(): Promise<boolean> {
  const r = await refreshTokensResult();
  if (r === 'rejected') hooks.lost();
  return r === 'ok';
}

/** 지금 access 토큰 (실시간 연결에 씀) */
export const currentAccessToken = () => hooks.get()?.accessToken ?? null;

type Options = {
  body?: unknown;
  /** 사진을 보내는 multipart 요청 (가입 신청). Content-Type 은 fetch 가 경계값과 함께 직접 붙인다 */
  form?: FormData;
  auth?: boolean;
  /** 추가 헤더 (확정할 때 Idempotency-Key 등) */
  headers?: Record<string, string>;
  /** 이 시간(ms) 안에 답이 없으면 통신 실패로 본다 (목록 조회 5초, SFR-008) */
  timeoutMs?: number;
};

/**
 * 통신 상태 알림 (오프라인 표시 SFR-064 · 복구 SFR-068). 요청이 통신 실패면 offline, 답이 오면 online.
 * net.ts 가 넣는다 (이 파일이 net.ts 를 부르면 서로 부르게 돼서)
 */
let netHooks: { online: () => void; offline: () => void } = { online: () => {}, offline: () => {} };
export function setNetHooks(h: typeof netHooks) {
  netHooks = h;
}

/** api() 가 쓰는 응답의 필요한 부분만 (fetch 의 Response 와 XHR 결과를 같은 모양으로) */
type ApiResponse = {
  status: number;
  ok: boolean;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
};

/**
 * 사진이 붙은 multipart 는 XMLHttpRequest 로 보낸다.
 * 왜: Expo SDK 58 은 전역 fetch 를 expo/fetch 로 바꾸는데, 이 fetch 는 React Native 식 파일
 * {uri, name, type} 를 지원하지 않아 보내기도 전에 오류가 난다 (실기기 가입 신청이 '오프라인'으로 실패).
 * XHR 은 React Native 기본 네트워크를 그대로 써서 uri 의 파일을 직접 읽어 보낸다.
 * 통신 실패는 fetch 처럼 예외로 던진다 → api() 가 똑같이 오프라인으로 처리
 */
export function sendForm(
  method: string,
  url: string,
  headers: Record<string, string>,
  form: FormData,
  timeoutMs?: number,
): Promise<ApiResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    if (timeoutMs) xhr.timeout = timeoutMs;
    xhr.onload = () => {
      const text = typeof xhr.responseText === 'string' ? xhr.responseText : '';
      resolve({
        status: xhr.status,
        ok: xhr.status >= 200 && xhr.status < 300,
        headers: { get: (name) => xhr.getResponseHeader(name) },
        json: async () => JSON.parse(text) as unknown,
      });
    };
    xhr.onerror = () => reject(new TypeError('Network request failed'));
    xhr.ontimeout = () => reject(new TypeError('Network request timed out'));
    xhr.send(form);
  });
}

export async function api<T = unknown>(
  method: string,
  path: string,
  opt: Options = {},
  retried = false,
): Promise<T> {
  const auth = opt.auth ?? true;
  const headers: Record<string, string> = { ...opt.headers };
  if (opt.body !== undefined) headers['Content-Type'] = 'application/json';
  const token = hooks.get()?.accessToken;
  if (auth && token) headers['Authorization'] = `Bearer ${token}`;

  let res: ApiResponse;
  const url = `${API_BASE_URL}/api/v1${path}`;
  const ctrl = opt.timeoutMs && !opt.form ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), opt.timeoutMs) : null;
  try {
    res = opt.form
      ? await sendForm(method, url, headers, opt.form, opt.timeoutMs)
      : await fetch(url, {
          method,
          headers,
          body: opt.body !== undefined ? JSON.stringify(opt.body) : undefined,
          ...(ctrl ? { signal: ctrl.signal } : {}),
        });
  } catch {
    netHooks.offline();
    throw new ApiError(0, 'NETWORK', '서버에 연결할 수 없어요. 인터넷 연결을 확인해 주세요');
  } finally {
    if (timer) clearTimeout(timer);
  }
  netHooks.online();
  noteServerTime(res.headers.get('X-Server-Now'));

  // 401 = 토큰 만료. 로그인 요청(auth: false)은 갱신하지 않는다 (비밀번호가 틀린 것일 뿐)
  if (res.status === 401 && auth && !retried && hooks.get()) {
    const r = await refreshTokensResult();
    if (r === 'ok') return api<T>(method, path, opt, true);
    if (r === 'offline')
      throw new ApiError(0, 'NETWORK', '서버에 연결할 수 없어요. 인터넷 연결을 확인해 주세요');
    hooks.lost();
  }

  if (res.status === 204) return undefined as T;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const e = (
      data as {
        error?: { code?: string; message?: string; details?: Record<string, unknown> | null };
      } | null
    )?.error;
    throw new ApiError(
      res.status,
      e?.code ?? 'UNKNOWN',
      e?.message ?? '잠시 후 다시 시도해 주세요',
      e?.details,
    );
  }
  return data as T;
}

/** 화면에 보여 줄 오류 문구 (서버 문구가 있으면 그대로) */
export function errorText(e: unknown, fallback = '잠시 후 다시 시도해 주세요'): string {
  return e instanceof Error && e.message ? e.message : fallback;
}
