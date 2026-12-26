import { and, eq, sql } from 'drizzle-orm';
import { db } from '@/db';
import { waChats, waChatMessages } from '@/db/schema';
import { last4 } from './whatsapp-inbound';
// Types only: whatsapp.ts imports this module and notifications.ts imports
// whatsapp.ts, so a value import here would be a runtime cycle.
import type { InboundItem, InboundStatus } from './whatsapp-inbound';
import type { ForwardedFile } from './notifications';
import { statusRank, type ChatContent, type ChatContext, type ChatStatus } from './wa-chat-types';

/**
 * The history of every WhatsApp conversation, shown in the app's chats. The
 * writes here come from the send helpers, the inbound handler and the status
 * webhook; outbound and status writes never throw (the message already went),
 * storeInbound does, so Meta retries the webhook.
 */

/** The chat of this customer in this group: found by phone when there is one, else by BSUID; created when missing. */
export async function chatIdFor(
  groupId: number,
  key: { phone: string | null; bsuid: string | null },
  profileName?: string | null
): Promise<number> {
  if (!key.phone && !key.bsuid) throw new Error('chatIdFor needs a phone or a bsuid');
  const byPhone = !!key.phone;
  const where = byPhone
    ? and(eq(waChats.groupId, groupId), eq(waChats.phone, key.phone as string))
    : and(eq(waChats.groupId, groupId), eq(waChats.bsuid, key.bsuid as string));

  await db
    .insert(waChats)
    .values({ groupId, phone: byPhone ? key.phone : null, bsuid: byPhone ? null : key.bsuid })
    .onConflictDoNothing();
  const [chat] = await db.select({ id: waChats.id, profileName: waChats.profileName }).from(waChats).where(where).limit(1);
  if (!chat) throw new Error(`wa chat not found after insert, group ${groupId}`);
  if (profileName && profileName !== chat.profileName) {
    await db.update(waChats).set({ profileName }).where(eq(waChats.id, chat.id));
  }
  return chat.id;
}

/** A staff send (not the automatic ones) answers the customer: the chat stops waiting, with who did it. */
const clearWaiting = (by: number | null) => ({ waitingSince: null, clearedBy: by, clearedAt: sql`now()` });

/** Record one message the app sent. Never throws: the message is already out, so a failed record only costs history. */
export async function recordOutbound(input: {
  chat: ChatContext;
  phone: string;
  content: ChatContent;
  result: { ok: true; messageId: string | null } | { ok: false; code: number | null };
}): Promise<void> {
  const { chat, phone, content, result } = input;
  try {
    const chatId = await chatIdFor(chat.groupId, { phone, bsuid: null });
    const status: ChatStatus = result.ok ? 'sending' : result.code === null ? 'failed' : 'refused';
    await db.insert(waChatMessages).values({
      chatId,
      direction: 'out',
      source: chat.source,
      sentBy: chat.sentBy,
      content,
      waMessageId: result.ok ? result.messageId : null,
      status,
      errorCode: result.ok ? null : result.code,
    });
    const clears = result.ok && chat.source !== 'auto';
    await db
      .update(waChats)
      .set({ lastMessageAt: sql`now()`, ...(clears ? clearWaiting(chat.sentBy) : {}) })
      .where(eq(waChats.id, chatId));
  } catch (err) {
    console.error(`[wa-chats] could not record a send, group ${chat.groupId}, number ending ${last4(phone)}:`, err);
  }
}

function toChatContent(item: InboundItem['content'], file: ForwardedFile | null): ChatContent {
  switch (item.kind) {
    case 'media':
      return {
        kind: 'media',
        media: item.media,
        mimeType: item.mimeType,
        caption: item.caption,
        filename: item.filename,
        file: file?.state ?? 'unavailable',
      };
    case 'reaction_removed':
      // Never stored today (the handler returns first); total anyway.
      return { kind: 'reaction', emoji: '' };
    default:
      return item;
  }
}

/** Store a customer's message. Throws on a database error so Meta's retry brings it back. A repeat delivery changes nothing. */
export async function storeInbound(groupId: number, item: InboundItem, file: ForwardedFile | null): Promise<{ chatId: number }> {
  const chatId = await chatIdFor(groupId, { phone: item.sender.phone, bsuid: item.sender.bsuid });
  const content = toChatContent(item.content, file);
  const inserted = await db
    .insert(waChatMessages)
    .values({ chatId, direction: 'in', source: 'customer', content, waMessageId: item.messageId })
    .onConflictDoNothing()
    .returning({ id: waChatMessages.id });
  if (inserted.length === 0) return { chatId };

  const startsWaiting = content.kind !== 'reaction';
  await db
    .update(waChats)
    .set({
      lastMessageAt: sql`now()`,
      lastInboundAt: sql`now()`,
      ...(item.sender.name ? { profileName: item.sender.name } : {}),
      ...(startsWaiting ? { waitingSince: sql`coalesce(${waChats.waitingSince}, now())`, clearedBy: null, clearedAt: null } : {}),
    })
    .where(eq(waChats.id, chatId));
  return { chatId };
}

/** The Telegram file id of a stored media message, for the media route. Never throws. */
export async function setInboundFileId(waMessageId: string, tgFileId: string): Promise<void> {
  try {
    await db
      .update(waChatMessages)
      .set({ tgFileId })
      .where(and(eq(waChatMessages.waMessageId, waMessageId), eq(waChatMessages.direction, 'in')));
  } catch (err) {
    console.error(`[wa-chats] could not save the file id of ${waMessageId}:`, err);
  }
}

const TICKS: ChatStatus[] = ['sent', 'delivered', 'read', 'failed'];

/** Move an outgoing message's delivery status forward (never back, never off read or refused). Never throws. */
export async function applyStatus(s: InboundStatus): Promise<void> {
  try {
    const next = TICKS.find((x) => x === s.status);
    if (!s.messageId || !next) {
      console.info('[wa-chats] status ignored:', s.status, s.messageId);
      return;
    }
    const code = next === 'failed' && s.error?.code != null ? Number(s.error.code) : null;
    const rank = sql`case ${waChatMessages.status}
      when 'sending' then 0 when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 when 'failed' then 4 else 5 end`;
    const rows = await db
      .update(waChatMessages)
      .set({
        status: next,
        updatedAt: sql`now()`,
        ...(next === 'failed' && code !== null && Number.isFinite(code) ? { errorCode: code } : {}),
      })
      .where(
        and(
          eq(waChatMessages.waMessageId, s.messageId),
          eq(waChatMessages.direction, 'out'),
          sql`${waChatMessages.status} not in ('read', 'refused')`,
          sql`${statusRank(next)} > ${rank}`
        )
      )
      .returning({ id: waChatMessages.id });
    if (rows.length === 0) console.info('[wa-chats] status changed nothing:', s.status, s.messageId);
  } catch (err) {
    console.error(`[wa-chats] could not apply status ${s.status} to ${s.messageId}:`, err);
  }
}

/** Staff decided the customer's last message needs no answer: the chat stops waiting, and a note says who. */
export async function markNoAnswerNeeded(chatId: number, userId: number): Promise<void> {
  await db.insert(waChatMessages).values({
    chatId,
    direction: 'note',
    source: 'app',
    sentBy: userId,
    content: { kind: 'no_answer_needed' },
  });
  await db.update(waChats).set(clearWaiting(userId)).where(eq(waChats.id, chatId));
}
