import { calculateOrderTotal, cents } from './order-totals';
import { formatAgorot } from './income-report-types';

/**
 * The WhatsApp templates customers receive, as approved at Meta. Each name is
 * tied to the values the code sends with it; a template with a different set
 * of {{n}} slots needs a new name and a code change, never an edit at Meta
 * (sends fail while the slots and the values disagree).
 *   received          {{1}} items, {{2}} total
 *   readyPickup       none
 *   readyDelivery     none
 *   cancelled         none
 *   recurringReminder {{1}} day, {{2}} items, {{3}} total
 */
export const CUSTOMER_TEMPLATES = {
  received: 'order_received_v2',
  readyPickup: 'order_ready_pickup',
  readyDelivery: 'order_ready_delivery',
  cancelled: 'order_cancelled',
  recurringReminder: 'order_recurring_reminder_v2',
} as const;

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
