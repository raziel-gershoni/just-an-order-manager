'use client';

import { X } from 'lucide-react';
import { useT } from '@/hooks/useLang';
import { DatePicker } from '@/components/ui/DatePicker';
import { addDaysStr, formatWeekdayShort, todayStr } from '@/lib/date-utils';
import { MIXING_PICK_DAYS } from '@/lib/mixing-pick';
import { cn } from '@/lib/utils';

/**
 * The order screen's "יום לישה" row for an open בהקדם order with no date: the
 * answered mixing day and the baking day after it (or "not set yet"), and, for
 * whoever may edit, a picker that saves on change and an X that takes the
 * answer back. The picker runs from yesterday to MIXING_PICK_DAYS ahead and
 * greys out the days the no-mixing-on-an-eve rule forbids. Drivers see the
 * text only.
 */
export function MixingRow({
  mixingDay,
  answeredBy,
  forbidden,
  canEdit,
  saving,
  onPick,
  onClear,
}: {
  mixingDay: string | null;
  answeredBy: string | null;
  forbidden: string[];
  canEdit: boolean;
  saving: boolean;
  onPick: (day: string) => void;
  onClear: () => void;
}) {
  const t = useT();
  const today = todayStr();
  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-3">
        <span className="text-sm text-muted-foreground">{t('mixing.row_title')}</span>
        <div className="min-w-0 text-end">
          <div className="font-medium">
            {mixingDay
              ? t('mixing.row_days')
                  .replace('{mix}', formatWeekdayShort(mixingDay))
                  .replace('{bake}', formatWeekdayShort(addDaysStr(mixingDay, 1)))
              : t('mixing.row_unset')}
          </div>
          {mixingDay && answeredBy && (
            <div className="text-xs text-muted-foreground">{t('mixing.row_by').replace('{name}', answeredBy)}</div>
          )}
        </div>
      </div>
      {canEdit && (
        <div className="flex items-center gap-2">
          <DatePicker
            value={mixingDay ?? ''}
            onChange={onPick}
            min={addDaysStr(today, -1)}
            max={addDaysStr(today, MIXING_PICK_DAYS)}
            disabled={forbidden}
            className={cn('flex-1', saving && 'pointer-events-none opacity-60')}
          />
          {mixingDay && (
            <button
              type="button"
              onClick={onClear}
              disabled={saving}
              aria-label={t('mixing.row_clear')}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-input bg-card text-muted-foreground transition-colors hover:text-destructive disabled:opacity-50"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
