import { bakeDayOf } from './bake-day';
import { formatDateRelative } from './date-utils';
import { t } from './i18n';

export interface DatedOrder {
  id: number;
  deliveryDate: string | null;
  /** The mixing day a baker answered a בהקדם order with (its baking day is the day after). */
  mixingDay?: string | null;
  status?: string;
  totalQuantity?: number;
}

export interface OrderGroup<T> {
  key: string;
  label: string;
  loaves: number;
  items: T[];
}

export interface GroupingOptions {
  /** The bakery's calendar day, from the server (never the device clock). */
  today: string;
  /** Which way the list reads: soonest first (open orders) or latest first (history). */
  order: 'soonest' | 'latest';
}

export const ASAP_GROUP_KEY = '__asap__';

const CLOSED = ['delivered', 'cancelled'];
const byId = <T extends { id: number }>(a: T, b: T) => a.id - b.id;

/**
 * Group orders by baking day (src/lib/asap.ts `bakeDayOf`): the delivery date,
 * or for an answered בהקדם order the day after its mixing day. The days come in
 * the list's reading order (soonest or latest first, whatever order the rows
 * came in), each group with its label and loaf total. Rows keep their input
 * order within a day, except that the answered בהקדם orders lead it, by id.
 *
 * Open orders with no baking day yet (בהקדם, not answered) form one בהקדם group
 * just before today (where today would be when nothing bakes today). Closed
 * undated orders (cancelled, old delivered rows) have no baking day either and
 * share that group.
 */
export function groupByDeliveryDate<T extends DatedOrder>(
  orders: T[],
  lang: 'en' | 'he',
  opts: GroupingOptions
): OrderGroup<T>[] {
  const { today, order } = opts;
  const dated = new Map<string, T[]>();
  const answered = new Map<string, T[]>();
  const asapItems: T[] = [];
  for (const o of orders) {
    const closed = !!o.status && CLOSED.includes(o.status);
    const day = o.deliveryDate ?? (closed ? null : bakeDayOf(o));
    if (day == null) {
      asapItems.push(o);
      continue;
    }
    const into = o.deliveryDate ? dated : answered;
    const bucket = into.get(day);
    if (bucket) bucket.push(o);
    else into.set(day, [o]);
  }
  // yyyy-MM-dd strings sort as dates.
  const keys = [...new Set([...dated.keys(), ...answered.keys()])].sort();
  if (order === 'latest') keys.reverse();
  // Where today sits, or would sit, in this list's reading order.
  const todayAt = () => {
    const i = keys.indexOf(today);
    if (i !== -1) return i;
    const after = keys.findIndex((k) => (order === 'soonest' ? k > today : k < today));
    return after === -1 ? keys.length : after;
  };
  if (asapItems.length > 0) keys.splice(todayAt(), 0, ASAP_GROUP_KEY);
  return keys.map((key) => {
    const items =
      key === ASAP_GROUP_KEY ? asapItems.sort(byId) : [...(answered.get(key) ?? []).sort(byId), ...(dated.get(key) ?? [])];
    return {
      key,
      label: key === ASAP_GROUP_KEY ? t('delivery.asap', lang) : formatDateRelative(key, lang),
      loaves: items.reduce((sum, o) => sum + (o.totalQuantity ?? 0), 0),
      items,
    };
  });
}

/**
 * The items line for a row: a בהקדם order outside the בהקדם group says so first. It follows the
 * order's type, not its date, so one delivered today (its date stamped) keeps the tag, as on the kitchen's badge.
 */
export function rowItemsLine(o: { deliveryType: string }, itemsSummary: string, groupKey: string, lang: 'en' | 'he'): string {
  return o.deliveryType === 'asap' && groupKey !== ASAP_GROUP_KEY ? `${t('delivery.asap', lang)} · ${itemsSummary}` : itemsSummary;
}
