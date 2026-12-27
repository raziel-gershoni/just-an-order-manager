'use client';

import { useEffect, useState } from 'react';
import { ChevronRight, Repeat, ScrollText } from 'lucide-react';
import { useApi } from '@/hooks/useApi';
import { useToast } from '@/hooks/useToast';
import { useT } from '@/hooks/useLang';
import { useBackButton } from '@/hooks/useBackButton';
import { cn } from '@/lib/utils';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { ReminderLog } from '@/components/ui/ReminderLog';

/**
 * The automatic weekly-order reminder on the settings screen: its on/off switch
 * and a button that opens the send log over the screen. The template it sends
 * is fixed in code (src/lib/customer-whatsapp.ts). Owners and managers only;
 * the API refuses everyone else for both.
 *
 * `initialEnabled` is null until the settings page has loaded the group; the
 * switch waits for it, so a tap can't be overwritten by the load landing after.
 */
export function RecurringRemindersCard({ groupId, initialEnabled }: { groupId: number; initialEnabled: boolean | null }) {
  const { apiFetch } = useApi();
  const toast = useToast();
  const t = useT();
  const [enabled, setEnabled] = useState<boolean | null>(initialEnabled);
  const [logOpen, setLogOpen] = useState(false);
  useEffect(() => setEnabled(initialEnabled), [initialEnabled]);

  async function toggle(next: boolean) {
    const prev = enabled;
    setEnabled(next);
    try {
      await apiFetch(`/groups/${groupId}`, { method: 'PATCH', body: JSON.stringify({ recurringRemindersEnabled: next }) });
    } catch (err) {
      console.error('[reminders] recurring switch save failed:', err);
      setEnabled(prev);
      toast.error(t('settings.save_failed'));
    }
  }

  return (
    <section>
      <h2 className="font-semibold text-sm text-muted-foreground uppercase tracking-wide mb-2">{t('reminders.title')}</h2>
      <Card>
        <div className="flex items-center justify-between mb-1">
          <span className="flex items-center gap-2 font-medium">
            <Repeat className="h-4 w-4 text-primary" />
            {t('reminders.recurring_title')}
          </span>
          <button
            type="button"
            role="switch"
            aria-label={t('reminders.recurring_title')}
            aria-checked={enabled === true}
            disabled={enabled === null}
            onClick={() => toggle(!enabled)}
            className={'relative h-7 w-12 flex-none rounded-full transition-colors disabled:opacity-50 ' + (enabled ? 'bg-success' : 'bg-muted')}
          >
            <span className={'absolute top-1 h-5 w-5 rounded-full bg-card shadow transition-all ' + (enabled ? 'start-6' : 'start-1')} />
          </button>
        </div>
        <p className="text-xs text-muted-foreground mb-3">{t('reminders.recurring_desc')}</p>
        <Button size="sm" variant="outline" onClick={() => setLogOpen(true)}>
          <ScrollText className="h-4 w-4" />
          {t('reminders.log')}
        </Button>
      </Card>
      {logOpen && <ReminderLogSheet onClose={() => setLogOpen(false)} />}
    </section>
  );
}

/** The send log, full screen over settings, like the catalogue's bread sheet. */
function ReminderLogSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const nativeBack = useBackButton(onClose);
  return (
    <div role="dialog" aria-label={t('reminders.log')} className="app-panel z-50 animate-fade-in overflow-y-auto bg-background pb-24">
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-card/50 px-2 py-2 backdrop-blur-sm">
        {!nativeBack && (
          <button
            type="button"
            aria-label={t('general.back')}
            className="flex h-11 w-11 shrink-0 items-center justify-center"
            onClick={onClose}
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        )}
        <h1 className={cn('truncate text-lg font-bold', nativeBack && 'px-2 py-1')}>{t('reminders.log')}</h1>
      </div>
      <div className="p-4">
        <ReminderLog />
      </div>
    </div>
  );
}
