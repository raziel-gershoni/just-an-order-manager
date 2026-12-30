import { getBot } from './bot';
import { escapeHtml } from './telegram-html';
import { outboundAllowed, logSuppressed } from './outbound';
import { GrammyError, InlineKeyboard, InputFile } from 'grammy';
import { db } from '@/db';
import { groupMembers, users } from '@/db/schema';
import { asc, eq } from 'drizzle-orm';
import { t, type Lang } from './i18n';
import { recipientsLine } from './recipients-line';
import type { BakeLine, PrepLine } from './day-digest';
import { sendWhatsAppTemplate } from './whatsapp';
import { addDaysStr, daysAgoLabel, formatWeekdayShort } from './date-utils';
import { orderStaffSummary } from './order-staff-summary';
import { bakeDayOf } from './bake-day';
import type { InboundContent, InboundItem, MediaKind } from './whatsapp-inbound';
import { recordForwardCopies, type ForwardCopy } from './wa-forward-copies';
import { canMakeOrder, forwardKeyboard, openChatKeyboard } from './wa-forward-keyboard';
import type { ChatContext } from './wa-chat-types';
import type { InlineKeyboardMarkup, Message } from 'grammy/types';
import {
  deliveredMessage,
  orderButtonData,
  recordDeliveredMessages,
  recordOrderButtons,
  type DeliveredMessage,
} from './order-buttons';

type Role = 'owner' | 'manager' | 'baker' | 'driver';

/**
 * Perforation rule under a header — the chat echo of the dashed docket dividers
 * in the app. Messages that carry it are the ones meant to break the run of
 * routine pings: an auto-renewal, a daily nudge.
 */
const RULE = '┄┄┄┄┄┄┄┄┄┄┄┄';

