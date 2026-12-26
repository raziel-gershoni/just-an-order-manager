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

/** True when a fill UPDATE changed a row; false when the key is taken (guard, or a concurrent fill hit the unique index). Other errors throw. */
async function fillKey(update: PromiseLike<unknown[]>): Promise<boolean> {
  try {
    return (await update).length > 0;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    if ((e.code ?? e.cause?.code) === '23505') return false;
    throw err;
  }
}

/**
 * The chat of this customer in this group; created when missing. Found by
 * phone, else by BSUID, and both keys are kept on the one chat: a chat found by
 * one key learns the other when it is given. A key another chat already holds
 * is never moved (logged at info); the two chats stay as they are.
 */
export async function chatIdFor(
  groupId: number,
  key: { phone: string | null; bsuid: string | null },
  profileName?: string | null
): Promise<number> {
  if (!key.phone && !key.bsuid) throw new Error('chatIdFor needs a phone or a bsuid');
  const { phone, bsuid } = key;
  const find = async (col: 'phone' | 'bsuid', value: string) => {
    const [row] = await db
      .select({ id: waChats.id, phone: waChats.phone, bsuid: waChats.bsuid, profileName: waChats.profileName })
      .from(waChats)
      .where(and(eq(waChats.groupId, groupId), eq(waChats[col], value)))
      .limit(1);
    return row ?? null;
  };

  let chat = phone ? await find('phone', phone) : null;
  if (chat && bsuid && !chat.bsuid) {
    // Only when no other chat of the group holds this BSUID (the unique index).
    const filled = await fillKey(
      db.update(waChats).set({ bsuid }).where(and(eq(waChats.id, chat.id), sql`not exists (select 1 from ${waChats} w where w.group_id = ${groupId} and w.bsuid = ${bsuid})`)).returning({ id: waChats.id })
    );
    if (!filled) console.info(`[wa-chats] bsuid already on another chat, group ${groupId}, number ending ${last4(phone)}: chats left as they are`);
  }
  if (!chat && bsuid) {
    chat = await find('bsuid', bsuid);
    if (chat && phone && !chat.phone) {
      const filled = await fillKey(
        db.update(waChats).set({ phone }).where(and(eq(waChats.id, chat.id), sql`not exists (select 1 from ${waChats} w where w.group_id = ${groupId} and w.phone = ${phone})`)).returning({ id: waChats.id })
      );
      if (!filled) console.info(`[wa-chats] phone already on another chat, group ${groupId}, number ending ${last4(phone)}: chats left as they are`);
    }
  }
  if (!chat) {
    await db.insert(waChats).values({ groupId, phone, bsuid }).onConflictDoNothing();
    chat = (phone ? await find('phone', phone) : null) ?? (bsuid ? await find('bsuid', bsuid) : null);
    if (!chat) throw new Error(`wa chat not found after insert, group ${groupId}`);
  }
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
  // One statement: the message and the chat's waiting mark stand or fall together,
  // so a retry after a failure still finds the chat unmarked and marks it. A
  // repeat delivery inserts nothing, so the update finds no new row and does nothing.
  const name = item.sender.name;
  const waiting =
    content.kind !== 'reaction'
      ? sql`, waiting_since = coalesce(waiting_since, now()), cleared_by = null, cleared_at = null`
      : sql``;
  await db.execute(sql`
    with inserted as (
      insert into ${waChatMessages} (chat_id, direction, source, content, wa_message_id)
      values (${chatId}, 'in', 'customer', ${JSON.stringify(content)}::jsonb, ${item.messageId})
      on conflict do nothing
      returning id
    )
    update ${waChats} set last_message_at = now(), last_inbound_at = now(), profile_name = coalesce(${name}::text, profile_name)${waiting}
    where id = ${chatId} and exists (select 1 from inserted)`);
  return { chatId };
}

/** The Telegram file id of a stored media message, for the media route. Never throws. */
export async function setInboundFileId(waMessageId: string, tgFileId: string): Promise<void> {
  try {
    await db
      .update(waChatMessages)
      .set({ tgFileId, updatedAt: sql`now()` })
      .where(and(eq(waChatMessages.waMessageId, waMessageId), eq(waChatMessages.direction, 'in')));
  } catch (err) {
    console.error(`[wa-chats] could not save the file id of ${waMessageId}:`, err);
  }
}

const TICKS: ChatStatus[] = ['sent', 'delivered', 'read', 'failed'];

/** Move an outgoing message's delivery status forward (never back, never off read or refused). Never throws. */
// Not filtered by group: outbound wamids are globally unique and only direction 'out' rows are touched.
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

/**
 * Staff decided the customer's last message needs no answer: the chat stops
 * waiting and a note says who (nothing happens when it isn't waiting, so a
 * double tap adds one note). One statement, so a failure leaves neither half
 * (the client has no interactive transactions).
 */
export async function markNoAnswerNeeded(chatId: number, userId: number): Promise<void> {
  const content: ChatContent = { kind: 'no_answer_needed' };
  await db.execute(sql`
    with target as (
      select id from ${waChats} where id = ${chatId} and waiting_since is not null
    ), note as (
      insert into ${waChatMessages} (chat_id, direction, source, sent_by, content)
      select id, 'note', 'app', ${userId}, ${JSON.stringify(content)}::jsonb from target
    )
    update ${waChats} set waiting_since = null, cleared_by = ${userId}, cleared_at = now()
    where id in (select id from target)`);
}
