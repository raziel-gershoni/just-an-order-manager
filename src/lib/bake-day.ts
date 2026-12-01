import { addDaysStr } from './date-utils';

/**
 * TS twin of `bakeDay` in src/lib/asap.ts: the delivery date, else the mixing
 * day + 1, else null (a בהקדם order nobody has answered yet). Server code
 * imports it from `@/lib/asap`; this file exists so client code can use it
 * without pulling in the database module.
 */
export function bakeDayOf(o: { deliveryDate: string | null; mixingDay?: string | null }): string | null {
  if (o.deliveryDate) return o.deliveryDate;
  return o.mixingDay ? addDaysStr(o.mixingDay, 1) : null;
}