/** Button labels wrap badly past ~30 chars, so long customer names get clipped. */
function shortName(name: string, max = 18): string {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

/** Shared with the bot and the cron digests — see src/lib/telegram-html.ts. */
const esc = escapeHtml;

interface Recipient {
  chatId: string;
  language: 'en' | 'he';
  /** users.name: shown on the owner's copy as who else got the message. */
  name: string;
  isOwner: boolean;
}

async function getRecipientsByRole(
  groupId: number,
  targetRoles: Role[]
): Promise<Recipient[]> {
  const members = await db
    .select({
      telegramId: users.telegramId,
      language: users.language,
      name: users.name,
      role: groupMembers.role,
    })
    .from(groupMembers)
    .innerJoin(users, eq(groupMembers.userId, users.id))
    .where(eq(groupMembers.groupId, groupId))
    .orderBy(asc(users.id));

  return members
    .filter((m) => targetRoles.includes(m.role) || m.role === 'owner')
    .map((m) => ({ chatId: m.telegramId, language: m.language, name: m.name, isOwner: m.role === 'owner' }));
}

/** The Telegram chat ids of a group's owners and managers, in user-id order. */
export async function staffChatIds(groupId: number): Promise<string[]> {
  return (await getRecipientsByRole(groupId, ['manager'])).map((r) => r.chatId);
}

type SentMessage = { chatId: string; messageId: number; language: Lang };

/** Send each recipient its message, logging every one that fails. */
async function sendEach(
  recipients: Recipient[],
  build: (lang: Lang) => { text: string; replyMarkup?: InlineKeyboardMarkup }
): Promise<{ sent: number; failed: number; delivered: SentMessage[] }> {
  // A branch isolates the database, not Telegram. Without this, testing a
  // delivery against a scratch branch messages the real owner and the real
  // baker about an order that does not exist outside it.
  if (!outboundAllowed()) {
    logSuppressed(`Telegram message to ${recipients.length} recipient(s)`);
    return { sent: 0, failed: 0, delivered: [] };
  }

  let sent = 0;
  let failed = 0;
  const delivered: SentMessage[] = [];
  const send = async (r: Recipient, suffix: (lang: Lang) => string) => {
    const message = build(r.language);
    const line = suffix(r.language);
    // A text that plus the line would pass Telegram's cap goes as it is, and
    // the line follows as a message of its own, so the owner's copy never fails.
    const separate = line !== '' && message.text.length + line.length > TG_TEXT_MAX;
    if (separate) console.warn(`[notify] text of ${message.text.length} chars plus the recipients line passes ${TG_TEXT_MAX}, line sent separately`);
    const res = await getBot().api.sendMessage(r.chatId, separate ? message.text : message.text + line, {
      parse_mode: 'HTML',
      reply_markup: message.replyMarkup,
    });
    if (separate) {
      try {
        await getBot().api.sendMessage(r.chatId, line.trim(), { parse_mode: 'HTML' });
      } catch (err) {
        console.error(`[notify] recipients line to chatId ${r.chatId} failed:`, err);
      }
    }
    return res;
  };
  const collect = (batch: Recipient[], results: PromiseSettledResult<{ message_id: number }>[]) => {
    const reached: string[] = [];
    const missed: string[] = [];
    results.forEach((res, i) => {
      const r = batch[i];
      if (res.status === 'fulfilled') {
        sent += 1;
        reached.push(r.name);
        delivered.push({ chatId: r.chatId, messageId: res.value.message_id, language: r.language });
      } else {
        failed += 1;
        missed.push(r.name);
        // These were silently dropped before: a blocked bot, a stale chatId, a
        // 429 rate-limit, or a network error just vanished. Log so a missed
        // notification leaves a trace.
        console.error(`[notify] Telegram send failed to chatId ${r.chatId}:`, describeSendError(res.reason));
      }
    });
    return { reached, missed };
  };

  // The others first, then the owner's copy, which names who got it and who didn't.
  const others = recipients.filter((r) => !r.isOwner);
  const owners = recipients.filter((r) => r.isOwner);
  const { reached, missed } = collect(others, await Promise.allSettled(others.map((r) => send(r, () => ''))));
  collect(owners, await Promise.allSettled(owners.map((r) => send(r, (lang) => recipientsLine(reached, missed, lang)))));
  return { sent, failed, delivered };
}

async function sendToRecipients(
  recipients: Recipient[],
  messageFn: (lang: 'en' | 'he') => string,
  replyMarkup?: InlineKeyboard
): Promise<{ sent: number; failed: number }> {
  const { sent, failed, delivered } = await sendEach(recipients, (lang) => ({ text: messageFn(lang), replyMarkup }));
  // Order buttons are kept in step with their orders from here on (src/lib/order-buttons.ts).
  await recordOrderButtons(delivered, replyMarkup?.inline_keyboard);
  return { sent, failed };
}

/**
 * The new-order message's buttons: אשר, and for a בהקדם order the question's
 * row under it (only the answers allowed today, none when neither is).
 */
export function newOrderKeyboard(orderId: number, asapAsk?: { mix: boolean; bake: boolean }): InlineKeyboard {
  const keyboard = new InlineKeyboard().text('אשר ✅', orderButtonData('confirm', orderId));
  if (asapAsk && (asapAsk.mix || asapAsk.bake)) {
    keyboard.row();
    if (asapAsk.mix) keyboard.text(t('mixing.q_mix_today'), orderButtonData('mix', orderId));
    if (asapAsk.bake) keyboard.text(t('mixing.q_bake_today'), orderButtonData('bake', orderId));
  }
  return keyboard;
}

/** Sends the לישה / אפייה question to the bakers and the owner (the prep reminder's people). */
export async function sendAsapQuestion(
  groupId: number,
  text: (lang: Lang) => string,
  keyboard: InlineKeyboard
): Promise<{ sent: number; failed: number }> {
  const recipients = await getRecipientsByRole(groupId, ['baker']);
  return sendToRecipients(recipients, text, keyboard);
}

export async function notifyNewOrder(
  groupId: number,
  orderId: number,
  order: {
    customerName: string;
    items: { breadTypeName: string; quantity: number }[];
    deliveryDate: string | null;
    notes: string | null;
    /**
     * True when this order is the auto-created clone of a delivered recurring
     * order rather than one somebody just placed. Same body, different head:
     * its own emoji, title and perforation rule so a renewal reads as a renewal
     * at a glance instead of blending into the run of new-order pings.
     */
    isRenewal?: boolean;
    /**
     * A renewal that was meant to carry a change saved "from the next
     * occurrence": 'applied' when it does, 'failed' when the plain copy was
     * made instead — the baker hears either way, since nothing else will say.
     */
    nextChange?: 'applied' | 'failed' | null;
    /** A renewal made by skipping a week: the day that was skipped. */
    skippedDate?: string | null;
    /** A בהקדם order: the answers allowed today, asked in a row under אשר. */
    asapAsk?: { mix: boolean; bake: boolean };
  }
) {
  const recipients = await getRecipientsByRole(groupId, ['baker']);
  const keyboard = newOrderKeyboard(orderId, order.asapAsk);

  await sendToRecipients(recipients, (lang) => {
    const lines = order.isRenewal
      ? [`<b>🔁 ${t('notify.recurring_renewed', lang)}</b>`, RULE]
      : [`<b>🍞 ${t('notify.new_order', lang)}</b>`, ``];
    if (order.skippedDate) lines.push(`⏭️ ${t('notify.skipped', lang).replace('{date}', formatWeekdayShort(order.skippedDate))}`);
    if (order.nextChange === 'applied') lines.push(`✏️ ${t('notify.next_change_applied', lang)}`);
    if (order.nextChange === 'failed') lines.push(`⚠️ ${t('notify.next_change_failed', lang)}`);
    lines.push(`<b>${t('notify.customer', lang)}:</b> ${esc(order.customerName)}`);
    for (const item of order.items) {
      lines.push(`  • ${item.quantity} ${esc(item.breadTypeName)}`);
    }
    if (order.deliveryDate) {
      lines.push(
        `<b>${t('notify.delivery_date', lang)}:</b> ${formatWeekdayShort(order.deliveryDate)}`
      );
    } else {
      lines.push(`<b>${t('notify.delivery_date', lang)}:</b> ${t('delivery.asap', lang)}`);
    }
    if (order.notes) {
      lines.push(`<b>${t('notify.notes', lang)}:</b> ${esc(order.notes)}`);
    }
    return lines.join('\n');
  }, keyboard);
}

/**
 * Daily nudge: orders still waiting for someone to tap אשר. One message for the
 * whole backlog with one approve button per order, so the feed stays quiet
 * however many have piled up. `more` is the count that didn't fit.
 */
export async function notifyPendingApproval(
  groupId: number,
  audience: 'office' | 'kitchen',
  pending: {
    id: number;
    customerName: string;
    deliveryDate: string | null;
    items: { breadTypeName: string; quantity: number }[];
  }[],
  more: number
): Promise<{ sent: number; failed: number }> {
  const recipients = await getRecipientsByRole(groupId, [audience === 'office' ? 'manager' : 'baker']);
  // .row() *between* buttons, never after the last — a trailing call leaves an
  // empty row in the markup Telegram has no use for.
  const keyboard = new InlineKeyboard();
  pending.forEach((o, i) => {
    if (i > 0) keyboard.row();
    keyboard.text(`${t('notify.approve')} · #${o.id} ${shortName(o.customerName)}`, orderButtonData('confirm', o.id));
  });

  // The title counts every one, not just those that fit: the kitchen screen shows the same total.
  const total = pending.length + more;
  return sendToRecipients(recipients, (lang) => {
    const title =
      total === 1
        ? t('notify.pending_one', lang)
        : `${total} ${t('notify.pending_many', lang)}`;
    const lines = [`<b>⏳ ${title}</b>`, RULE];
    for (const o of pending) {
      const when = o.deliveryDate ? formatWeekdayShort(o.deliveryDate) : t('delivery.asap', lang);
      lines.push(`<b>#${o.id} ${esc(o.customerName)}</b> — ${when}`);
      for (const item of o.items) {
        lines.push(`  • ${item.quantity} ${esc(item.breadTypeName)}`);
      }
    }
    if (more > 0) lines.push(``, `<i>${t('notify.and_more', lang)} ${more}</i>`);
    return lines.join('\n');
  }, keyboard);
}

type OverdueRow = { id: number; customerName: string; bakeDay: string | null; isAsap: boolean; status: string };

/** The overdue nudge's text: each order with its baking day's weekday, tagged בהקדם when it is one. */
export function overdueText(overdue: OverdueRow[], more: number, lang: 'en' | 'he'): string {
  const total = overdue.length + more;
  const title =
    total === 1 ? t('notify.overdue_one', lang) : t('notify.overdue_many', lang).replace('{n}', String(total));
  const lines = [`<b>⏰ ${title}</b>`, RULE];
  for (const o of overdue) {
    const when = o.bakeDay ? formatWeekdayShort(o.bakeDay) : t('delivery.asap', lang);
    const tag = o.isAsap && o.bakeDay ? ` · ${t('delivery.asap', lang)}` : '';
    lines.push(`<b>#${o.id} ${esc(o.customerName)}</b> — ${when}${tag} · ${t(`status.${o.status}`, lang)}`);
  }
  if (more > 0) lines.push(``, `<i>${t('notify.and_more', lang)} ${more}</i>`);
  lines.push(``, `<i>${t('notify.open_orders_tab', lang)}</i>`);
  return lines.join('\n');
}

/**
 * Daily nudge: orders whose day has passed but that are still open. Owner and
 * managers (the people who act on it), and deliberately without buttons: the fix
 * differs per order (deliver, cancel or move the date), only a `ready` order
 * can be delivered in one step, and delivering creates the charge and can
 * message the customer, days late.
 */
export async function notifyOverdueOrders(
  groupId: number,
  overdue: OverdueRow[],
  more: number
): Promise<{ sent: number; failed: number }> {
  const recipients = await getRecipientsByRole(groupId, ['manager']);
  return sendToRecipients(recipients, (lang) => overdueText(overdue, more, lang));
}

export interface WeeklySummaryData {
  delivered: number;
  turnover: number;
  debtors: { name: string; owed: number }[];
}

export function weeklySummaryText(data: WeeklySummaryData, lang: Lang): string {
  const lines = [
    `<b>📊 ${t('notify.weekly_summary', lang)}</b>`,
    '',
    `<b>${t('general.orders_fulfilled', lang)}:</b> ${data.delivered}`,
    // מחזור, not הכנסות: this sums the CHARGES written this week —
    // what was billed, whether or not the money came in. Money received
    // is a separate row (type 'payment') that this never reads, and the
    // unpaid part of it shows up again in the יתרות חוב list below.
    `<b>${t('general.turnover', lang)}:</b> ₪${data.turnover.toFixed(0)}`,
  ];
  if (data.debtors.length > 0) {
    lines.push('');
    lines.push(`<b>${t('general.outstanding', lang)}:</b>`);
    for (const d of data.debtors) {
      lines.push(`  • ${escapeHtml(d.name)}: ₪${Math.abs(d.owed).toFixed(0)}`);
    }
  }
  return lines.join('\n');
}

/** Saturday night's summary. Owner and managers only: it shows turnover and every debt. */
export async function notifyWeeklySummary(groupId: number, data: WeeklySummaryData): Promise<{ sent: number; failed: number }> {
  const recipients = await getRecipientsByRole(groupId, ['manager']);
  return sendToRecipients(recipients, (lang) => weeklySummaryText(data, lang));
}

/**
 * Daily nudge: orders delivered a while back that were never marked paid, each
 * with a one-tap שולם button. Managers, not bakers — this is a money list.
 */
export async function notifyUnpaidOrders(
  groupId: number,
  unpaid: { id: number; customerName: string; date: string; owed: number }[],
  more: number
): Promise<{ sent: number; failed: number }> {
  const recipients = await getRecipientsByRole(groupId, ['manager']);
  const keyboard = new InlineKeyboard();
  unpaid.forEach((o, i) => {
    if (i > 0) keyboard.row();
    keyboard.text(
      `${t('notify.mark_paid')} · #${o.id} ${shortName(o.customerName)} ₪${o.owed.toFixed(0)}`,
      orderButtonData('pay', o.id)
    );
  });

  // The title counts every one, not just those that fit.
  const total = unpaid.length + more;
  return sendToRecipients(recipients, (lang) => {
    const title =
      total === 1
        ? t('notify.unpaid_one', lang)
        : `${total} ${t('notify.unpaid_many', lang)}`;
    const lines = [`<b>💰 ${title}</b>`, RULE];
    for (const o of unpaid) {
      lines.push(
        `<b>#${o.id} ${esc(o.customerName)}</b> — ₪${o.owed.toFixed(0)} · ${daysAgoLabel(o.date)}`
      );
    }
    if (more > 0) lines.push(``, `<i>${t('notify.and_more', lang)} ${more}</i>`);
    return lines.join('\n');
  }, keyboard);
}

/**
 * The recurring reminder hasn't run. Owner/manager only — it's an ops problem,
 * not something the baker can act on — and deliberately without a button: there
 * is nothing to tap, the fix is a schedule outside the app.
 */
export async function notifyRemindersStalled(
  groupId: number,
  missed: { orderId: number; customerName: string; deliveryDate: string }[],
  // Where to look: sends that all failed are a WhatsApp problem, no sends at
  // all are a schedule problem. Naming the wrong one sent the owner to check
  // three healthy QStash entries, every morning, until he stopped reading it.
  cause: 'schedule' | 'delivery' = 'schedule'
): Promise<{ sent: number; failed: number }> {
  const recipients = await getRecipientsByRole(groupId, ['manager']);

  return sendToRecipients(recipients, (lang) => {
    const lines = [`<b>⚠️ ${t('notify.reminders_stalled', lang)}</b>`, RULE];
    for (const m of missed) {
      lines.push(
        `<b>#${m.orderId} ${esc(m.customerName)}</b> — ${formatWeekdayShort(m.deliveryDate)}`
      );
    }
    const hint =
      cause === 'delivery'
        ? t('notify.reminders_stalled_delivery', lang)
        : t('notify.reminders_stalled_hint', lang);
    lines.push(``, `<i>${hint}</i>`);
    return lines.join('\n');
  });
}

/** The warning the morning cron sends once the stored Shabbat times run short (src/lib/shabbat-times.ts). */
export function shabbatStaleText(lang: 'en' | 'he', through: string | null): string {
  const reach = through
    ? t('notify.shabbat_stale_until', lang).replace('{date}', formatWeekdayShort(through))
    : t('notify.shabbat_stale_none', lang);
  return [`<b>⚠️ ${t('notify.shabbat_stale', lang)}</b>`, RULE, reach, ``, `<i>${t('notify.shabbat_stale_hint', lang)}</i>`].join('\n');
}

export async function notifyShabbatTimesStale(groupId: number, through: string | null): Promise<{ sent: number; failed: number }> {
  const recipients = await getRecipientsByRole(groupId, ['manager']);
  return sendToRecipients(recipients, (lang) => shabbatStaleText(lang, through));
}

export async function notifyOrderReady(
  groupId: number,
  orderId: number,
  order: {
    customerName: string;
    itemsSummary: string;
  }
) {
  const recipients = await getRecipientsByRole(groupId, ['manager']);
  const keyboard = new InlineKeyboard()
    .text('נמסר ✅', orderButtonData('deliver', orderId));

  await sendToRecipients(recipients, (lang) =>
    [
      `<b>✅ ${t('notify.order_ready', lang)}</b>`,
      ``,
      `${esc(order.customerName)} — ${esc(order.itemsSummary)}`,
    ].join('\n'),
    keyboard
  );
}

/**
 * The note to the owner and managers about a mixing-day answer, in HTML. A null
 * `mixingDay` means the answer was cleared. The baking day is the mixing day + 1.
 */
export function mixingAnsweredText(
  n: { orderId: number; customerName: string; byName: string; mixingDay: string | null; confirmed: boolean },
  lang: 'en' | 'he'
): string {
  const who = `${esc(n.customerName)} · #${n.orderId}`;
  if (n.mixingDay === null) {
    return [
      `<b>🥣 ${t('mixing.note_cleared', lang)}</b>`,
      who,
      t('mixing.note_cleared_by', lang).replace('{name}', esc(n.byName)),
    ].join('\n');
  }
  const lines = [
    `<b>🥣 ${t('mixing.note_title', lang)}</b>`,
    who,
    t('mixing.note_days', lang)
      .replace('{mix}', formatWeekdayShort(n.mixingDay))
      .replace('{bake}', formatWeekdayShort(addDaysStr(n.mixingDay, 1))),
    t('mixing.note_by', lang).replace('{name}', esc(n.byName)),
  ];
  if (n.confirmed) lines.push(t('mixing.note_approved', lang));
  return lines.join('\n');
}

/** Who hears of a mixing-day answer: the owner and managers, never the person who answered. */
async function mixingNoteRecipients(groupId: number, excludeUserId: number): Promise<Recipient[]> {
  const recipients = await getRecipientsByRole(groupId, ['manager']);
  const [actor] = await db.select({ telegramId: users.telegramId }).from(users).where(eq(users.id, excludeUserId));
  return recipients.filter((r) => r.chatId !== actor?.telegramId);
}

/** The chats `notifyMixingAnswered` writes to. */
export async function mixingNoteChats(groupId: number, excludeUserId: number): Promise<string[]> {
  return (await mixingNoteRecipients(groupId, excludeUserId)).map((r) => r.chatId);
}

/** Tells the owner and managers who answered a בהקדם order's mixing day, and what. Nobody to tell sends nothing. */
export async function notifyMixingAnswered(
  groupId: number,
  n: { orderId: number; customerName: string; byName: string; mixingDay: string | null; confirmed: boolean; excludeUserId: number }
): Promise<{ sent: number; failed: number }> {
  const recipients = await mixingNoteRecipients(groupId, n.excludeUserId);
  if (recipients.length === 0) return { sent: 0, failed: 0 };
  return sendToRecipients(recipients, (lang) => mixingAnsweredText(n, lang));
}

/**
 * 📦 to the owner and the managers for every delivery, paid or not. The copies
 * are recorded, and their payment line and שולם button follow the order from
 * then on (src/lib/order-buttons.ts).
 */
export async function notifyOrderDelivered(groupId: number, orderId: number): Promise<{ sent: number; failed: number }> {
  const recipients = await getRecipientsByRole(groupId, ['manager']);
  const drawn = new Map<Lang, DeliveredMessage>();
  for (const lang of new Set(recipients.map((r) => r.language))) {
    const message = await deliveredMessage(orderId, lang);
    if (!message) {
      console.warn('[notify] delivered order not found, no message sent', { orderId });
      return { sent: 0, failed: 0 };
    }
    drawn.set(lang, message);
  }
  const { sent, failed, delivered } = await sendEach(recipients, (lang) => {
    const { text, keyboard } = drawn.get(lang) as DeliveredMessage;
    return { text, replyMarkup: keyboard.length ? { inline_keyboard: keyboard } : undefined };
  });
  await recordDeliveredMessages(
    orderId,
    delivered.map((d) => ({ ...d, message: drawn.get(d.language) as DeliveredMessage }))
  );
  return { sent, failed };
}

export interface CancelledNotice {
  customerName: string;
  /** One staff line per item, as `orderStaffSummary` makes them. */
  items: string[];
  deliveryDate: string | null;
  isAsap: boolean;
  /** For a בהקדם order, its baking day once the mixing day is answered (`bakeDayOf`). */
  bakeDay: string | null;
  /** A weekly order: cancelling it ends the repeat. */
  recurringStopped: boolean;
  /** Who cancelled; null when unknown. */
  byName: string | null;
}

/** The cancelled-order message, in HTML: laid out like the new-order message, so the two read as a pair. */
export function cancelledText(n: CancelledNotice, lang: Lang): string {
  const lines = [`<b>❌ ${t('notify.order_cancelled', lang)}</b>`, ``];
  lines.push(`<b>${t('notify.customer', lang)}:</b> ${esc(n.customerName)}`);
  for (const item of n.items) lines.push(`  • ${esc(item)}`);
  let when: string;
  if (n.deliveryDate) when = formatWeekdayShort(n.deliveryDate);
  else if (n.isAsap && n.bakeDay) {
    when = `${t('delivery.asap', lang)} · ${t('notify.bake_on', lang).replace('{date}', formatWeekdayShort(n.bakeDay))}`;
  } else when = t('delivery.asap', lang);
  lines.push(`<b>${t('notify.delivery_date', lang)}:</b> ${when}`);
  if (n.recurringStopped) lines.push(`🔁 ${t('orders.recurring_stopped', lang)}`);
  if (n.byName) lines.push(t('notify.cancelled_by', lang).replace('{name}', esc(n.byName)));
  return lines.join('\n');
}

/**
 * ❌ to the owner, the managers and the bakers when an order is cancelled, the
 * one who cancelled included (like the new-order and delivered messages). No
 * buttons: the order's buttons on earlier messages come off by themselves
 * (src/lib/order-buttons.ts).
 */
export async function notifyOrderCancelled(
  groupId: number,
  order: { id: number; deliveryDate: string | null; deliveryType: string; mixingDay: string | null; isRecurring: boolean },
  byUserId?: number
): Promise<{ sent: number; failed: number }> {
  const summary = await orderStaffSummary(order.id);
  if (!summary) {
    console.warn('[notify] cancelled order not found, no message sent', { orderId: order.id });
    return { sent: 0, failed: 0 };
  }
  // The name is a nicety: failing to read it must not cost the message.
  let byName: string | null = null;
  if (byUserId) {
    try {
      const [by] = await db.select({ name: users.name }).from(users).where(eq(users.id, byUserId));
      byName = by?.name || null;
    } catch (err) {
      console.error('[notify] could not read who cancelled, sending without the name', { orderId: order.id, byUserId }, err);
    }
  }
  const notice: CancelledNotice = {
    customerName: summary.customerName,
    items: summary.itemLines,
    deliveryDate: order.deliveryDate,
    isAsap: order.deliveryType === 'asap',
    bakeDay: bakeDayOf(order),
    recurringStopped: order.isRecurring,
    byName,
  };
  const recipients = await getRecipientsByRole(groupId, ['manager', 'baker']);
  return sendToRecipients(recipients, (lang) => cancelledText(notice, lang));
}

/**
 * Send a WhatsApp template to all phones a customer has registered.
 * Each phone gets one independent send via Promise.allSettled — one failure
 * doesn't block the others.
 */
export async function notifyCustomerWhatsApp(
  groupId: number,
  customerPhones: string[] | null,
  templateName: string,
  params?: string[],
  // The customer's message an order was made from: its confirmation answers it.
  answers: ChatContext['answers'] = false
) {
  if (!customerPhones || customerPhones.length === 0) return;
  await Promise.allSettled(
    customerPhones.map((p) => sendWhatsAppTemplate(p, templateName, 'he', params, undefined, {
      chat: { groupId, source: 'auto', sentBy: null, answers },
    }))
  );
}

/**
 * 💰 to the baker and the owner. Money paid ahead for an order (`order`) names
 * that order instead of the balance: before delivery nothing is charged yet,
 * so the balance would call the money loose credit.
 */
export async function notifyPrepayment(
  groupId: number,
  data: {
    customerName: string;
    amount: string;
    balance: number;
    order?: { id: number; due: number };
  }
) {
  const recipients = await getRecipientsByRole(groupId, ['baker']);
  await sendToRecipients(recipients, (lang) => {
    const order = data.order;
    const lines = [
      `<b>💰 ${esc(data.customerName)} ${t('notify.prepayment', lang)} ₪${data.amount}${order ? ` ${t('notify.prepaid_suffix', lang)}` : ''}</b>`,
    ];
    if (order) {
      lines.push(
        order.due > 0
          ? t('notify.prepaid_due', lang).replace('{id}', String(order.id)).replace('{due}', order.due.toFixed(0))
          : `✅ ${t('notify.prepaid_settled', lang).replace('{id}', String(order.id))}`
      );
    } else if (data.balance === 0) {
      lines.push(`✅ ${t('notify.settled', lang)}`);
    } else if (data.balance > 0) {
      lines.push(`${t('notify.credit_balance', lang)}: ₪${data.balance.toFixed(0)}`);
    } else {
      lines.push(`${t('notify.remaining_debt', lang)}: ₪${Math.abs(data.balance).toFixed(0)}`);
    }
    return lines.join('\n');
  });
}

export async function notifyBalanceAlert(
  groupId: number,
  data: { customerName: string; balance: string }
) {
  const recipients = await getRecipientsByRole(groupId, ['manager']);
  await sendToRecipients(recipients, (lang) =>
    `⚠️ ${esc(data.customerName)} ${t('notify.balance_alert', lang)} ₪${Math.abs(Number(data.balance))}`
  );
}

export async function notifyMemberJoined(
  groupId: number,
  data: { memberName: string; role: string }
) {
  const recipients = await getRecipientsByRole(groupId, ['owner']);
  await sendToRecipients(recipients, (lang) =>
    `👋 ${esc(data.memberName)} ${t('notify.member_joined', lang)} ${t(`role.${data.role}`, lang)}`
  );
}

/** The bread lines and their total, one line per bread type (Telegram HTML). */
function breadTotalLines(bakeLines: BakeLine[], lang: 'en' | 'he', totalKey = 'notify.prep_total'): string[] {
  const lines: string[] = [];
  const byLabel = new Map<string, number>();
  for (const l of bakeLines) byLabel.set(l.breadTypeName, (byLabel.get(l.breadTypeName) ?? 0) + l.quantity);
  for (const [label, qty] of byLabel) lines.push(`${esc(label)}: ${qty} ${t('notify.loaves', lang)}`);
  const total = bakeLines.reduce((s, l) => s + l.quantity, 0);
  lines.push(`<b>${t(totalKey, lang)}:</b> ${total} ${t('notify.loaves', lang)}`);
  return lines;
}

/** How much of each starter and tangzhong to prepare, whole grams; empty when there is nothing to prepare. */
function prepSectionLines(prep: PrepLine[], lang: 'en' | 'he'): string[] {
  if (prep.length === 0) return [];
  const g = (grams: number) => `${Math.round(grams)}ג`;
  const lines = ['', `<b>${t('notify.prep_heading', lang)}:</b>`];
  for (const p of prep) {
    const split = p.split
      ? ` (${esc(p.split.flourName)} ${g(p.split.flourGrams)} · ${esc(p.split.liquidName)} ${g(p.split.liquidGrams)})`
      : '';
    lines.push(`${esc(p.name)} ${g(p.grams)}${split}`);
  }
  return lines;
}

/**
 * The day-before prep message (Telegram HTML): tomorrow's breads, then how much
 * of each starter and tangzhong to prepare. Grams are whole grams, like the
 * recipe block in the bakers' day message; "להכין" is left out when there is nothing to prepare.
 */
export function prepReminderText(
  tomorrow: string,
  bake: { lines: BakeLine[]; prep: PrepLine[] },
  lang: 'en' | 'he' = 'he'
): string {
  return [
    `<b>📋 ${t('notify.prep_title', lang)}</b>`,
    formatWeekdayShort(tomorrow),
    '',
    ...breadTotalLines(bake.lines, lang),
    ...prepSectionLines(bake.prep, lang),
  ].join('\n');
}

/**
 * What a baker is told after answering a בהקדם order with a button (Telegram
 * HTML). After לישה: how much starter and tangzhong to prepare and the mixing
 * weights (`recipeBlock`, already HTML, from buildRecipeBlockForOrders). After
 * אפייה: what to bake. The bread lines stand in when there is nothing else to
 * show, so a reply is never empty.
 */
export function mixingReplyText(
  kind: 'mix' | 'bake',
  bake: { lines: BakeLine[]; prep: PrepLine[] },
  recipeBlock: string,
  lang: 'en' | 'he',
  weightsOnScreen: boolean
): string {
  if (kind === 'bake') {
    return [`<b>🍞 ${t('mixing.reply_bake_title', lang)}</b>`, ...breadTotalLines(bake.lines, lang, 'mixing.reply_total')].join('\n');
  }
  const prep = prepSectionLines(bake.prep, lang);
  const lines = [`<b>🥣 ${t('mixing.reply_mix_title', lang)}</b>`, ...prep];
  // The kitchen screen carries the weights; Telegram keeps only the starter and tangzhong grams.
  if (recipeBlock) lines.push('', weightsOnScreen ? `<i>${t('mixing.weights_on_screen', lang)}</i>` : recipeBlock);
  if (prep.length === 0 && !recipeBlock) lines.push(...breadTotalLines(bake.lines, lang, 'mixing.reply_total'));
  return lines.join('\n');
}

/** What a day message says about today's bake: the bread lines, and the weights unless the screen has them. */
function todayPartLines(
  today: { lines: BakeLine[]; recipeBlock?: string },
  weightsOnScreen: boolean,
  lang: Lang
): string[] {
  const out = [`🍞 <b>${t('notify.today_title', lang)}</b>`, ...breadTotalLines(today.lines, lang, 'notify.today_total')];
  if (weightsOnScreen) return [...out, `<i>${t('notify.on_screen_weights', lang)}</i>`];
  if (today.recipeBlock) out.push('', today.recipeBlock);
  return [...out, `<i>${t('notify.on_screen', lang)}</i>`];
}

/**
 * The bakers' day message (Telegram HTML): today's bake (morning slot only),
 * then, after a blank line, tomorrow's prep as the prep reminder has it. Null
 * when both are empty.
 */
export function dayMessageText(
  parts: {
    today: { lines: BakeLine[]; recipeBlock?: string } | null;
    tomorrow: { date: string; lines: BakeLine[]; prep: PrepLine[] } | null;
    weightsOnScreen: boolean;
  },
  lang: Lang
): string | null {
  const blocks: string[] = [];
  if (parts.today && parts.today.lines.length > 0) {
    blocks.push(todayPartLines(parts.today, parts.weightsOnScreen, lang).join('\n'));
  }
  if (parts.tomorrow && parts.tomorrow.lines.length > 0) {
    blocks.push(prepReminderText(parts.tomorrow.date, parts.tomorrow, lang));
  }
  return blocks.length > 0 ? blocks.join('\n\n') : null;
}

/** Sends the day message to the bakers; nothing goes out when it has nothing to say. */
export async function sendDayMessage(
  groupId: number,
  parts: Parameters<typeof dayMessageText>[0]
): Promise<{ sent: number; failed: number }> {
  if (dayMessageText(parts, 'he') === null) return { sent: 0, failed: 0 };
  const recipients = await getRecipientsByRole(groupId, ['baker']);
  // Joined, the two parts can pass Telegram's cap (a recipe block on a busy
  // day), and then no baker would get either. Over it, they go separately.
  const tooLong = (['he', 'en'] as const).some((l) => (dayMessageText(parts, l) ?? '').length > TG_TEXT_MAX);
  if (tooLong && parts.today && parts.tomorrow) {
    console.warn(`[notify] day message for group ${groupId} passes ${TG_TEXT_MAX}, sent as two messages`);
    const a = await sendToRecipients(recipients, (lang) => dayMessageText({ ...parts, tomorrow: null }, lang) ?? '');
    const b = await sendToRecipients(recipients, (lang) => dayMessageText({ ...parts, today: null }, lang) ?? '');
    return { sent: a.sent + b.sent, failed: a.failed + b.failed };
  }
  return await sendToRecipients(recipients, (lang) => dayMessageText(parts, lang) ?? '');
}

// ---- A customer's WhatsApp message, forwarded to Telegram ----

/** What became of the file a message carried. */
export type ForwardedFile =
  | { state: 'ready'; bytes: Buffer; mimeType: string | null }
  | { state: 'too_big'; sizeBytes: number }
  | { state: 'unavailable' };

export interface WhatsAppForward {
  /** Meta's id of the message (wamid), which its Telegram copies are recorded under. */
  messageId: string;
  sender: InboundItem['sender'];
  content: InboundContent;
  /** Null for a message without a file. Fetched once, shared by every recipient. */
  file: ForwardedFile | null;
}

/** One group to tell, with the customers of that group the sender's number belongs to. */
export interface WhatsAppForwardTarget {
  groupId: number;
  customers: { id: number; name: string }[];
  /** The conversation in this group that the forward's open-chat button leads to. */
  chatId: number;
  /** The message as stored in that conversation: what the create-order button reads. */
  messageId: number;
}

// Telegram: 4096 characters a message, 1024 a caption. HTML length is counted,
// which is at least the visible length, so the limits are never exceeded.
// Telegram's hard cap on one message. TG_TEXT_LIMIT (4000) is the budget the
// splitting aims for, leaving room for what is added afterwards; this is what
// the added line is checked against.
const TG_TEXT_MAX = 4096;
const TG_TEXT_LIMIT = 4000;
const TG_CAPTION_LIMIT = 1024;
/** The "MB" of Telegram's 50 MB file limit and of the size shown to the owner. */
export const BYTES_PER_MB = 1000 * 1000;

/** Digits stay left-to-right inside Hebrew text only when isolated (U+2066 ... U+2069). */
const isolate = (s: string) => `\u2066${s}\u2069`;

/** Escaped chunks of `raw`, none longer than the limit once escaped; the first has its own, smaller room. */
function splitEscaped(raw: string, firstLimit: number, restLimit: number): string[] {
  const chunks: string[] = [];
  let cur = '';
  let limit = Math.max(firstLimit, 1);
  for (const ch of Array.from(raw)) {
    const piece = esc(ch);
    if (cur.length + piece.length > limit) {
      chunks.push(cur);
      cur = '';
      limit = restLimit;
    }
    cur += piece;
  }
  if (cur || chunks.length === 0) chunks.push(cur);
  return chunks;
}

/** The "who" line of a forwarded or copied WhatsApp message: the customers' names, else the WhatsApp name and number. */
export function waSenderLine(sender: InboundItem['sender'], customers: { id: number; name: string }[]): string {
  if (customers.length > 0) {
    return `<b>${t('notify.customer')}:</b> ${customers.map((c) => esc(c.name)).join(' / ')}`;
  }
  const who = [
    sender.name ? esc(sender.name) : null,
    sender.phone ? isolate(`+${sender.phone}`) : t('notify.wa_unknown_number'),
  ].filter(Boolean);
  return `<b>${t('notify.wa_from')}:</b> ${who.join(' ')}`;
}

/** Hebrew name of a WhatsApp message type; the raw type (logged by the handler) never reaches the owner. */
function typeLabel(type: string): string {
  for (const key of [`notify.wa_type.${type}`, `notify.wa_media.${type}`]) {
    const label = t(key);
    if (label !== key) return label;
  }
  return t('notify.wa_type.unknown');
}

/** What to log of a failed Telegram call: grammY's own error carries the whole request, message text included. */
function describeSendError(err: unknown): unknown {
  return err instanceof GrammyError ? { method: err.method, code: err.error_code, description: err.description } : err;
}

/** The part of the message after the header: an HTML lead line and the raw (long, unescaped) text. */
function describeContent(content: InboundContent, file: ForwardedFile | null): { lead: string[]; text: string } {
  switch (content.kind) {
    case 'text':
      return { lead: [], text: content.text };
    case 'media': {
      const kind = t(`notify.wa_media.${content.media}`);
      const lead: string[] = [];
      if (file?.state === 'too_big') {
        lead.push(`<i>${t('notify.wa_media_too_big').replace('{kind}', kind).replace('{size}', (file.sizeBytes / BYTES_PER_MB).toFixed(1))}</i>`);
      } else if (file?.state === 'unavailable') {
        lead.push(`<i>${t('notify.wa_media_failed').replace('{kind}', kind)}</i>`);
      }
      return { lead, text: content.caption ?? '' };
    }
    case 'location':
      return { lead: [t('notify.wa_location')], text: [content.name, content.address].filter(Boolean).join('\n') };
    case 'contacts':
      return {
        lead: [t('notify.wa_contacts')],
        text: content.lines
          .map((c) => [c.name, ...c.phones.map(isolate)].filter(Boolean).join(' — '))
          .join('\n'),
      };
    case 'reaction':
      return { lead: [`${t('notify.wa_reacted')} ${esc(content.emoji)}`], text: '' };
    case 'reaction_removed':
      return { lead: [], text: '' };
    case 'other':
      return { lead: [`${t('notify.wa_unsupported')} (${typeLabel(content.type)})`], text: '' };
  }
}

interface ForwardPlan {
  /** Text messages, in order; the first carries the button. */
  parts: string[];
  /** Caption of the file, when there is one to send. */
  fileCaption: string | null;
  keyboard: InlineKeyboard;
  /** The owner's who-got-it line when it did not fit the last text: sent last, on its own. */
  tail?: string;
}


/** A head and the text under it, the text cut (with …) so the whole fits in one Telegram message. */
function headWithText(head: string, text: string): string {
  const chunks = splitEscaped(text, TG_TEXT_LIMIT - head.length, TG_TEXT_LIMIT);
  return head + chunks[0] + (chunks.length > 1 ? '…' : '');
}

function planForward(msg: WhatsAppForward, target: WhatsAppForwardTarget): ForwardPlan {
  const head = `<b>💬 ${t('notify.wa_message')}</b>\n${waSenderLine(msg.sender, target.customers)}`;
  const { lead, text } = describeContent(msg.content, msg.file);
  const info = lead.join('\n');
  const keyboard = forwardKeyboard({
    chatId: target.chatId,
    customerId: target.customers.length === 1 ? target.customers[0].id : null,
    orderFrom: canMakeOrder(msg.content) ? target.messageId : null,
  });

  const prefix = (info ? `${head}\n\n${info}` : head) + (text ? (info ? '\n' : '\n\n') : '');
  const chunks = text ? splitEscaped(text, TG_TEXT_LIMIT - prefix.length, TG_TEXT_LIMIT) : [];
  const parts = chunks.length ? [prefix + chunks[0], ...chunks.slice(1)] : [prefix];

  if (msg.file?.state === 'ready') {
    // The header rides on the file itself when it and the caption fit; otherwise
    // the text goes first and the file keeps just the header.
    if (parts.length === 1 && parts[0].length <= TG_CAPTION_LIMIT) {
      return { parts: [], fileCaption: parts[0], keyboard };
    }
    return { parts, fileCaption: head, keyboard };
  }
  return { parts, fileCaption: null, keyboard };
}

const MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
  'video/mp4': 'mp4', 'video/3gpp': '3gp', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3',
  'audio/aac': 'aac', 'audio/mp4': 'm4a', 'audio/amr': 'amr', 'application/pdf': 'pdf',
};

