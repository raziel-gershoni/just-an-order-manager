import { t } from './i18n';

export type ScheduleCheck =
  | { ok: true }
  | { ok: false; code: 'date_required' | 'asap_not_recurring' };

/** A real calendar day written yyyy-MM-dd ("2026-02-30" and "2026-13-40" are not). */
export function isCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}

/**
 * The one check of an order's schedule, run by POST and PATCH on the order as it
 * will be after the save: an order that isn't בהקדם needs a real delivery date,
 * and a בהקדם order never repeats weekly. Pure.
 */
export function checkOrderSchedule(s: {
  deliveryType: string;
  deliveryDate: string | null;
  isRecurring: boolean;
}): ScheduleCheck {
  if (s.deliveryType !== 'asap' && !(s.deliveryDate && isCalendarDay(s.deliveryDate))) {
    return { ok: false, code: 'date_required' };
  }
  if (s.deliveryType === 'asap' && s.isRecurring) return { ok: false, code: 'asap_not_recurring' };
  return { ok: true };
}

/** The error text of a refused schedule, for the route's 400. */
export function scheduleError(code: 'date_required' | 'asap_not_recurring'): string {
  return t(code === 'date_required' ? 'orders.err_date_required' : 'orders.err_asap_not_recurring');
}
