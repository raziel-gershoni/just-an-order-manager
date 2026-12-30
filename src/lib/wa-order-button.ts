import { after } from 'next/server';
import { GrammyError } from 'grammy';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { waChatMessages, waChats, waForwardCopies } from '@/db/schema';
import { getBot } from './bot';
import { outboundAllowed, logSuppressed } from './outbound';
import { withRetry } from './order-buttons';
import { forwardKeyboard } from './wa-forward-keyboard';

/**
 * An order was made from this customer message: take the create-order button off
 * every copy of it on Telegram, after the response. Never throws: the order is
 * saved, and a button left behind opens that order (src/lib/order-from-chat.ts).
 */
export async function removeOrderButtonAfterResponse(chatMessageId: number): Promise<void> {
  try {
    after(() => removeOrderButton(chatMessageId));
  } catch (err) {
    console.error('[wa-order-button] could not run after the response, running now', { chatMessageId }, err);
    await removeOrderButton(chatMessageId);
  }
}

async function removeOrderButton(chatMessageId: number): Promise<void> {
  try {
    const copies = await db
      .select({
        id: waForwardCopies.id,
        tgChatId: waForwardCopies.chatId,
        tgMessageId: waForwardCopies.messageId,
        customerId: waForwardCopies.customerId,
        chatId: waChats.id,
      })
      .from(waChatMessages)
      .innerJoin(waChats, eq(waChats.id, waChatMessages.chatId))
      .innerJoin(
        waForwardCopies,
        and(eq(waForwardCopies.inboundMessageId, waChatMessages.waMessageId), eq(waForwardCopies.groupId, waChats.groupId))
      )
      .where(and(eq(waChatMessages.id, chatMessageId), eq(waForwardCopies.orderButton, true)))
      .orderBy(asc(waForwardCopies.id));
    if (copies.length === 0) return;
    if (!outboundAllowed()) {
      logSuppressed(`Telegram update of ${copies.length} message(s) for chat message ${chatMessageId}`);
      return;
    }
    // One copy per person, so each edit goes to another Telegram chat.
    const done = await Promise.all(copies.map((c) => takeOff(c)));
    const ids = copies.filter((_, i) => done[i]).map((c) => c.id);
    if (ids.length > 0) await db.update(waForwardCopies).set({ orderButton: false }).where(inArray(waForwardCopies.id, ids));
    console.info('[wa-order-button] removed', { chatMessageId, copies: ids.length, left: copies.length - ids.length });
  } catch (err) {
    console.error('[wa-order-button] removing failed', { chatMessageId }, err);
  }
}

/** True when the copy no longer shows the button (or can never be edited again). */
async function takeOff(c: { tgChatId: string; tgMessageId: number; customerId: number | null; chatId: number }): Promise<boolean> {
  const where = { chatId: c.tgChatId, messageId: c.tgMessageId };
  try {
    await withRetry(where, () =>
      getBot().api.editMessageReplyMarkup(c.tgChatId, c.tgMessageId, {
        reply_markup: forwardKeyboard({ chatId: c.chatId, customerId: c.customerId, orderFrom: null }),
      })
    );
    return true;
  } catch (err) {
    if (err instanceof GrammyError && /message is not modified/i.test(err.description)) return true;
    if (err instanceof GrammyError && (err.error_code === 400 || err.error_code === 403)) {
      // The message or the chat is gone (deleted, bot blocked): nothing left to change.
      console.warn('[wa-order-button] message can no longer be edited', { ...where, code: err.error_code, description: err.description });
      return true;
    }
    console.error('[wa-order-button] edit failed', where, err);
    return false;
  }
}