function fileName(media: MediaKind, filename: string | null, mimeType: string | null): string {
  if (filename) return filename;
  const ext = MIME_EXT[(mimeType ?? '').split(';')[0].trim()] ?? 'bin';
  return `${media}.${ext}`;
}

/**
 * The message id of a sent file message and the file reference Telegram gave it
 * (the chat keeps it to show the file later): the largest size of a photo,
 * else the video, voice, audio or document.
 */
function sentFile(m: Message): { messageId: number; fileId: string | null } {
  // Telegram may hand a .webp document back as a sticker.
  const fileId =
    m.photo?.at(-1)?.file_id ?? m.video?.file_id ?? m.voice?.file_id ?? m.audio?.file_id ?? m.document?.file_id ?? m.sticker?.file_id ?? null;
  return { messageId: m.message_id, fileId };
}

/**
 * The file itself, as Telegram's matching kind. A sticker goes as a document:
 * sendSticker takes only the strict 512 px formats and refuses the animated
 * ones. When Telegram refuses a photo, video or audio (dimensions, codec) the
 * file is re-sent as a document rather than lost: nobody can open this number
 * in a WhatsApp app to fetch it from there.
 */
async function sendForwardedFile(
  chatId: string,
  content: Extract<InboundContent, { kind: 'media' }>,
  file: Extract<ForwardedFile, { state: 'ready' }>,
  opts: { caption: string; parse_mode: 'HTML'; reply_markup?: InlineKeyboard }
): Promise<{ messageId: number; fileId: string | null }> {
  const api = getBot().api;
  const name = fileName(content.media, content.filename, file.mimeType ?? content.mimeType);
  const input = () => new InputFile(file.bytes, name);
  const mime = (file.mimeType ?? content.mimeType ?? '').toLowerCase();
  try {
    switch (content.media) {
      case 'image': return sentFile(await api.sendPhoto(chatId, input(), opts));
      case 'video': return sentFile(await api.sendVideo(chatId, input(), opts));
      case 'voice':
        if (mime.startsWith('audio/ogg')) return sentFile(await api.sendVoice(chatId, input(), opts));
        return sentFile(await api.sendAudio(chatId, input(), opts));
      case 'audio': return sentFile(await api.sendAudio(chatId, input(), opts));
      case 'document':
      case 'sticker': break;
    }
  } catch (err) {
    console.warn(`[wa-webhook] Telegram refused the ${content.media}, sending it as a document:`, describeSendError(err));
  }
  return sentFile(await api.sendDocument(chatId, input(), opts));
}

