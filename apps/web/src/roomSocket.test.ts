import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LONG_HIDDEN_MS, SILENT_MS, type Connection } from './live';
import { openRoomSocket } from './roomSocket';

class FakeSocket {
  static all: FakeSocket[] = [];
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor() { FakeSocket.all.push(this); }
  close() { this.closed = true; } // a dead connection: the close event does not come
  hello() { this.onmessage?.({ data: JSON.stringify({ type: 'hello', matchId: 'demo', lastSeq: 1, serverTime: '2026-12-25T00:00:00.000Z', replay: 0 }) }); }
}

const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
const show = (state: string) => { page.visibilityState = state; page.dispatchEvent(new Event('visibilitychange')); };
let stop: () => void;
const onOpen = vi.fn<() => void>();
const onStatus = vi.fn<(c: Connection) => void>();
beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  vi.stubGlobal('WebSocket', FakeSocket);
  vi.stubGlobal('document', page);
  vi.stubGlobal('navigator', { onLine: true });
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { protocol: 'http:', host: 'x' } }));
  onOpen.mockClear();
  onStatus.mockClear();
  stop = openRoomSocket('demo', { onMessage: () => undefined, onOpen, onStatus });
  FakeSocket.all[0]!.hello();
});
afterEach(() => {
  stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('room socket', () => {
  it('replaces a connection that has gone silent, without waiting for its close event', () => {
    vi.advanceTimersByTime(SILENT_MS - 1);
    expect(FakeSocket.all).toHaveLength(1);
    vi.advanceTimersByTime(2000);
    expect(onStatus).toHaveBeenLastCalledWith('reconnecting');
    expect(FakeSocket.all.map((s) => s.closed)).toEqual([true, false]);
    FakeSocket.all[1]!.hello();
    expect(onStatus).toHaveBeenLastCalledWith('live');
    expect(onOpen).toHaveBeenCalledTimes(2); // the caller refetches what it missed
  });

  it('opens a new connection when the page comes back after a long time in the background', () => {
    show('hidden');
    vi.setSystemTime(Date.now() + LONG_HIDDEN_MS);
    show('visible');
    expect(FakeSocket.all.map((s) => s.closed)).toEqual([true, false]);
  });

  it('keeps the connection after a short time in the background', () => {
    show('hidden');
    vi.setSystemTime(Date.now() + LONG_HIDDEN_MS - 1);
    show('visible');
    expect(FakeSocket.all).toHaveLength(1);
  });
});
