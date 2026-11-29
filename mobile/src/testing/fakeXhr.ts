/**
 * 테스트용 가짜 XMLHttpRequest. 사진 요청(sendForm)도 각 테스트가 만든 가짜 global.fetch 로 보낸다
 * → 테스트는 지금처럼 fetch 하나만 흉내 내면 된다. 보낸 내용은 sent 에 남는다
 */
type FakeRes = {
  status: number;
  headers?: { get(name: string): string | null };
  json?: () => Promise<unknown>;
};
export type SentXhr = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
};
export const sent: SentXhr[] = [];

export function installFakeXhr(opts: { fail?: boolean } = {}) {
  sent.length = 0;
  class FakeXhr {
    status = 0;
    responseText = '';
    timeout = 0;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    private method = '';
    private url = '';
    private headers: Record<string, string> = {};
    private res: FakeRes | null = null;
    open(method: string, url: string) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(k: string, v: string) {
      this.headers[k] = v;
    }
    getResponseHeader(name: string) {
      return this.res?.headers?.get(name) ?? null;
    }
    send(body: unknown) {
      sent.push({ method: this.method, url: this.url, headers: this.headers, body });
      void (async () => {
        if (opts.fail) return this.onerror?.();
        try {
          const r = (await global.fetch(this.url, {
            method: this.method,
            headers: this.headers,
            body: body as BodyInit,
          })) as unknown as FakeRes;
          this.res = r;
          this.status = r.status;
          const data = r.json ? await r.json().catch(() => null) : null;
          this.responseText = data === null || data === undefined ? '' : JSON.stringify(data);
          this.onload?.();
        } catch {
          this.onerror?.();
        }
      })();
    }
  }
  global.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
}