/**
 * The owner's plan with the who-got-it line ending its last text message, or,
 * when that would pass Telegram's limit, as a message of its own after
 * everything else.
 */
function withRecipientsLine(plan: ForwardPlan, line: string): ForwardPlan {
  if (!line) return plan;
  if (plan.parts.length > 0) {
    const last = plan.parts[plan.parts.length - 1];
    if (last.length + line.length <= TG_TEXT_MAX) return { ...plan, parts: [...plan.parts.slice(0, -1), last + line] };
  } else if (plan.fileCaption !== null && plan.fileCaption.length + line.length <= TG_CAPTION_LIMIT) {
    return { ...plan, fileCaption: plan.fileCaption + line };
  }
  return { ...plan, tail: line.trim() };
}

/** Sends one recipient's copy; the ids of every Telegram message it became, so a reply to any of them is answered. */
async function deliverForward(
  chatId: string,
  msg: WhatsAppForward,
  plan: ForwardPlan
): Promise<{ ids: number[]; fileId: string | null }> {
  const api = getBot().api;
  const ids: number[] = [];
  let fileId: string | null = null;
  let keyboard: InlineKeyboard | undefined = plan.keyboard;
  for (const part of plan.parts) {
    ids.push((await api.sendMessage(chatId, part, { parse_mode: 'HTML', reply_markup: keyboard })).message_id);
    keyboard = undefined;
  }
  if (plan.fileCaption !== null && msg.content.kind === 'media' && msg.file?.state === 'ready') {
    const file = await sendForwardedFile(chatId, msg.content, msg.file, {
      caption: plan.fileCaption,
      parse_mode: 'HTML',
      reply_markup: keyboard,
    });
    ids.push(file.messageId);
    fileId = file.fileId;
    if (!fileId) console.warn(`[wa-webhook] Telegram returned no file id for the forwarded ${msg.content.media}, chatId ${chatId}: the chat can't show it`);
  }
  if (msg.content.kind === 'location') {
    ids.push((await api.sendLocation(chatId, msg.content.latitude, msg.content.longitude)).message_id);
  }
  if (plan.tail) {
    // The content already arrived: a failed who-got-it line must not count the owner as failed.
    try {
      ids.push((await api.sendMessage(chatId, plan.tail, { parse_mode: 'HTML' })).message_id);
    } catch (err) {
      console.error(`[wa-webhook] recipients line to chatId ${chatId} failed:`, describeSendError(err));
    }
  }
  return { ids, fileId };
}

