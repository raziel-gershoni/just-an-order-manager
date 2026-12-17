'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { KitchenSheets } from './KitchenSheets';
import { KitchenNotice } from './KitchenNotice';
import { ShabbatScreen } from './ShabbatScreen';
import { useKeepAwake } from '@/hooks/useKeepAwake';
import { t } from '@/lib/i18n';
import { nextChangeIn, shabbatViewAt } from '@/lib/shabbat-view';
// Type-only: the client bundle must never pull in kitchen-sheet (it reaches the database).
import type { KitchenData, KitchenState } from '@/lib/kitchen-sheet';

const POLL_MS = 30_000;
const clock = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' });

/** A paired screen's check, by its cookie. Null once the screen was disconnected from the app. */
async function screenCheck(have: string): Promise<KitchenState | null> {
  const res = await fetch(`/api/kitchen/state?have=${encodeURIComponent(have)}`, { cache: 'no-store' });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`status ${res.status}`);
  return (await res.json()) as KitchenState;
}

/**
 * The kitchen screen: shows the sheets and keeps them current and the phone
 * awake. The sheets live in this component's state, fed by /api/kitchen/state,
 * so a failed check can only ever leave the last good sheets on screen — the
 * page itself is never re-requested except for a new deploy.
 *
 * Every 30 s, and at once when the page is shown again or the network returns,
 * it sends the stamp it holds. The server answers with a bare stamp when
 * nothing changed and with the new data when something did. The held stamp
 * moves only with data that arrived, so a lost reply is asked for again.
 *
 * `preview` is the app's view of it (/miniapp/settings/kitchen): the checks go
 * through that function, behind the app's login, and the phone it runs on is
 * not a kitchen screen, so it is never kept awake, never shown as
 * disconnected, and not reloaded for a new deploy (the app isn't either).
 * Pass a stable function: a new one restarts the 30 s timer.
 */
export function KitchenScreen({
  data: initial,
  stamp,
  epoch,
  renderedAt,
  preview,
}: {
  data: KitchenData;
  stamp: string;
  epoch: string;
  renderedAt: string;
  preview?: (have: string) => Promise<KitchenState>;
}) {
  const [data, setData] = useState(initial);
  // The server's render time, so the server render and hydration print the same minute.
  const [lastOk, setLastOk] = useState(() => new Date(renderedAt));
  const [offline, setOffline] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const stampRef = useRef(stamp);
  // Starts from the server's render time so hydration matches, then follows the phone's clock.
  const [now, setNow] = useState(() => Date.parse(renderedAt));

  // A disconnected screen has nothing left to show, so it may sleep again.
  useKeepAwake(!preview && !disconnected);

  // The same element while the data is the same, so the clock below (a re-render
  // at least once a minute while the Shabbat mode is on) never re-renders the sheets.
  const sheets = useMemo(() => <KitchenSheets data={data} />, [data]);

  // The Shabbat view follows the phone's clock: look again at the next start,
  // end, sunset or listed time (src/lib/shabbat-view.ts), at least once a minute.
  // Polling (below) is unchanged on Shabbat.
  const blocks = data.shabbat?.blocks;
  useEffect(() => {
    if (!blocks) return;
    let timer = 0;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      timer = window.setTimeout(tick, nextChangeIn(blocks, current));
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [blocks]);

  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    async function check() {
      if (stopped || inFlight) return;
      inFlight = true;
      try {
        const reply = await (preview ?? screenCheck)(stampRef.current);
        if (reply === null) {
          // Disconnected from the app: show the notice and stop asking.
          stop();
          setDisconnected(true);
          return;
        }
        if (!preview && reply.epoch !== epoch) {
          // A new deploy: this page's code is out of date. We just got an answer, so we are online.
          console.warn('[kitchen] a new version is live; reloading');
          window.location.reload();
          return;
        }
        if (reply.data) {
          stampRef.current = reply.stamp;
          setData(reply.data);
        }
        setOffline(false);
        setLastOk(new Date());
      } catch (err) {
        console.warn('[kitchen] check failed:', err instanceof Error ? err.message : err);
        setOffline(true);
      } finally {
        inFlight = false;
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    function stop() {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', check);
    }
    const timer = window.setInterval(check, POLL_MS);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', check);
    return stop;
  }, [epoch, preview]);

  if (disconnected) return <KitchenNotice title="kitchen.disconnected_title" />;
  const shabbat = data.shabbat ? shabbatViewAt(data.shabbat.blocks, now) : null;
  if (data.shabbat && shabbat) return <ShabbatScreen view={shabbat} credits={data.shabbat.credits} />;
  const time = clock.format(lastOk);
  return (
    <>
      {sheets}
      <div className="dock">
        {/* Counts only: past days are not on the sheets, so an order left open on one would
            otherwise vanish, and approving happens in the app (or the Telegram nudge). */}
        {data.awaitingApproval > 0 && (
          <p className="awaiting" role="status">
            {data.awaitingApproval === 1 ? (
              <span>{t('notify.pending_one')}</span>
            ) : (
              <>
                <strong>{data.awaitingApproval}</strong>
                <span>{t('notify.pending_many')}</span>
              </>
            )}
          </p>
        )}
        {(data.overdue > 0 || data.awaitingApproval > 0) && (
          <p className="attention" role="status">
            {data.overdue > 0 && (
              <strong>
                {data.overdue === 1 ? t('notify.overdue_one') : t('notify.overdue_many').replace('{n}', String(data.overdue))}
              </strong>
            )}{' '}
            <span>{t('notify.open_orders_tab')}</span>
          </p>
        )}
        <footer className={offline ? 'live live-off' : 'live'} role="status" aria-live="polite">
          {t(offline ? 'kitchen.offline' : 'kitchen.updated_at').replace('{time}', time)}
        </footer>
      </div>
    </>
  );
}
