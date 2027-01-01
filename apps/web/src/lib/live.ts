import { frames, getToken, onToken } from './api';

/**
 * One live connection per browser, shared by every T-Cap tab. Read with `fetch`, not with EventSource:
 * that can't send a header, and a token in the address ends up in the log of every proxy on the way.
 *
 * Why: browsers allow 6 HTTP/1.1 connections per host. Each tab used to hold its own
 * stream open forever, so with 6 tabs open every other request (API calls, fonts) waited
 * in line indefinitely and the app froze.
 *
 * How: tabs elect a leader with the Web Locks API. The leader holds the lock for as long as it
 * lives, opens the single stream and repeats every event to the other tabs over a
 * BroadcastChannel. When the leader tab closes, the browser releases its lock and the next tab
 * in line takes over. After any (re)connect, every tab is told to refresh, so events missed
 * during a hand-over or a network drop can't leave stale screens.
 */
/** Something changed. What exactly, you ask for. */
export interface LiveEvent {
  type: string;
}
export type LiveMessage = { kind: 'event'; event: LiveEvent } | { kind: 'status'; connected: boolean } | { kind: 'resync' };
type Listener = (m: LiveMessage) => void;

const listeners = new Set<Listener>();
let started = false;
let connected = false;
let channel: BroadcastChannel | null = null;

const emit = (m: LiveMessage) => {
  if (m.kind === 'status') connected = m.connected;
  listeners.forEach((l) => l(m));
};

/** The server ends a stream when its token stops being good, so a new token opens a new one. */
function openStream(onMessage: (m: LiveMessage) => void) {
  let line = connect(onMessage);
  onToken(() => {
    line.stop();
    line = connect(onMessage);
  });
  return () => line.wake();
}
/** The server says something at least every 15 seconds. Silence for this long: the line is dead, whatever the browser thinks. */
const SILENT_MS = 45_000;
function connect(onMessage: (m: LiveMessage) => void) {
  let stopped = false;
  let ctrl = new AbortController();
  let last = 0;
  let goOn = () => {};
  void (async () => {
    for (let wait = 1000; !stopped; wait = Math.min(wait * 2, 15_000)) {
      ctrl = new AbortController();
      const mine = ctrl;
      let silence = 0;
      const heard = () => {
        clearTimeout(silence);
        last = Date.now();
        silence = window.setTimeout(() => mine.abort(), SILENT_MS);
      };
      try {
        const res = await fetch('/api/events/stream', { headers: getToken() ? { authorization: `Bearer ${getToken()}` } : {}, signal: ctrl.signal });
        if (res.status === 401 || res.status === 403) stopped = true; // until there is another token
        else if (res.ok && res.body) {
          wait = 500;
          heard();
          onMessage({ kind: 'status', connected: true });
          onMessage({ kind: 'resync' });
          await frames<LiveEvent>(res.body, (e) => !mine.signal.aborted && e.type !== 'hello' && onMessage({ kind: 'event', event: e }), heard);
        }
      } catch {
        /* the server is away for a moment, or the network */
      }
      clearTimeout(silence);
      if (!(stopped && mine.signal.aborted)) onMessage({ kind: 'status', connected: false });
      if (!stopped) {
        await new Promise<void>((r) => {
          goOn = r;
          setTimeout(r, wait);
        });
        goOn = () => {};
      }
    }
  })();
  return {
    stop() {
      stopped = true;
      ctrl.abort();
    },
    /** Someone looks at T-Cap again. Browsers slow the clocks of hidden tabs down, so don't wait for ours. */
    wake() {
      if (last && Date.now() - last > 20_000) ctrl.abort(); // it should have said something by now
      goOn();
    },
  };
}
const onLook = (fn: () => void) => document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && fn());

function start() {
  if (started) return;
  started = true;
  const canShare = typeof BroadcastChannel !== 'undefined' && typeof navigator !== 'undefined' && !!navigator.locks;
  if (!canShare) {
    onLook(openStream(emit)); // older browsers: one stream per tab, as before
    return;
  }
  channel = new BroadcastChannel('tcap-live');
  let leader = false;
  let wake = () => {};
  // The tab that listens for all of them may be a hidden one.
  onLook(() => (leader ? wake() : channel!.postMessage({ kind: 'wake' })));
  channel.onmessage = (m) => {
    const data = m.data as LiveMessage | { kind: 'ask-status' } | { kind: 'wake' };
    if (data.kind === 'wake') return wake();
    if (data.kind === 'ask-status') {
      if (leader) channel!.postMessage({ kind: 'status', connected });
      return;
    }
    emit(data);
  };
  channel.postMessage({ kind: 'ask-status' }); // a new tab learns the current state at once
  void navigator.locks.request('tcap-live', () => {
    leader = true;
    const share = (m: LiveMessage) => {
      emit(m);
      channel!.postMessage(m);
    };
    wake = openStream(share);
    // Hold the lock until this tab goes away.
    return new Promise<void>(() => {});
  });
}

/** Listen to the shared live stream. Returns an unsubscribe function. */
export function subscribeLive(fn: Listener) {
  start();
  listeners.add(fn);
  fn({ kind: 'status', connected });
  return () => listeners.delete(fn);
}
