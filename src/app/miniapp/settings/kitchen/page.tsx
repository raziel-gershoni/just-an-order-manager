'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi } from '@/hooks/useApi';
import { useGroup } from '@/hooks/useGroup';
import { useT } from '@/hooks/useLang';
import { PageHeader } from '@/components/ui/PageHeader';
import { LoadError } from '@/components/ui/LoadError';
import { KitchenScreen } from '@/components/kitchen/KitchenScreen';
import { SHEET_CSS } from '@/app/print/orders/sheet-css';
import { KITCHEN_CSS } from '@/app/kitchen/kitchen-css';
// Type-only: the client bundle must never pull in kitchen-sheet (it reaches the database).
import type { KitchenData, KitchenState } from '@/lib/kitchen-sheet';

/*
 * The screen's own stylesheet, with the page's scroll moved into this box: it
 * covers the app's tab bar, sits under the back header, and is the column the
 * screen's sticky day band and bottom line follow, as the page itself is on
 * the phone. The notice and Shabbat views fill the box rather than the whole
 * window, which the header already takes part of; `auto` (not 0) lets a
 * Shabbat view taller than a short box grow and scroll with its bottom padding.
 */
const PREVIEW_CSS = `
.kitchen-preview {
  flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain;
  display: flex; flex-direction: column;
  background: var(--ground); color: var(--ink);
  font-family: var(--font-assistant), system-ui, sans-serif;
}
.kitchen-preview .notice, .kitchen-preview .shabbat { min-height: auto; }
.kitchen-preview .live { padding-bottom: calc(10px + var(--safe-bottom)); }
.kitchen-preview .shabbat { padding-bottom: calc(12px + var(--safe-bottom)); }
`;

interface Loaded {
  data: KitchenData;
  stamp: string;
  epoch: string;
  renderedAt: string;
}

/**
 * What the kitchen screen shows right now, for owners and managers: the
 * screen's own component, fed from the same saved copy through the app's login
 * (GET /api/groups/[id]/kitchen), so it can't differ from the phone. This
 * phone is not paired, so a disconnect doesn't touch it. Like the screen it
 * checks again every 30 s; unlike it, it lets the phone sleep.
 */
export default function KitchenPreviewPage() {
  const t = useT();
  const { apiFetch } = useApi();
  const { activeGroupId } = useGroup();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState(false);

  // apiFetch is a new function on every render; the screen needs a stable
  // check (a new one restarts its timer), so it reads the latest one from here.
  const apiRef = useRef(apiFetch);
  useEffect(() => {
    apiRef.current = apiFetch;
  });

  const check = useCallback(
    async (have: string) => {
      try {
        return await apiRef.current<KitchenState>(`/groups/${activeGroupId}/kitchen?have=${encodeURIComponent(have)}`);
      } catch (err) {
        // The app's login lasts an hour (src/lib/telegram-auth.ts). After that
        // every check is refused until the app is reopened, which no retry can
        // fix, so say that and stop checking instead of showing "no connection".
        if ((err as { status?: number }).status === 401) {
          console.warn('[kitchen] preview stopped: the app login expired');
          setExpired(true);
        }
        throw err;
      }
    },
    [activeGroupId]
  );

  const load = useCallback(async () => {
    try {
      // No copy held yet: an empty stamp never matches, so the data comes back.
      const state = await check('');
      if (!state.data) throw new Error('the reply carried no data');
      setLoaded({ data: state.data, stamp: state.stamp, epoch: state.epoch, renderedAt: new Date().toISOString() });
      setFailed(false);
    } catch (err) {
      console.error('[kitchen] preview load failed:', err);
      setFailed(true);
    }
  }, [check]);

  useEffect(() => {
    if (activeGroupId) void load();
  }, [activeGroupId, load]);

  return (
    <div className="app-panel z-50 flex flex-col bg-background">
      <PageHeader title={t('kitchen.preview_title')} />
      {expired ? (
        <p className="p-4 text-sm text-muted-foreground" role="status">
          {t('kitchen.preview_expired')}
        </p>
      ) : failed ? (
        <div className="p-4">
          <LoadError onRetry={load} />
        </div>
      ) : loaded ? (
        <div className="kitchen-preview">
          <style>{SHEET_CSS + KITCHEN_CSS + PREVIEW_CSS}</style>
          <KitchenScreen {...loaded} preview={check} />
        </div>
      ) : (
        <div className="p-4" role="status" aria-label={t('general.loading')}>
          <div className="h-40 rounded-xl bg-muted animate-pulse" />
        </div>
      )}
    </div>
  );
}
