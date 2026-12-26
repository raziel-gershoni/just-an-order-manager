import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { groups } from '@/db/schema';
import { calculateOrderTotal, cents } from './order-totals';
import { formatAgorot } from './income-report-types';

/**
 * The WhatsApp templates customers receive, as approved at Meta. Each name is
 * tied to the values the code sends with it; a template with a different set
 * of {{n}} slots needs a new name and a code change, never an edit at Meta
 * (sends fail while the slots and the values disagree). Every one's footer
 * invites a reply, which reaches staff in Telegram (src/lib/wa-replies.ts).
 *   received                  {{1}} items, {{2}} total, {{3}} payment number
 *   receivedNoPhone           {{1}} items, {{2}} total (payment number not set)
 *   readyPickup               none
 *   readyDelivery             none
 *   cancelled                 none
 *   recurringReminder         {{1}} day, {{2}} items, {{3}} total, {{4}} payment number
 *   recurringReminderNoPhone  {{1}} day, {{2}} items, {{3}} total (payment number not set)
 *   recurringReminderPaid     {{1}} day, {{2}} items, {{3}} total (order already paid)
 *   inviteShabbat             none (MARKETING)
 *   inviteWeekStart           none (MARKETING)
 * The two NoPhone ones are the older versions, whose footer still says the bot
 * takes no messages; they go out only while the setting is empty.
 */
export const CUSTOMER_TEMPLATES = {
  received: 'order_received_v3',
  receivedNoPhone: 'order_received_v2',
  readyPickup: 'order_ready_pickup_v2',
  readyDelivery: 'order_ready_delivery_v2',
  cancelled: 'order_cancelled_v2',
  recurringReminder: 'order_recurring_reminder_v3',
  recurringReminderNoPhone: 'order_recurring_reminder_v2',
  recurringReminderPaid: 'order_recurring_reminder_paid',
  inviteShabbat: 'order_invite_shabbat',
  inviteWeekStart: 'order_invite_week',
} as const;

/** The two messages that show a total, with what each one says. */
export type TotalMessage =
  | { kind: 'received'; items: string; total: string }
  | { kind: 'reminder'; day: string; items: string; total: string; paid: boolean };

/**
 * Which template a total-bearing message goes out on, and its values. It says
 * where to pay (Bit and PayBox, the group's payment number), except on the
 * weekly-order reminder of an order already paid, which must not ask for the
 * money again. A new order is never paid when its message goes out: paying
 * ahead is done afterwards, on the order screen. While the number isn't set,
 * the older templates without the line go out, and each send is logged.
 */
export function totalMessageSend(msg: TotalMessage, paymentPhone: string | null): { template: string; params: string[] } {
  if (msg.kind === 'reminder' && msg.paid) {
    return { template: CUSTOMER_TEMPLATES.recurringReminderPaid, params: [msg.day, msg.items, msg.total] };
  }
  const base = msg.kind === 'received' ? [msg.items, msg.total] : [msg.day, msg.items, msg.total];
  if (paymentPhone) {
    const template = msg.kind === 'received' ? CUSTOMER_TEMPLATES.received : CUSTOMER_TEMPLATES.recurringReminder;
    return { template, params: [...base, paymentPhone] };
  }
  const template = msg.kind === 'received' ? CUSTOMER_TEMPLATES.receivedNoPhone : CUSTOMER_TEMPLATES.recurringReminderNoPhone;
  console.warn(`[customer-whatsapp] payment phone not set, sending ${template}`);
  return { template, params: base };
}

/**
 * The group's payment number as customers see it, or null when it isn't set.
 * A failed read is logged and counts as unset: the message still goes out, on
 * the template without the payment line, rather than not at all.
 */
export async function paymentPhoneOf(groupId: number): Promise<string | null> {
  try {
    const [row] = await db
      .select({ paymentPhone: groups.paymentPhone })
      .from(groups)
      .where(eq(groups.id, groupId))
      .limit(1);
    return row?.paymentPhone?.trim() || null;
  } catch (err) {
    console.error(`[customer-whatsapp] reading group ${groupId}'s payment number failed, sending without it:`, err);
    return null;
  }
}

/** The invitation template for an occasion of the manual send. */
export function inviteTemplate(occasion: 'shabbat' | 'week_start'): string {
  return occasion === 'shabbat' ? CUSTOMER_TEMPLATES.inviteShabbat : CUSTOMER_TEMPLATES.inviteWeekStart;
}

/** The ready message for a delivery order says it is on its way, not "ready for pickup". */
export function readyTemplate(isDelivery: boolean): string {
  return isDelivery ? CUSTOMER_TEMPLATES.readyDelivery : CUSTOMER_TEMPLATES.readyPickup;
}

/**
 * A total as a customer reads it: "₪84", or "₪84.50" with agorot. The
 * templates label it סה״כ, so it stays true for a customer who already paid
 * ahead.
 */
export function totalText(total: number): string {
  return formatAgorot(cents(total));
}

/**
 * A saved order's total for the customer, by the app's one read rule (manual
 * price, else the goods price, plus the delivery fee).
 */
export async function orderTotalText(orderId: number): Promise<string> {
  return totalText(await calculateOrderTotal(orderId));
}
