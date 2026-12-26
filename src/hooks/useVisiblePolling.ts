'use client';

import { useCallback, useEffect, useRef } from 'react';

export interface PollState {
  inFlight: boolean;
  hidden: boolean;
  dueAt: number;
  now: number;
  /** The page was hidden since the last check and is visible now. */
  wasHidden: boolean;
}

/**
 * The one scheduling decision of a poll: never start one while another is in
 * flight, never while the page is hidden, and otherwise start when it is due or
 * when the page has just come back (one immediate refresh, not a wait).
 */
export function nextPollAction(s: PollState): 'wait' | 'fire' {
  if (s.inFlight || s.hidden) return 'wait';
  return s.wasHidden || s.now >= s.dueAt ? 'fire' : 'wait';
}

const TICK_MS = 1000;

/**
 * Calls `fn` every `intervalMs` while the page is visible, one request at a
 * time. Returns to visible = one immediate call. Changing `deps` restarts it
 * (with an immediate call). `fn` owns its errors: a rejection is logged here
 * and never stops the polling. Nothing runs after unmount.
 * `refreshNow` asks for an immediate call (after a send); it waits if one is in flight.
 */
export function useVisiblePolling(
  fn: () => Promise<void>,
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
    let alive = true;
    let inFlight = false;
    let dueAt = 0; // immediate first call
    let wasHidden = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    function schedule(ms: number) {
      if (!alive) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(tick, ms);
    }

    function tick() {
      if (!alive) return;
      const hidden = document.hidden;
      if (hidden) {
        // No timer runs while hidden; the visibilitychange listener starts it again.
        wasHidden = true;
        return;
      }
      const action = nextPollAction({ inFlight, hidden, dueAt, now: Date.now(), wasHidden });
      if (action === 'fire') {
        wasHidden = false;
        inFlight = true;
        dueAt = Date.now() + intervalMs;
        fnRef.current()
          .catch((err) => console.error('[poll] request failed:', err))
          .finally(() => {
            inFlight = false;
            schedule(TICK_MS);
          });
        return;
      }
      schedule(inFlight ? TICK_MS : Math.min(TICK_MS, Math.max(50, dueAt - Date.now())));
    }

    function onVisibility() {
      if (document.hidden) wasHidden = true;
      else tick();
    }

    kick.current = () => {
      dueAt = 0;
      tick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      kick.current = () => {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intervalMs, ...depsKey]);

  const refreshNow = useCallback(() => kick.current(), []);
  return { refreshNow };
}
