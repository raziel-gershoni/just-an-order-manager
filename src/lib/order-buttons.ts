import { after } from 'next/server';
import { GrammyError } from 'grammy';
import type { InlineKeyboardButton } from 'grammy/types';
import { and, asc, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { groupMembers, orders, tgDeliveredMessages, tgOrderButtons, users } from '@/db/schema';
import { getBot } from './bot';
import { outboundAllowed, logSuppressed } from './outbound';
import { t, type Lang } from './i18n';
import { recipientsLine } from './recipients-line';
import { escapeHtml } from './telegram-html';
import { orderStaffSummary } from './order-staff-summary';
import { orderPaymentState } from './order-totals';

/**
 * The bot's order buttons, kept in step with the order: אשר on a new order and
 * in the morning approval list, נמסר on a ready order, שולם in the morning
 * unpaid list, and לישה / אפייה on the question asked about an open בהקדם order
 * (src/lib/asap-question.ts; both go as soon as the order is answered, given a
 * date, delivered or cancelled). Every message that carries them is recorded when it is sent
 * (`tg_order_buttons`), and whenever an order's status or paid flag changes,
 * from the app or from any chat, the buttons that no longer apply are taken off
 * every copy. The text stays as sent.
 *
 * The 📦 delivered message (`deliveredMessage`, sent to the owner and managers
 * for every delivery) is kept in step as a whole instead: its payment line and
 * שולם button are redrawn from the order whenever its payment changes, so the
 * line says what is true now (in the app the delivery is saved a moment before
 * the payment, so the first copy usually goes out unpaid). It can go back to
 * unpaid, button included, when a payment is undone. Its copies are recorded in
 * `tg_delivered_messages`, with what each shows, so an unchanged order costs no
 * edit.
 *
 * Any other button never comes back: an order stepped back and made ready
 * again gets a fresh ready message. Messages sent before this existed, and messages older
 * than TRACK_DAYS, keep what they show; the bot checks every tap against the
 * same rule (`orderButtonApplies`), so a button left behind can't act on an
 * order that moved on, and a tap on it takes it off.
 *
 * The edits run after the response (an order unpaid for weeks sits on a list
 * every morning, so paying it can touch dozens of messages), one at a time per
 * chat, waiting when Telegram asks to slow down. Limit: two changes to orders
 * on the same list in the same instant can each edit it from their own read,
 * and the older edit can land last and leave a button that no longer applies;
 * nothing tracks it then, and a tap on it is refused and takes it off. Two
 * payment changes to one order in the same instant can likewise leave its
 * delivered message showing the older one, until its payment next changes.
 */

export type OrderButtonAction = 'confirm' | 'deliver' | 'pay' | 'mix' | 'bake';

const ACTIONS: readonly OrderButtonAction[] = ['confirm', 'deliver', 'pay', 'mix', 'bake'];

/** How long a sent button is kept in step. */
const TRACK_DAYS = 30;

/** Tries per edit when Telegram answers 429 (too many requests). */
const EDIT_ATTEMPTS = 3;

/** The callback data of an order button, as the bot route matches it. */
export function orderButtonData(action: OrderButtonAction, orderId: number): string {
  switch (action) {
    case 'confirm':
      return `order_status:${orderId}:confirmed`;
    case 'deliver':
      return `order_status:${orderId}:delivered`;
    case 'pay':
      return `order_pay:${orderId}:paid`;
    case 'mix':
    case 'bake':
      return `order_asap:${orderId}:${action}`;
  }
}

/** The order button behind callback data, or null for any other button (📝, a link). */
export function parseOrderButton(
  data: string | undefined
): { orderId: number; action: OrderButtonAction } | null {
  const m = data?.match(/^order_(?:status|pay|asap):(\d+):\w+$/);
  if (!m) return null;
  const orderId = Number(m[1]);
  const action = ACTIONS.find((a) => orderButtonData(a, orderId) === data);
  return action ? { orderId, action } : null;
}

/** What a button's rule reads of its order. */
export type ButtonOrderState = {
  status: string;
  paid: boolean;
  deliveryType: string;
  deliveryDate: string | null;
  mixingDay: string | null;
};

/**
 * Whether a button still does what it says: אשר while the order waits for
 * approval, נמסר while it is ready, שולם while it is delivered and not paid,
 * לישה and אפייה while the order is an open, undated בהקדם order that nobody
 * has answered yet (a pending one is asked too).
 */
export function orderButtonApplies(action: OrderButtonAction, order: ButtonOrderState): boolean {
  switch (action) {
    case 'confirm':
      return order.status === 'pending';
    case 'deliver':
      return order.status === 'ready';
    case 'pay':
      return order.status === 'delivered' && !order.paid;
    case 'mix':
    case 'bake':
      return (
        order.deliveryType === 'asap' &&
        order.deliveryDate === null &&
        order.status !== 'delivered' &&
        order.status !== 'cancelled' &&
        order.mixingDay === null
      );
  }
}

export type DeliveredMessage = { text: string; keyboard: InlineKeyboardButton[][] };

/**
 * The 📦 delivered message for an order, as it should read now: who and what,
 * then its payment, either paid or what is still due (and what was paid toward
 * it so far) with a שולם button. Null when the order is gone.
 */
export async function deliveredMessage(orderId: number, lang: Lang): Promise<DeliveredMessage | null> {
  const [order] = await db
    .select({ groupId: orders.groupId, paid: orders.paid })
    .from(orders)
    .where(eq(orders.id, orderId))
    .limit(1);
  if (!order) return null;
  const [summary, { paidAmount, due }] = await Promise.all([
    orderStaffSummary(orderId),
    orderPaymentState(orderId, order.groupId),
  ]);
  if (!summary) return null;

  const name = escapeHtml(summary.customerName);
  const lines = [
    `<b>📦 ${t('notify.order_delivered', lang)}</b>`,
    ``,
    summary.itemsSummary ? `${name} — ${escapeHtml(summary.itemsSummary)}` : name,
  ];
  // שולם only while there is money to collect; a tap is still held to
  // orderButtonApplies.
  const owes = !order.paid && due > 0;
  if (order.paid) {
    // No amount: the flag also stands for "settled" on money that never came
    // in full (a partial amount typed at the door, "mark as paid").
    lines.push(`✅ ${t('notify.delivered_paid', lang)}`);
  } else if (owes) {
    // "Paid", not "paid in advance": money taken at the door stays on the
    // order when it is set back to unpaid.
    const paidSoFar = paidAmount > 0 ? [`${t('notify.delivered_paid', lang)}: ₪${paidAmount.toFixed(0)}`] : [];
    lines.push([...paidSoFar, `${t('bot.to_be_paid', lang)}: ₪${due.toFixed(0)}`].join(' · '));
  }
  return {
    text: lines.join('\n'),
    keyboard: owes ? [[{ text: `✅ ${t('bot.paid_in_full', lang)}`, callback_data: orderButtonData('pay', orderId) }]] : [],
  };
}

/** What a copy of the delivered message shows, as stored to tell whether it needs an edit. */
function deliveredContent(message: DeliveredMessage): string {
  return JSON.stringify([message.text, message.keyboard]);
}

/**
 * Record the delivered message just sent to these chats. Never throws: the
 * messages went out either way, and keep showing what they were sent with.
 */
export async function recordDeliveredMessages(
  orderId: number,
  sent: { chatId: string; messageId: number; language: Lang; message: DeliveredMessage }[]
): Promise<void> {
  if (sent.length === 0) return;
  try {
    await db.insert(tgDeliveredMessages).values(
      sent.map((m) => ({
        chatId: m.chatId,
        messageId: m.messageId,
        orderId,
        language: m.language,
        content: deliveredContent(m.message),
      }))
    );
    await db
      .delete(tgDeliveredMessages)
      .where(lt(tgDeliveredMessages.createdAt, sql`now() - make_interval(days => ${TRACK_DAYS})`));
  } catch (err) {
    console.error('[order-buttons] recording the delivered message failed; its copies keep what they were sent with', {
      orderId,
      messages: sent.length,
    }, err);
  }
}

/**
 * Record a keyboard just sent to these chats. Only a keyboard made entirely of
 * order buttons is recorded: the message is rebuilt from these rows when a
 * button goes, and a button missing from them would be lost. Never throws: the
 * messages went out either way.
 */
export async function recordOrderButtons(
  sent: { chatId: string; messageId: number }[],
  keyboard: InlineKeyboardButton[][] | undefined
): Promise<void> {
  if (!keyboard || sent.length === 0) return;
  const buttons: { position: number; label: string; data: string; orderId: number; action: OrderButtonAction }[] = [];
  for (const [position, row] of keyboard.entries()) {
    for (const button of row) {
      const data = 'callback_data' in button ? button.callback_data : undefined;
      const parsed = parseOrderButton(data);
      if (!data || !parsed) return;
      buttons.push({ position, label: button.text, data, ...parsed });
    }
  }
  if (buttons.length === 0) return;

  try {
    await db.insert(tgOrderButtons).values(
      sent.flatMap((m) =>
        buttons.map((b) => ({
          chatId: m.chatId,
          messageId: m.messageId,
          position: b.position,
          orderId: b.orderId,
          action: b.action,
          label: b.label,
          callbackData: b.data,
        }))
      )
    );
    await db
      .delete(tgOrderButtons)
      .where(lt(tgOrderButtons.createdAt, sql`now() - make_interval(days => ${TRACK_DAYS})`));
  } catch (err) {
    console.error('[order-buttons] recording sent buttons failed; these messages keep the buttons they were sent with', {
      messages: sent.length,
      orderIds: [...new Set(buttons.map((b) => b.orderId))],
    }, err);
  }
}

/**
 * How the message carrying this button is kept in step here, so a tap on it
 * leaves the editing to refreshOrderButtons: 'delivered' for a 📦 delivered
 * message (redrawn whole), 'buttons' for a recorded keyboard. Null for neither
 * (sent before tracking, older than TRACK_DAYS) and on a failed read: the bot
 * then takes the button off the tapped message itself, as before tracking.
 */
export async function buttonTracking(
  chatId: number | string,
  messageId: number,
  callbackData: string
): Promise<'delivered' | 'buttons' | null> {
  try {
    const [[delivered], [button]] = await Promise.all([
      db
        .select({ id: tgDeliveredMessages.id })
        .from(tgDeliveredMessages)
        .where(and(eq(tgDeliveredMessages.chatId, String(chatId)), eq(tgDeliveredMessages.messageId, messageId)))
        .limit(1),
      db
        .select({ id: tgOrderButtons.id })
        .from(tgOrderButtons)
        .where(
          and(
            eq(tgOrderButtons.chatId, String(chatId)),
            eq(tgOrderButtons.messageId, messageId),
            eq(tgOrderButtons.callbackData, callbackData)
          )
        )
        .limit(1),
    ]);
    return delivered ? 'delivered' : button ? 'buttons' : null;
  } catch (err) {
    console.error('[order-buttons] tracked-button read failed', { chatId, messageId, callbackData }, err);
    return null;
  }
}

/**
 * refreshOrderButtons once the response has gone out, so neither a screen nor
 * a tap waits on the edits. Never throws; if the refresh can't be put off it
 * runs now (and says so).
 */
export async function refreshOrderButtonsAfterResponse(orderIds: number[]): Promise<void> {
  try {
    after(() => refreshOrderButtons(orderIds));
  } catch (err) {
    console.error('[order-buttons] could not run the refresh after the response, running it now', { orderIds }, err);
    await refreshOrderButtons(orderIds);
  }
}

/**
 * Take the buttons that no longer apply off every recorded message carrying a
 * button for one of these orders, and redraw their delivered messages. Call it
 * after anything that changes an order's status or paid flag. Never throws: the
 * change it follows is already saved, and a button left behind is still
 * checked when tapped.
 */
export async function refreshOrderButtons(orderIds: number[]): Promise<void> {
  const ids = [...new Set(orderIds)];
  if (ids.length === 0) return;
  try {
    const [messages, deliveredRows] = await Promise.all([
      db
        .selectDistinct({ chatId: tgOrderButtons.chatId, messageId: tgOrderButtons.messageId })
        .from(tgOrderButtons)
        .where(inArray(tgOrderButtons.orderId, ids)),
      db
        .select({
          id: tgDeliveredMessages.id,
          chatId: tgDeliveredMessages.chatId,
          messageId: tgDeliveredMessages.messageId,
          orderId: tgDeliveredMessages.orderId,
          language: tgDeliveredMessages.language,
          content: tgDeliveredMessages.content,
        })
        .from(tgDeliveredMessages)
        .where(inArray(tgDeliveredMessages.orderId, ids))
        .orderBy(asc(tgDeliveredMessages.id)),
    ]);
    if (messages.length === 0 && deliveredRows.length === 0) return;
    if (!outboundAllowed()) {
      logSuppressed(
        `Telegram update of ${messages.length + deliveredRows.length} message(s) for order(s) ${ids.join(', ')}`
      );
      return;
    }

    // Every button on those messages, not only these orders': a morning list
    // carries several orders, and a keyboard is replaced whole.
    const rows = messages.length
      ? await db
          .select({
            id: tgOrderButtons.id,
            chatId: tgOrderButtons.chatId,
            messageId: tgOrderButtons.messageId,
            position: tgOrderButtons.position,
            action: tgOrderButtons.action,
            label: tgOrderButtons.label,
            callbackData: tgOrderButtons.callbackData,
            status: orders.status,
            paid: orders.paid,
            deliveryType: orders.deliveryType,
            deliveryDate: orders.deliveryDate,
            mixingDay: orders.mixingDay,
          })
          .from(tgOrderButtons)
          .innerJoin(orders, eq(orders.id, tgOrderButtons.orderId))
          .where(
            or(...messages.map((m) => and(eq(tgOrderButtons.chatId, m.chatId), eq(tgOrderButtons.messageId, m.messageId))))
          )
          .orderBy(asc(tgOrderButtons.position), asc(tgOrderButtons.id))
      : [];

    // Chats in parallel, each chat's messages one at a time: Telegram limits
    // how fast one chat can be written to.
    const byChat = new Map<string, (() => Promise<void>)[]>();
    const queue = (chatId: string, task: () => Promise<void>) =>
      byChat.set(chatId, [...(byChat.get(chatId) ?? []), task]);
    const keyboards = new Map<string, ButtonRow[]>();
    for (const r of rows) {
      const key = `${r.chatId}:${r.messageId}`;
      keyboards.set(key, [...(keyboards.get(key) ?? []), r]);
    }
    for (const buttons of keyboards.values()) queue(buttons[0].chatId, () => updateMessage(buttons));
    // One drawing per order and language, shared by its copies.
    const drawn = new Map<string, Promise<DeliveredMessage | null>>();
    const draw = (orderId: number, lang: Lang) => {
      const key = `${orderId}:${lang}`;
      if (!drawn.has(key)) drawn.set(key, deliveredMessage(orderId, lang));
      return drawn.get(key) as Promise<DeliveredMessage | null>;
    };
    for (const d of deliveredRows) queue(d.chatId, () => updateDeliveredMessage(d, draw));

    await Promise.all(
      [...byChat.values()].map(async (tasks) => {
        for (const task of tasks) await task();
      })
    );
  } catch (err) {
    console.error('[order-buttons] refresh failed', { orderIds: ids }, err);
  }
}

type ButtonRow = ButtonOrderState & {
  id: number;
  chatId: string;
  messageId: number;
  position: number;
  action: OrderButtonAction;
  label: string;
  callbackData: string;
};

/** One message: drop its buttons that no longer apply. Never throws. */
async function updateMessage(buttons: ButtonRow[]): Promise<void> {
  const { chatId, messageId } = buttons[0];
  const stale = buttons.filter((b) => !orderButtonApplies(b.action, b));
  if (stale.length === 0) return;
  const removed = stale.map((b) => b.callbackData);

  const rows = new Map<number, InlineKeyboardButton[]>();
  for (const b of buttons) {
    if (!orderButtonApplies(b.action, b)) continue;
    rows.set(b.position, [...(rows.get(b.position) ?? []), { text: b.label, callback_data: b.callbackData }]);
  }
  const keyboard = [...rows.values()];

  let forget = stale;
  try {
    await withRetry({ chatId, messageId }, () =>
      getBot().api.editMessageReplyMarkup(
        chatId,
        messageId,
        keyboard.length ? { reply_markup: { inline_keyboard: keyboard } } : undefined
      )
    );
    console.info('[order-buttons] removed', { chatId, messageId, removed, left: keyboard.length });
  } catch (err) {
    if (err instanceof GrammyError && /message is not modified/i.test(err.description)) {
      // Already showing exactly this: another change got there first.
    } else if (err instanceof GrammyError && (err.error_code === 400 || err.error_code === 403)) {
      // The message or the chat is gone (deleted, bot blocked): nothing left to keep in step.
      console.warn('[order-buttons] message can no longer be edited, forgetting it', {
        chatId,
        messageId,
        code: err.error_code,
        description: err.description,
      });
      forget = buttons;
    } else {
      // Kept: the next change to one of its orders, or a tap, tries again.
      console.error('[order-buttons] edit failed', { chatId, messageId, removed }, err);
      return;
    }
  }

  try {
    await db.delete(tgOrderButtons).where(inArray(tgOrderButtons.id, forget.map((b) => b.id)));
  } catch (err) {
    console.error('[order-buttons] forgetting removed buttons failed', { chatId, messageId, removed }, err);
  }
}

type DeliveredRow = {
  id: number;
  chatId: string;
  messageId: number;
  orderId: number;
  language: Lang;
  content: string;
};

/**
 * The owner's copy keeps its who-got-it line when redrawn: the other copies
 * recorded for the order (they reached someone), by name. Empty for any other
 * chat. The stored content stays the line-free drawing, so the comparison that
 * skips an unchanged redraw is the same for every copy.
 */
async function ownerLine(chatId: string, orderId: number, lang: Lang): Promise<string> {
  const [owner] = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(groupMembers, eq(groupMembers.userId, users.id))
    .innerJoin(orders, eq(orders.groupId, groupMembers.groupId))
    .where(and(eq(users.telegramId, chatId), eq(groupMembers.role, 'owner'), eq(orders.id, orderId)))
    .limit(1);
  if (!owner) return '';
  const others = await db
    .selectDistinct({ id: users.id, name: users.name })
    .from(tgDeliveredMessages)
    .innerJoin(users, eq(users.telegramId, tgDeliveredMessages.chatId))
    .where(and(eq(tgDeliveredMessages.orderId, orderId), ne(tgDeliveredMessages.chatId, chatId)))
    .orderBy(asc(users.id));
  return recipientsLine(others.map((o) => o.name), [], lang);
}

/**
 * One copy of a delivered message: redraw it if the order now reads otherwise.
 * Never throws.
 */
async function updateDeliveredMessage(
  row: DeliveredRow,
  draw: (orderId: number, lang: Lang) => Promise<DeliveredMessage | null>
): Promise<void> {
  const { chatId, messageId, orderId } = row;
  try {
    const message = await draw(orderId, row.language);
    if (!message) return;
    const content = deliveredContent(message);
    if (content === row.content) return;
    // The names are a nicety: failing to read them must not cost the redraw.
    let line = '';
    try {
      line = await ownerLine(chatId, orderId, row.language);
    } catch (err) {
      console.error('[order-buttons] owner recipients line failed, redrawing without it', { chatId, orderId }, err);
    }
    const text = message.text + line;
    try {
      // No reply_markup takes the keyboard off.
      await withRetry({ chatId, messageId }, () =>
        getBot().api.editMessageText(chatId, messageId, text, {
          parse_mode: 'HTML',
          ...(message.keyboard.length ? { reply_markup: { inline_keyboard: message.keyboard } } : {}),
        })
      );
      console.info('[order-buttons] delivered message redrawn', { chatId, messageId, orderId, owes: message.keyboard.length > 0 });
    } catch (err) {
      if (err instanceof GrammyError && /message is not modified/i.test(err.description)) {
        // Already showing exactly this: another change got there first.
      } else if (err instanceof GrammyError && (err.error_code === 400 || err.error_code === 403)) {
        // The message or the chat is gone (deleted, bot blocked): nothing left to keep in step.
        console.warn('[order-buttons] delivered message can no longer be edited, forgetting it', {
          chatId,
          messageId,
          orderId,
          code: err.error_code,
          description: err.description,
        });
        await db.delete(tgDeliveredMessages).where(eq(tgDeliveredMessages.id, row.id));
        return;
      } else {
        // Kept as it was: the next change to the order, or a tap, tries again.
        console.error('[order-buttons] delivered message edit failed', { chatId, messageId, orderId }, err);
        return;
      }
    }
    await db.update(tgDeliveredMessages).set({ content }).where(eq(tgDeliveredMessages.id, row.id));
  } catch (err) {
    console.error('[order-buttons] delivered message update failed', { chatId, messageId, orderId }, err);
  }
}

/** One Telegram edit, waiting as long as a 429 asks. */
export async function withRetry(where: { chatId: string; messageId: number }, edit: () => Promise<unknown>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await edit();
      return;
    } catch (err) {
      const retryAfter = err instanceof GrammyError && err.error_code === 429 ? err.parameters.retry_after : undefined;
      if (retryAfter === undefined || attempt >= EDIT_ATTEMPTS) throw err;
      console.warn('[order-buttons] Telegram asked to slow down', { ...where, retryAfter, attempt });
      await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
    }
  }
}
