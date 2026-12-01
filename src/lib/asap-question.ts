import { asc, eq, inArray, and } from 'drizzle-orm';
import { InlineKeyboard } from 'grammy';
import { db } from '@/db';
import { customers, orders } from '@/db/schema';
import { unansweredAsap } from './asap';
import { addDaysStr } from './date-utils';
import { t, type Lang } from './i18n';
import { orderStaffSummary } from './order-staff-summary';
import { orderButtonData } from './order-buttons';
import { sendAsapQuestion } from './notifications';
import { mixingAnswersToday, restDays } from './rest-days';
import { escapeHtml } from './telegram-html';

/**
 * The question asked about open בהקדם orders: לישה היום or אפייה היום. One
 * message per bakery at the prep reminder's times, riding on the new-order
 * message for a new order, and a one-order message for an order edited into
 * בהקדם. The buttons are tracked order buttons (src/lib/order-buttons.ts).
 */

export type AsapQuestionOrder = { id: number; customerName: string; itemsSummary: string; pending: boolean };

/** Orders listed in one message; the rest are counted ("ועוד N"). */
const MAX_LISTED = 10;
/** Button labels sit two to a row, so the name is clipped short. */
const NAME_MAX = 10;

function clip(name: string): string {
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1)}…` : name;
}

/** The question's text (Telegram HTML) and keyboard; null when there is nothing to ask or nothing allowed. */
export function asapQuestionMessage(
  list: AsapQuestionOrder[],
  allowed: { mix: boolean; bake: boolean },
  lang: Lang
): { text: string; keyboard: InlineKeyboard } | null {
  if (list.length === 0 || (!allowed.mix && !allowed.bake)) return null;
  const shown = list.slice(0, MAX_LISTED);
  const more = list.length - shown.length;
  const single = list.length === 1;

  const lines = [`<b>🥣 ${t(single ? 'mixing.q_title_one' : 'mixing.q_title', lang)}</b>`, ''];
  for (const o of shown) {
    const mark = o.pending ? ` ${t('mixing.q_pending', lang)}` : '';
    const items = o.itemsSummary ? ` — ${escapeHtml(o.itemsSummary)}` : '';
    lines.push(`<b>${escapeHtml(o.customerName)} #${o.id}</b>${items}${mark}`);
  }
  lines.push('', `<i>${t('mixing.q_key', lang)}</i>`);
  if (more > 0) lines.push(t('mixing.q_more', lang).replace('{n}', String(more)));

  // Two rows that would read the same get their order number.
  const clipped = shown.map((o) => clip(o.customerName));
  const keyboard = new InlineKeyboard();
  shown.forEach((o, i) => {
    if (i > 0) keyboard.row();
    const who = clipped.filter((c) => c === clipped[i]).length > 1 ? `#${o.id} ${clipped[i]}` : clipped[i];
    const label = (action: 'mix' | 'bake') =>
      single ? t(`mixing.q_${action}_today`, lang) : `${t(`mixing.q_${action}`, lang)} · ${who}`;
    if (allowed.mix) keyboard.text(label('mix'), orderButtonData('mix', o.id));
    if (allowed.bake) keyboard.text(label('bake'), orderButtonData('bake', o.id));
  });
  return { text: lines.join('\n'), keyboard };
}

/**
 * Open בהקדם orders nobody has answered, oldest first, with what is in them
 * (only the ones the message lists; the rest are just counted). `onlyOrderIds`
 * narrows it to those orders.
 */
export async function unansweredForQuestion(groupId: number, onlyOrderIds?: number[]): Promise<AsapQuestionOrder[]> {
  const rows = await db
    .select({ id: orders.id, customerName: customers.name, status: orders.status })
    .from(orders)
    .innerJoin(customers, eq(customers.id, orders.customerId))
    .where(
      and(
        eq(orders.groupId, groupId),
        unansweredAsap(),
        onlyOrderIds ? inArray(orders.id, onlyOrderIds) : undefined
      )
    )
    .orderBy(asc(orders.id));
  return Promise.all(
    rows.map(async (r, i) => ({
      id: r.id,
      customerName: r.customerName,
      itemsSummary: i < MAX_LISTED ? ((await orderStaffSummary(r.id))?.itemsSummary ?? '') : '',
      pending: r.status === 'pending',
    }))
  );
}

/**
 * Asks the bakers about the unanswered בהקדם orders (or only `onlyOrderIds`),
 * with the buttons allowed on `today`. Nothing unanswered, or nothing allowed
 * (an eve of a rest day, say), asks nothing.
 */
export async function askAsapQuestion(
  groupId: number,
  today: string,
  onlyOrderIds?: number[]
): Promise<{ asked: number; sent: number; failed: number }> {
  const none = { asked: 0, sent: 0, failed: 0 };
  const allowed = mixingAnswersToday(today, await restDays(groupId, addDaysStr(today, -1), addDaysStr(today, 1)));
  if (!allowed.mix && !allowed.bake) {
    console.log(`[asap-question] group ${groupId}: neither answer is allowed on ${today}, not asking`);
    return none;
  }
  const list = await unansweredForQuestion(groupId, onlyOrderIds);
  const message = asapQuestionMessage(list, allowed, 'he');
  if (!message) return none;
  const { sent, failed } = await sendAsapQuestion(groupId, (lang) => asapQuestionMessage(list, allowed, lang)!.text, message.keyboard);
  const asked = Math.min(list.length, MAX_LISTED);
  console.log(`[asap-question] group ${groupId}: asked about ${asked} of ${list.length} orders (${list.slice(0, MAX_LISTED).map((o) => o.id).join(',')}), sent ${sent}, failed ${failed}`);
  return { asked, sent, failed };
}
