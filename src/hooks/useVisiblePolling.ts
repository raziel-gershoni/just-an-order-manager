'use client';

import { useCallback, useEffect, useRef } from 'react';

export interface PollState {
  inFlight: boolean;
  hidden: boolean;
  dueAt: number;
  now: number;
  /** The page was hidden since the last check and is visible now. */
  wasHidden: boolean;
  /** The poll was told to stop (its answer was a login that expired, a refusal): nothing starts again. */
  stopped?: boolean;
}

/**
 * The one scheduling decision of a poll: never start one after a stop, never
 * while another is in flight, never while the page is hidden, and otherwise start when it is due or
 * when the page has just come back (one immediate refresh, not a wait).
 */
export function nextPollAction(s: PollState): 'wait' | 'fire' {
  if (s.stopped || s.inFlight || s.hidden) return 'wait';
  return s.wasHidden || s.now >= s.dueAt ? 'fire' : 'wait';
}

/**
 * How long to wait after a call ends before the next one: until it is due, but
 * at once when the page was hidden and came back while that call was still in
 * flight (the return's refresh was held back, it must not wait a whole interval).
 */
export function delayAfterCall(s: { wasHidden: boolean; hidden: boolean; dueAt: number; now: number }): number {
  if (s.wasHidden && !s.hidden) return 0;
  return Math.max(0, s.dueAt - s.now);
}

/** Tells a running call whether its answer still counts: false after unmount or once `deps` changed. */
export type IsCurrent = () => boolean;

/** What a poll function answers: nothing, or 'stop' to end the polling for good (until `deps` change or the page reloads). */
export type PollResult = void | 'stop';

/** The parts of Telegram's WebApp object the polling reads (all optional: a plain browser has none). */
export interface TelegramActive {
  isActive?: boolean;
  onEvent?: (event: string, cb: () => void) => void;
  offEvent?: (event: string, cb: () => void) => void;
}

/** The two things that make the page "not here": the browser hides it, or Telegram minimised the mini app (Bot API 8.0). */
export function isPageHidden(doc: { hidden: boolean }, tg: TelegramActive | null | undefined): boolean {
  return doc.hidden || tg?.isActive === false;
}

/** Runs `fn`; a synchronous throw becomes a rejection, so the caller's bookkeeping (in flight, next timer) always runs. */
export function callSafely(fn: (isCurrent: IsCurrent) => Promise<PollResult>, isCurrent: IsCurrent): Promise<PollResult> {
  try {
    return fn(isCurrent);
  } catch (err) {
    return Promise.reject(err);
  }
}

/** What the poller needs from its surroundings; the hook passes the real page, a check passes a stand-in. */
export interface PollEnv {
  doc: { hidden: boolean; addEventListener: (t: string, cb: () => void) => void; removeEventListener: (t: string, cb: () => void) => void };
  tg?: TelegramActive | null;
}

/**
 * The polling loop itself. `fn` runs one request at a time, every `intervalMs`
 * while the page is visible and active; coming back is one immediate call.
 * `fn` answering 'stop' ends it: no timer is left, the listeners come off and
 * nothing starts again (kick does nothing). `end` does the same from outside.
 */
export function startPolling(
  fn: (isCurrent: IsCurrent) => Promise<PollResult>,
  intervalMs: number,
  env: PollEnv
): { kick: () => void; end: () => void } {
  const { doc } = env;
  let alive = true;
  let stopped = false;
  let inFlight = false;
  let dueAt = 0; // immediate first call
  let wasHidden = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const hiddenNow = () => isPageHidden(doc, env.tg);

  function schedule(ms: number) {
    if (!alive || stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(tick, ms);
  }

  function tick() {
    if (!alive || stopped) return;
    if (hiddenNow()) {
      // No timer runs while hidden; the visibility listeners start it again.
      wasHidden = true;
      return;
    }
    const action = nextPollAction({ inFlight, hidden: false, dueAt, now: Date.now(), wasHidden, stopped });
    if (action === 'fire') {
      wasHidden = false;
      inFlight = true;
      dueAt = Date.now() + intervalMs;
      callSafely(fn, () => alive)
        .then((result) => {
          if (result === 'stop') stop();
        })
        .catch((err) => console.error('[poll] request failed:', err))
        .finally(() => {
          inFlight = false;
          // One timer, for the next due time (at once when a refresh was asked for meanwhile).
          schedule(delayAfterCall({ wasHidden, hidden: hiddenNow(), dueAt, now: Date.now() }));
        });
      return;
    }
    // Not due yet: one timer for the due time. While a call is in flight its end sets the timer.
    if (!inFlight) schedule(Math.max(0, dueAt - Date.now()));
  }

  const onVisibility = () => {
    if (hiddenNow()) wasHidden = true;
    else tick();
  };
  const onDeactivated = () => {
    wasHidden = true;
  };

  function detach() {
    if (timer) clearTimeout(timer);
    timer = null;
    doc.removeEventListener('visibilitychange', onVisibility);
    env.tg?.offEvent?.('activated', onVisibility);
    env.tg?.offEvent?.('deactivated', onDeactivated);
  }
  function stop() {
    stopped = true;
    detach();
  }

  doc.addEventListener('visibilitychange', onVisibility);
  env.tg?.onEvent?.('activated', onVisibility);
  env.tg?.onEvent?.('deactivated', onDeactivated);
  tick();
  return {
    kick: () => {
      dueAt = 0;
      tick();
    },
    end: () => {
      alive = false;
      stop();
    },
  };
}

/**
 * Calls `fn` every `intervalMs` while the page is visible (and, inside
 * Telegram, not minimised), one request at a time. Returns to visible = one
 * immediate call. Changing `deps` restarts it (with an immediate call). `fn`
 * owns its errors and should ignore an answer or an error once `isCurrent()`
 * is false; a rejection is logged here and never stops the polling; answering
 * 'stop' does. Nothing runs after unmount.
 * `refreshNow` asks for an immediate call (after a send); it waits if one is in flight.
 */
export function useVisiblePolling(
  fn: (isCurrent: IsCurrent) => Promise<PollResult>,
  intervalMs: number,
  deps: unknown[]
): { refreshNow: () => void } {
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });
  const kick = useRef<() => void>(() => {});

  const depsKey = deps;
  useEffect(() => {
    const tg = (window as unknown as { Telegram?: { WebApp?: TelegramActive } }).Telegram?.WebApp ?? null;
    const poller = startPolling((isCurrent) => fnRef.current(isCurrent), intervalMs, { doc: document, tg });
    kick.current = poller.kick;
    return () => {
      poller.end();
      kick.current = () => {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...depsKey]);

  const refreshNow = useCallback(() => kick.current(), []);
  return { refreshNow };
}
