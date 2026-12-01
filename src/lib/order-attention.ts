import { and, eq, notInArray, sql, type SQL } from 'drizzle-orm';
import { orders } from '@/db/schema';
import { bakeDay } from '@/lib/asap';

/**
 * The two "an order is waiting on a person" rules. The morning Telegram nudges
 * (src/lib/order-nudges.ts) list these orders and the kitchen screen
 * (src/lib/kitchen-sheet.ts) counts them, both through here, so the chat and
 * the screen can't disagree. Both read the baking day (`bakeDay`,
 * src/lib/asap.ts): the delivery date, or for an answered בהקדם order its
 * mixing day + 1. They never overlap: an order nobody approved whose baking
 * day has passed is overdue, not awaiting approval.
 */

/** Its baking day is before today and it is neither delivered nor cancelled. An unanswered בהקדם order has no baking day, so it never is. */
export function overdue(today: string): SQL {
  return and(sql`${bakeDay} < ${today}::date`, notInArray(orders.status, ['delivered', 'cancelled']))!;
}

/**
 * Still `pending` (nobody tapped אשר) with the baking ahead. An unanswered
 * בהקדם order has no baking day and "as soon as possible" is always still
 * ahead, so it counts; a plain `bakeDay >= today` would drop it with the NULLs.
 */
export function awaitingApproval(today: string): SQL {
  return and(eq(orders.status, 'pending'), sql`(${bakeDay} is null or ${bakeDay} >= ${today}::date)`)!;
}
