import { db } from '@/db';
import { orders } from '@/db/schema';
import { eq, and, sql } from 'drizzle-orm';
import { ORDER_STATUS_TRANSITIONS } from './constants';
import { addDaysStr, todayStr } from './date-utils';
import { orderStaffSummary } from './order-staff-summary';
import { notifyOrderReady, notifyOrderDelivered, notifyOrderCancelled, notifyCustomerWhatsApp } from './notifications';
import { getNotifiablePhones } from './customer-phones';
import {
  ensureOrderCharge,
  movePrepayment,
  releasePrepayment,
  settleCoveredOrders,
} from './order-payments';
import { createNextRecurringOrder } from './order-recurring';
import { isOpenRecurring } from './order-next-change';
import { refreshOrderButtonsAfterResponse } from './order-buttons';
import { CUSTOMER_TEMPLATES, readyTemplate } from './customer-whatsapp';

type OrderRow = typeof orders.$inferSelect;

export type TransitionResult =
  | { ok: true; order: OrderRow; nextRecurringOrderId: number | null }
  | { ok: false; status: number; error: string };

/**
 * The order status state machine — the single source of truth shared by every
 * delivery/transition surface (web PATCH, Telegram inline buttons). Callers
 * authenticate + authorize, fetch the order, then hand it here; each renders the
 * result its own way (JSON vs Telegram messages).
 *
 * Responsibilities: validate the transition, flip the status atomically
 * (compare-and-swap — the serialization point, since neon-http has no
 * interactive transactions), then run the delivery/ready/cancel side effects.
 * All side effects are best-effort: the status flip is already committed, so a
 * charge / clone / notification failure is logged, never thrown.
 *
 * @param order  the current (pre-transition) order row, already authorized
 * @param newStatus  the target status
 * @param opts.notifyCustomer  send the customer WhatsApp on ready/cancel (default true)
 * @param opts.holdPrepayment  on cancel, leave money paid in advance on the
 *   order for the caller to move (skipping a week) instead of releasing it
 * @param opts.actorUserId  who changed the status; recorded as the one who
 *   answered an unanswered בהקדם order marked baking or ready, and named in
 *   the cancelled message
 * @param opts.notifyStaff  send the owner, managers and bakers the cancelled
 *   message on cancel (default true; skipping a week says it its own way)
 */
