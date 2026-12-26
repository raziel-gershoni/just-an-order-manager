import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { waChatMessages, waChats } from '@/db/schema';
import { findCustomersByPhone } from './customer-phones';
import { notifyWhatsAppReplied, staffChatIds, waSenderLine } from './notifications';
import { sendWhatsAppText } from './whatsapp';
import { recordForwardCopies } from './wa-forward-copies';
import { last4 } from './whatsapp-inbound';
import { CHAT_TEXT_MAX } from './wa-chat-types';

export type SendChatTextResult =
  | { ok: true }
  | { ok: false; code: number | null; reason: 'not_found' | 'hidden_number' | 'empty' | 'too_long' | 'refused' };

/** True when the chat exists in this group. */
export async function chatInGroup(chatId: number, groupId: number): Promise<boolean> {
  const [row] = await db.select({ id: waChats.id }).from(waChats).where(and(eq(waChats.id, chatId), eq(waChats.groupId, groupId)));
  return !!row;
}

/**
 * Staff answer a customer from the app. The text goes out from the bakery's
 * number and is kept in the chat signed by the sender (sendWhatsAppText records
 * it). The other owners and managers get a Telegram copy, best effort: a
 * failure there is logged and the send still counts. Whether the 24-hour window
 * is open is Meta's call, so a refusal comes back with its code.
 */
export async function sendChatText(
  chatId: number,
  groupId: number,
  user: { id: number; name: string; telegramId: string },
  text: string
): Promise<SendChatTextResult> {
  const [chat] = await db
    .select({ id: waChats.id, phone: waChats.phone, profileName: waChats.profileName, bsuid: waChats.bsuid })
    .from(waChats)
    .where(and(eq(waChats.id, chatId), eq(waChats.groupId, groupId)));
  if (!chat) return { ok: false, code: null, reason: 'not_found' };
  if (!chat.phone) return { ok: false, code: null, reason: 'hidden_number' };
  // The text itself is sent as typed; only a text with nothing visible in it is refused.
  if (text.trim() === '') return { ok: false, code: null, reason: 'empty' };
  if (text.length > CHAT_TEXT_MAX) return { ok: false, code: null, reason: 'too_long' };

  const res = await sendWhatsAppText(chat.phone, text, { groupId, source: 'app', sentBy: user.id, answers: true });
  if (!res.ok) {
    console.warn(`[wa-chats] app send refused, chat ${chatId}, number ending ${last4(chat.phone)}, code ${res.code}`);
    return { ok: false, code: res.code, reason: 'refused' };
  }

  try {
    await copyToStaff(chat, chat.phone, groupId, user, text);
  } catch (err) {
    console.error(`[wa-chats] Telegram copies of an app answer failed, chat ${chatId}:`, err);
  }
  return { ok: true };
}

/**
 * The copies are recorded under the chat's latest customer message, so a reply
 * to one in Telegram goes to the same customer. A chat with no customer
 * message has nothing to hang them on: no copies.
 */
async function copyToStaff(
  chat: { id: number; profileName: string | null; bsuid: string | null },
  phone: string,
  groupId: number,
  user: { id: number; name: string; telegramId: string },
  text: string
): Promise<void> {
  const [latest] = await db
    .select({ wamid: waChatMessages.waMessageId })
    .from(waChatMessages)
    .where(and(eq(waChatMessages.chatId, chat.id), eq(waChatMessages.direction, 'in'), sql`${waChatMessages.waMessageId} is not null`))
    .orderBy(desc(waChatMessages.id))
    .limit(1);
  if (!latest?.wamid) return;
  const others = (await staffChatIds(groupId)).filter((c) => c !== user.telegramId);
  if (others.length === 0) return;

  const customers = (await findCustomersByPhone(phone)).filter((c) => c.groupId === groupId).map((c) => ({ id: c.id, name: c.name }));
  const senderLine = waSenderLine({ phone, bsuid: chat.bsuid, name: chat.profileName }, customers);
  const delivered = await notifyWhatsAppReplied(groupId, others, { replierName: user.name, senderLine, text });
  await recordForwardCopies(
    delivered.map((d) => ({
      chatId: d.chatId,
      messageId: d.messageId,
      groupId,
      inboundMessageId: latest.wamid!,
      waPhone: phone,
      customerId: customers.length === 1 ? customers[0].id : null,
      senderLine,
    }))
  );
}