/**
 * A staff answer that went to the customer, copied to the other owners and
 * managers who got the forward (`chatIds`: the chats holding a copy in this
 * group), so everyone sees what was said. The owner's copy names who got it.
 * Returns the copies sent, which are recorded so a reply to one also reaches
 * the customer.
 */
export async function notifyWhatsAppReplied(
  groupId: number,
  chatIds: string[],
  data: { replierName: string; senderLine: string; text: string }
): Promise<{ chatId: string; messageId: number }[]> {
  const recipients = (await getRecipientsByRole(groupId, ['manager'])).filter((r) => chatIds.includes(r.chatId));
  if (recipients.length === 0) return [];
  const head = `${t('notify.wa_replied').replace('{name}', esc(data.replierName))}\n${data.senderLine}\n\n`;
  const text = headWithText(head, data.text);
  const { delivered } = await sendEach(recipients, () => ({ text }));
  return delivered.map((d) => ({ chatId: d.chatId, messageId: d.messageId }));
}

/**
 * Tells whoever wrote an answer from the app that WhatsApp accepted it and then
 * could not deliver it (or never took it): the customer, why, their text, and
 * the button to the chat. Only to them, and only while they are still an owner
 * or manager of the group. Returns the message sent, which is recorded so a
 * reply to it also reaches the customer.
 */
