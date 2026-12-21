'use client';

import { useEffect, useState } from 'react';
import { useApi } from '@/hooks/useApi';
import { useGroup } from '@/hooks/useGroup';
import { useT } from '@/hooks/useLang';
import { useToast } from '@/hooks/useToast';
import { Card } from '@/components/ui/Card';
import { ControlCenterTabs } from '@/components/ui/ControlCenterTabs';
import { LoadError } from '@/components/ui/LoadError';
import { ReminderLog } from '@/components/ui/ReminderLog';
import { Repeat } from 'lucide-react';

/**
 * The automatic weekly-order reminder: its on/off switch and its send log. The
 * template it sends is fixed in code (src/lib/customer-whatsapp.ts).
 */
export default function RemindersPage() {
  const { apiFetch } = useApi();
  const { activeGroupId, activeGroupRole } = useGroup();
  const t = useT();
  const toast = useToast();
  const isBaker = activeGroupRole === 'baker';

  const [recurringEnabled, setRecurringEnabled] = useState(false);
  // Gate the toggle until its own value has loaded, so a tap made before the
  // GET resolves can't be clobbered by the (stale) response landing after it.
  const [groupLoaded, setGroupLoaded] = useState(false);
  // A failed read must not pass for a switch that is OFF.
  const [groupFailed, setGroupFailed] = useState(false);
  const [groupKey, setGroupKey] = useState(0);

  useEffect(() => {
    if (!activeGroupId) return;
    setGroupLoaded(false);
    apiFetch<{ group: { recurringRemindersEnabled: boolean } }>(`/groups/${activeGroupId}`)
      .then((r) => {
        setRecurringEnabled(r.group.recurringRemindersEnabled ?? false);
        setGroupLoaded(true);
      })
      .catch((err) => {
        console.error('[reminders] recurring switch load failed:', err);
        setGroupFailed(true);
      });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGroupId, groupKey]);

  async function toggleRecurring(next: boolean) {
    if (!activeGroupId) return;
    setRecurringEnabled(next); // optimistic
    try {
      await apiFetch(`/groups/${activeGroupId}`, {
        method: 'PATCH',
        body: JSON.stringify({ recurringRemindersEnabled: next }),
      });
    } catch (err) {
      console.error('[reminders] recurring switch save failed:', err);
      setRecurringEnabled(!next);
      toast.error(t('reminders.recurring_toggle_failed'));
    }
  }

  if (isBaker) {
    return (
      <>
        <ControlCenterTabs />
        <div className="p-5 text-sm text-muted-foreground">—</div>
      </>
    );
  }

  return (
    <>
      <ControlCenterTabs />
      <div className="p-5 space-y-4">
        {groupFailed ? (
          <Card>
            <LoadError
              compact
              onRetry={() => {
                setGroupFailed(false);
                setGroupKey((k) => k + 1);
              }}
            />
          </Card>
        ) : (
          <Card className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-2 font-medium text-sm">
                <Repeat className="h-4 w-4 text-primary" />
                {t('reminders.recurring_title')}
              </span>
              <button
                type="button"
                role="switch"
                aria-label={t('reminders.recurring_title')}
                aria-checked={recurringEnabled}
                disabled={!groupLoaded}
                onClick={() => toggleRecurring(!recurringEnabled)}
                className={'relative h-7 w-12 flex-none rounded-full transition-colors disabled:opacity-50 ' + (recurringEnabled ? 'bg-success' : 'bg-muted')}
              >
                <span className={'absolute top-1 h-5 w-5 rounded-full bg-card shadow transition-all ' + (recurringEnabled ? 'start-6' : 'start-1')} />
              </button>
            </div>
            <p className="text-xs text-muted-foreground">{t('reminders.recurring_desc')}</p>
          </Card>
        )}

        <h2 className="pt-2 text-sm font-semibold">{t('reminders.tab_log')}</h2>
        <ReminderLog />
      </div>
    </>
  );
}
