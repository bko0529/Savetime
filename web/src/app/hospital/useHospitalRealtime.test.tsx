import { act, cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { afterEach, expect, it } from 'vitest';
import { FakeSocket } from '@/testing/fakeSocket';
import { useHospitalRealtime } from './useHospitalRealtime';

afterEach(cleanup);

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);

// 실제로 있었던 버그 (2026-11-29, 운영 빌드): 압축기가 기본값 함수를 펼쳐 넣어 그릴 때마다 새 함수가 됐다.
// 연결을 함수가 같은지에 기대어 만들면, 그릴 때마다 끊고 새로 만드는 무한 반복에 빠져 요청을 못 받는다
it('그릴 때마다 새 함수가 들어와도 연결은 한 번만 만들고, 연결되면 요청 받는 탭으로 등록한다', () => {
  const sockets: FakeSocket[] = [];
  const { rerender } = renderHook(
    () =>
      // 일부러 매번 새 함수를 넘긴다 (운영 빌드와 같은 모양)
      useHospitalRealtime(() => {
        const s = new FakeSocket();
        sockets.push(s);
        return s.asSocket();
      }, 7),
    { wrapper },
  );
  rerender();
  rerender();
  expect(sockets).toHaveLength(1);

  act(() => sockets[0].serverConnect());
  rerender();
  expect(sockets).toHaveLength(1);
  expect(sockets[0].emitted).toContainEqual(
    expect.objectContaining({
      event: 'alarm.resume',
      args: [{ shiftId: 7 }, expect.any(Function)],
    }),
  );
});