export async function notifyWhatsAppAnswerFailed(
  groupId: number,
  writerTelegramId: string,
  data: { chatId: number; senderLine: string; text: string; what: string; reason: string | null }
): Promise<{ chatId: string; messageId: number }[]> {
  const recipients = (await getRecipientsByRole(groupId, ['manager'])).filter((r) => r.chatId === writerTelegramId);
  if (recipients.length === 0) return [];
  const head =
    `${t('notify.wa_answer_failed').replace('{what}', esc(data.what))}\n${data.senderLine}\n` +
    (data.reason ? `<b>${t('notify.wa_reason')}:</b> ${esc(data.reason)}\n` : '') +
    '\n';
  const text = headWithText(head, data.text);
  const { delivered } = await sendEach(recipients, () => ({ text, replyMarkup: openChatKeyboard(data.chatId) }));
  return delivered.map((d) => ({ chatId: d.chatId, messageId: d.messageId }));
}

/**
 * Forward a customer's WhatsApp message to the owner and managers of each
 * target group. One recipient failing doesn't stop the others and is logged
 * like any send; when NOBODY got it this throws, so the caller can release its
 * dedupe claim and let Meta's retry bring the message back. Partial success
 * counts as delivered. Nothing is sent (and nothing thrown) when outbound is
 * disabled or no group has a recipient.
 */
