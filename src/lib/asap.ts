import { and, eq, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { db } from '@/db';
import { groups, orders } from '@/db/schema';
import { addDaysStr } from '@/lib/date-utils';

/**
 * Where בהקדם orders (open, no delivery date) appear. One switch per bakery
 * decides it for every view that shows orders by day: the home screen, the
 * baker tab, print, the kitchen screen and the Telegram texts read it here,
 * and the mini-app lists get it from their API (src/lib/order-grouping.ts).
 */
export interface OrderDisplay {
  asapInToday: boolean;
  kitchenShowRecipe: boolean;
}

export async function getOrderDisplay(groupId: number): Promise<OrderDisplay> {
  const [row] = await db
    .select({ asapInToday: groups.asapInToday, kitchenShowRecipe: groups.kitchenShowRecipe })
    .from(groups)
    .where(eq(groups.id, groupId))
    .limit(1);
  return { asapInToday: row?.asapInToday ?? false, kitchenShowRecipe: row?.kitchenShowRecipe ?? true };
}

/**
 * The day an order is baked: its delivery date, or for an answered בהקדם order
 * the day after its mixing day. A Postgres `date`, null while unanswered.
 */
export const bakeDay: SQL = sql`coalesce(${orders.deliveryDate}, ${orders.mixingDay} + 1)`;

/** `bakeDay` as text, for selects (a SQL date returned to JS is cast to text). */
export const bakeDayText: SQL<string | null> = sql<string | null>`(${bakeDay})::text`;

/** Orders baked on `day` (a yyyy-mm-dd Israel day). Callers add their own status rules. */
export function bakesOn(day: string): SQL {
  return sql`${bakeDay} = ${day}::date`;
}

/** A בהקדם order still waiting for its mixing day: open, no date, no answer. */
export function unansweredAsap(): SQL {
  return and(
    eq(orders.deliveryType, 'asap'),
    isNull(orders.deliveryDate),
    isNull(orders.mixingDay),
    notInArray(orders.status, ['delivered', 'cancelled']),
  )!;
}

/** A בהקדם order: still open, asap and with no delivery date (answered or not). Delivering one stamps today's date. */
export function openUndated(): SQL {
  return and(
    eq(orders.deliveryType, 'asap'),
    isNull(orders.deliveryDate),
    notInArray(orders.status, ['delivered', 'cancelled']),
  )!;
}

/** Ascending sort key that puts בהקדם orders first; follow it with asc(orders.id). */
export const asapFirst: SQL = sql`${orders.deliveryType} <> 'asap'`;

/** TS twin of `bakeDay`: the delivery date, else mixing day + 1, else null. */
export function bakeDayOf(o: { deliveryDate: string | null; mixingDay?: string | null }): string | null {
  if (o.deliveryDate) return o.deliveryDate;
  return o.mixingDay ? addDaysStr(o.mixingDay, 1) : null;
}

/** Today's orders; with the switch on, the בהקדם ones too. Callers add their own status rules. */
export function todayCondition(today: string, asapInToday: boolean): SQL {
  return asapInToday ? or(eq(orders.deliveryDate, today), openUndated())! : eq(orders.deliveryDate, today);
}

/** Sort key that puts undated rows first; follow it with asc(orders.id) for oldest first. */
export const undatedFirst = sql`${orders.deliveryDate} is not null`;
