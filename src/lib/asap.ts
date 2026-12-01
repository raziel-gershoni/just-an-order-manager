import { and, eq, isNull, notInArray, sql, type SQL } from 'drizzle-orm';
import { db } from '@/db';
import { groups, orders } from '@/db/schema';

/** Whether the kitchen screen shows each bread's recipe (a per-bakery setting). */
export async function getKitchenShowRecipe(groupId: number): Promise<boolean> {
  const [row] = await db
    .select({ kitchenShowRecipe: groups.kitchenShowRecipe })
    .from(groups)
    .where(eq(groups.id, groupId))
    .limit(1);
  return row?.kitchenShowRecipe ?? true;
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

// The TS twin of `bakeDay` lives in its own file because the mini-app's list
// grouping (client code) needs it and this module reaches the database.
export { bakeDayOf } from '@/lib/bake-day';

/** Sort key that puts undated rows first; follow it with asc(orders.id) for oldest first. */
export const undatedFirst = sql`${orders.deliveryDate} is not null`;