export async function notifyWhatsAppMessage(
  targets: WhatsAppForwardTarget[],
  msg: WhatsAppForward
): Promise<{ sent: number; failed: number; fileId: string | null }> {
  type Job = { chatId: string; name: string; plan: ForwardPlan; lang: Lang; copy: Omit<ForwardCopy, 'messageId'> };
  // Per group: the others first, the owner's copy after, naming who got it.
  const groups: { others: Job[]; owners: Job[] }[] = [];
  for (const target of targets) {
    const recipients = await getRecipientsByRole(target.groupId, ['manager']);
    if (recipients.length === 0) {
      console.warn(`[wa-webhook] group ${target.groupId} has no owner or manager to forward to`);
    }
    const plan = planForward(msg, target);
    const copy = {
      groupId: target.groupId,
      inboundMessageId: msg.messageId,
      waPhone: msg.sender.phone,
      customerId: target.customers.length === 1 ? target.customers[0].id : null,
      senderLine: waSenderLine(msg.sender, target.customers),
    };
    const jobs = recipients.map((r) => ({ chatId: r.chatId, name: r.name, plan, lang: r.language, isOwner: r.isOwner, copy: { ...copy, chatId: r.chatId } }));
    groups.push({ others: jobs.filter((j) => !j.isOwner), owners: jobs.filter((j) => j.isOwner) });
  }

  const total = groups.reduce((n, g) => n + g.others.length + g.owners.length, 0);
  if (!outboundAllowed()) {
    logSuppressed(`WhatsApp message forward to ${total} recipient(s)`);
    return { sent: 0, failed: 0, fileId: null };
  }

  let sent = 0;
  let fileId: string | null = null;
  let failed = 0;
  const copies: ForwardCopy[] = [];
  const run = async (jobs: Job[], planOf: (j: Job) => ForwardPlan) => {
    const results = await Promise.allSettled(jobs.map((j) => deliverForward(j.chatId, msg, planOf(j))));
    const reached: string[] = [];
    const missed: string[] = [];
    results.forEach((res, i) => {
      if (res.status === 'fulfilled') {
        sent += 1;
        reached.push(jobs[i].name);
        // The buttons are on the first message of the forward (see deliverForward).
        res.value.ids.forEach((messageId, n) => copies.push({ ...jobs[i].copy, messageId, orderButton: n === 0 && canMakeOrder(msg.content) }));
        fileId ??= res.value.fileId;
      } else {
        failed += 1;
        missed.push(jobs[i].name);
        console.error(`[wa-webhook] Telegram forward failed to chatId ${jobs[i].chatId}:`, describeSendError(res.reason));
      }
    });
    return { reached, missed };
  };
  const seen = await Promise.all(groups.map((g) => run(g.others, (j) => j.plan)));
  await Promise.all(
    groups.map((g, i) => run(g.owners, (j) => withRecipientsLine(j.plan, recipientsLine(seen[i].reached, seen[i].missed, j.lang))))
  );
  await recordForwardCopies(copies);
  if (sent === 0 && failed > 0) {
    throw new Error(`[wa-webhook] the forward reached none of ${failed} recipient(s)`);
  }
  return { sent, failed, fileId };
}