export async function transitionOrderStatus(
  order: OrderRow,
  newStatus: string,
  opts: { notifyCustomer?: boolean; holdPrepayment?: boolean; actorUserId?: number; notifyStaff?: boolean } = {}
): Promise<TransitionResult> {
  const shouldNotify = opts.notifyCustomer !== false;

  const allowed = ORDER_STATUS_TRANSITIONS[order.status];
  if (!allowed?.includes(newStatus)) {
    return { ok: false, status: 400, error: `Cannot transition from ${order.status} to ${newStatus}` };
  }

  // Marking an unanswered בהקדם order baking or ready answers its mixing day
  // "baking today" (mixed yesterday), by whoever changed the status, in this same
  // UPDATE. Each column keeps a stored answer, so one given between our read and
  // this write stands. The day rule does not apply: this records what happened.
  const answersMixing = (newStatus === 'baking' || newStatus === 'ready') && order.deliveryType === 'asap';
  const unanswered = sql`${orders.deliveryType} = 'asap' and ${orders.deliveryDate} is null and ${orders.mixingDay} is null`;
  const answers = answersMixing
    ? {
        mixingDay: sql`case when ${unanswered} then ${addDaysStr(todayStr(), -1)}::date else ${orders.mixingDay} end`,
        mixingAnsweredBy: sql`case when ${unanswered} then ${opts.actorUserId ?? null}::integer else ${orders.mixingAnsweredBy} end`,
        mixingAnsweredAt: sql`case when ${unanswered} then now() else ${orders.mixingAnsweredAt} end`,
      }
    : {};

  // Atomic compare-and-swap: only the request that actually flips the status
  // away from the value we read runs the side effects. A concurrent double-fire
  // (double tap / retry) finds status already changed and loses the race.
  const [updated] = await db
    .update(orders)
    .set({
      status: newStatus as OrderRow['status'],
      updatedAt: new Date(),
      // An ASAP order is created with no delivery date — correct while it's
      // open, since nobody has promised a day. The moment it's delivered there
      // *is* a day, and leaving it null strands the order at the bottom of
      // every list forever (Postgres sorts NULLs last) with nothing to sort by.
      ...(newStatus === 'delivered' && order.deliveryDate === null
        ? { deliveryDate: todayStr() }
        : {}),
      ...answers,
    })
    .where(and(eq(orders.id, order.id), eq(orders.status, order.status)))
    .returning();

  if (!updated) {
    return { ok: false, status: 409, error: 'Order was already updated, please refresh' };
  }

  let nextRecurringOrderId: number | null = null;

  if (newStatus === 'delivered') {
    // Idempotent + best-effort: 'delivered' is terminal and already committed,
    // so a transient charge failure must be logged, not thrown, or it would
    // block the recurring clone and 500 a completed delivery.
    try {
      await ensureOrderCharge(order.id, order.groupId, order.customerId);
      // A customer who paid in advance had the payment land before the charge,
      // and only a payment used to trigger the sweep — so his delivery sat
      // flagged unpaid with his own credit sitting right beside it, and the
      // weekly nudge chased someone already square.
      await settleCoveredOrders(order.customerId, order.groupId);
    } catch (err) {
      console.error(`Failed to ensure charge after delivering order ${order.id}:`, err);
    }
    if (order.isRecurring) {
      nextRecurringOrderId = await createNextRecurringOrder(order);
    }
    // The owner and managers hear of every delivery, paid or not; its payment
    // line follows the order from here on (src/lib/order-buttons.ts). Sent
    // after the charge and the settling, so it starts from what is really due,
    // and before the response, so the payment the app records next finds it.
    try {
      await notifyOrderDelivered(order.groupId, order.id);
    } catch (err) {
      console.error(`Failed to send the delivered message for order ${order.id}:`, err);
    }
  }

  if (newStatus === 'ready') {
    try {
      const summary = await orderStaffSummary(order.id);
      if (summary) {
        await notifyOrderReady(order.groupId, order.id, summary);
        if (shouldNotify) {
          const phones = await getNotifiablePhones(order.customerId);
          await notifyCustomerWhatsApp(order.groupId, phones, readyTemplate(order.isDelivery));
        }
      }
    } catch (err) {
      console.error(`Failed to send ready notifications for order ${order.id}:`, err);
    }
  }

  if (newStatus === 'cancelled' && !opts.holdPrepayment) {
    // Money paid ahead for it becomes the customer's credit.
    try {
      await releasePrepayment(order);
    } catch (err) {
      console.error(`Failed to release the payment in advance of cancelled order ${order.id}:`, err);
    }
  }

  if (newStatus === 'cancelled' && opts.notifyStaff !== false) {
    // The owner, managers and bakers hear of every cancel, so nobody bakes it.
    // The pre-change row: a plain cancel of a weekly order ends the repeat.
    try {
      await notifyOrderCancelled(order.groupId, order, opts.actorUserId);
    } catch (err) {
      console.error(`Failed to send the cancelled message for order ${order.id}:`, err);
    }
  }

  if (newStatus === 'cancelled' && shouldNotify) {
    try {
      const phones = await getNotifiablePhones(order.customerId);
      await notifyCustomerWhatsApp(order.groupId, phones, CUSTOMER_TEMPLATES.cancelled);
    } catch (err) {
      console.error(`Failed to notify customer of cancellation for order ${order.id}:`, err);
    }
  }

  // Its אשר / נמסר buttons and delivered message in every chat, the tapped one
  // included, once the response is out (never throws).
  await refreshOrderButtonsAfterResponse([order.id]);

  return { ok: true, order: updated, nextRecurringOrderId };
}

/**
 * Skip one week of a recurring order. This occurrence is cancelled through the
 * same compare-and-swap as any status change, so a double tap or a delivery
 * racing the skip makes one next order, never two. The next one is then born
 * at once, as if this one had been delivered, so the weekly repeat carries on
 * and a change planned from that date applies.
 *
 * Nothing is charged, and the customer gets no "your order was cancelled"
 * message: they asked for the week off. The staff get no cancelled message
 * either: the next order's renewal message names the skipped day. Plain
 * cancel stays what it was, the end of the repeat. A week paid in advance
 * hands its money to the next order;
 * if that order could not be made, the money stays as credit, as on cancel.
 *
 * `nextRecurringOrderId` is null if the cancel went through but the next order
 * could not be made (best-effort, like delivery), and the caller has to say so.
 */
export async function skipRecurringOccurrence(order: OrderRow): Promise<TransitionResult> {
  if (!isOpenRecurring(order)) {
    return { ok: false, status: 409, error: 'Only an open recurring order can skip a week' };
  }
  const result = await transitionOrderStatus(order, 'cancelled', {
    notifyCustomer: false,
    holdPrepayment: true,
    notifyStaff: false,
  });
  if (!result.ok) return result;
  const nextRecurringOrderId = await createNextRecurringOrder(order, { skipped: true });
  try {
    if (nextRecurringOrderId) await movePrepayment(order, nextRecurringOrderId);
    else await releasePrepayment(order);
  } catch (err) {
    console.error(`Failed to carry the payment in advance of skipped order ${order.id}:`, err);
  }
  return { ...result, nextRecurringOrderId };
}
