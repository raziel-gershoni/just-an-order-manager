import { and, eq, getTableColumns, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { customers, orders, users } from '@/db/schema';
import { addDaysStr, todayStr } from './date-utils';
import { isCalendarDay } from './order-schedule';
import { mixingDayAllowed, restDays } from './rest-days';
import { notifyMixingAnswered } from './notifications';
import { refreshOrderButtonsAfterResponse } from './order-buttons';
import { MIXING_PICK_DAYS } from './mixing-pick';

type OrderRow = typeof orders.$inferSelect;

/**
 * What a baker can say about a בהקדם order: 'mix' (mixing today), 'bake'
 * (baking today, so the dough was mixed yesterday), a picked yyyy-MM-dd mixing
 * day (the order screen), or 'clear' (take the answer back).
 */
export type MixingAnswer = 'mix' | 'bake' | 'clear' | string;

export { MIXING_PICK_DAYS };

export type MixingResult =
  | { ok: true; order: OrderRow; mixingDay: string | null; confirmed: boolean }
  | {
      ok: false;
      status: 400 | 404 | 409 | 422;
      code: 'bad_answer' | 'not_found' | 'not_asap' | 'already_answered' | 'not_answered' | 'rest_day' | 'out_of_range';
      answeredByName?: string | null;
      mixingDay?: string | null;
    };

/** The mixing days (yesterday to today+30) the no-mixing-on-an-eve rule forbids, for the order screen's picker. */
export async function forbiddenMixingDays(groupId: number, today: string): Promise<string[]> {
  const first = addDaysStr(today, -1);
  const last = addDaysStr(today, MIXING_PICK_DAYS);
  const rest = await restDays(groupId, first, addDaysStr(last, 1));
  const forbidden: string[] = [];
  for (let day = first; day <= last; day = addDaysStr(day, 1)) {
    if (!mixingDayAllowed(day, rest)) forbidden.push(day);
  }
  return forbidden;
}

/**
 * The one write that answers a בהקדם order's mixing day, for the bot's two
 * buttons and the order screen's picker; marking an order baking or ready
 * records its own answer inside its status change (src/lib/order-status.ts).
 *
 * The day rule comes first (no mixing on the eve of Shabbat or Yom Tov). The
 * write is one guarded UPDATE, so two taps at once make one answer and the
 * other gets a 409. A pending order is confirmed by the same UPDATE. It is
 * awaited before the response, never put in after(), so the kitchen screen's
 * cached copy goes stale through the write hook.
 */
export async function answerMixingDay(input: {
  groupId: number;
  orderId: number;
  answer: MixingAnswer;
  userId: number;
  source: 'bot' | 'app';
}): Promise<MixingResult> {
  const { groupId, orderId, answer, userId, source } = input;
  const today = todayStr();
  const isPick = answer !== 'mix' && answer !== 'bake' && answer !== 'clear';
  // Logs say which kind of answer it was, never the raw string a client sent.
  const label = isPick ? 'pick' : answer;
  const refuse = (failure: MixingResult & { ok: false }): MixingResult => {
    console.info(`[asap-mixing] order ${orderId} ${label} by user ${userId} via ${source} refused: ${failure.code}`);
    return failure;
  };
  if (isPick && !isCalendarDay(answer)) return refuse({ ok: false, status: 400, code: 'bad_answer' });

  const mixingDay = answer === 'clear' ? null : answer === 'mix' ? today : answer === 'bake' ? addDaysStr(today, -1) : answer;
  if (mixingDay !== null) {
    if (isPick && (mixingDay < addDaysStr(today, -1) || mixingDay > addDaysStr(today, MIXING_PICK_DAYS))) {
      return refuse({ ok: false, status: 422, code: 'out_of_range' });
    }
    const rest = await restDays(groupId, mixingDay, addDaysStr(mixingDay, 1));
    if (!mixingDayAllowed(mixingDay, rest)) return refuse({ ok: false, status: 422, code: 'rest_day' });
  }

  const clearing = mixingDay === null;
  const conditions = [
    eq(orders.id, orderId),
    eq(orders.groupId, groupId),
    eq(orders.deliveryType, 'asap'),
    isNull(orders.deliveryDate),
    notInArray(orders.status, ['delivered', 'cancelled']),
  ];
  // mix and bake only fill an empty answer, clear only takes a given one; a picked day replaces on purpose.
  if (answer === 'mix' || answer === 'bake') conditions.push(isNull(orders.mixingDay));
  if (clearing) conditions.push(isNotNull(orders.mixingDay));
  // Picking the day it already has is not an answer: nothing is written, so who answered stays.
  if (isPick) conditions.push(sql`${orders.mixingDay} is distinct from ${mixingDay}::date`);

  // A subquery in RETURNING sees the row as it was before this statement, so
  // the answer itself reports whether it was the one that confirmed the order.
  const wasPending = sql<boolean>`(select o0.order_status = 'pending' from orders o0 where o0.id = ${orderId})`;
  const [done] = await db
    .update(orders)
    .set({
      mixingDay,
      mixingAnsweredBy: clearing ? null : userId,
      mixingAnsweredAt: clearing ? null : new Date(),
      updatedAt: new Date(),
      ...(clearing ? {} : { status: sql`case when ${orders.status} = 'pending' then 'confirmed'::order_status else ${orders.status} end` }),
    })
    .where(and(...conditions))
    .returning({ ...getTableColumns(orders), wasPending });

  if (!done) {
    if (isPick) {
      const [same] = await db
        .select()
        .from(orders)
        .where(
          and(
            eq(orders.id, orderId),
            eq(orders.groupId, groupId),
            eq(orders.deliveryType, 'asap'),
            isNull(orders.deliveryDate),
            notInArray(orders.status, ['delivered', 'cancelled']),
            sql`${orders.mixingDay} = ${mixingDay}::date`,
          ),
        );
      if (same) {
        console.info(`[asap-mixing] order ${orderId} pick by user ${userId} via ${source}: already that day, nothing changed`);
        return { ok: true, order: same, mixingDay, confirmed: false };
      }
    }
    return refuse(await explainRefusal(groupId, orderId, answer));
  }

  const { wasPending: pending, ...order } = done;
  const confirmed = !clearing && pending === true;
  console.info(`[asap-mixing] order ${orderId} ${label} by user ${userId} via ${source}`);

  try {
    const [[customer], [by]] = await Promise.all([
      db.select({ name: customers.name }).from(customers).where(eq(customers.id, order.customerId)),
      db.select({ name: users.name }).from(users).where(eq(users.id, userId)),
    ]);
    await notifyMixingAnswered(groupId, {
      orderId,
      customerName: customer?.name ?? '',
      byName: by?.name ?? '',
      mixingDay,
      confirmed,
      excludeUserId: userId,
    });
  } catch (err) {
    console.error(`[asap-mixing] the note for order ${orderId} failed`, err);
  }
  await refreshOrderButtonsAfterResponse([orderId]);

  return { ok: true, order, mixingDay, confirmed };
}

/** Why a guarded UPDATE changed nothing: the order's own state decides the code. */
async function explainRefusal(groupId: number, orderId: number, answer: MixingAnswer): Promise<MixingResult & { ok: false }> {
  const [row] = await db
    .select({
      groupId: orders.groupId,
      deliveryType: orders.deliveryType,
      deliveryDate: orders.deliveryDate,
      status: orders.status,
      mixingDay: sql<string | null>`(${orders.mixingDay})::text`,
      answeredByName: users.name,
    })
    .from(orders)
    .leftJoin(users, eq(users.id, orders.mixingAnsweredBy))
    .where(eq(orders.id, orderId))
    .limit(1);
  if (!row || row.groupId !== groupId) return { ok: false, status: 404, code: 'not_found' };
  if (row.deliveryType !== 'asap' || row.deliveryDate !== null || row.status === 'delivered' || row.status === 'cancelled') {
    return { ok: false, status: 409, code: 'not_asap' };
  }
  if ((answer === 'mix' || answer === 'bake') && row.mixingDay !== null) {
    return { ok: false, status: 409, code: 'already_answered', answeredByName: row.answeredByName, mixingDay: row.mixingDay };
  }
  if (answer === 'clear' && row.mixingDay === null) return { ok: false, status: 409, code: 'not_answered' };
  // The order changed between the guarded write and this read; the caller should reload it.
  return { ok: false, status: 409, code: 'not_asap', mixingDay: row.mixingDay };
}
