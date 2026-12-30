import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { waChats, waChatMessages } from '@/db/schema';
import { last4 } from './whatsapp-inbound';
// Types only: whatsapp.ts imports this module and notifications.ts imports
// whatsapp.ts, so a value import here would be a runtime cycle.
import type { InboundItem, InboundStatus } from './whatsapp-inbound';
import type { ForwardedFile } from './notifications';
import { STATUS_RANK, statusRank, type ChatContent, type ChatContext, type ChatStatus } from './wa-chat-types';

/**
 * The history of every WhatsApp conversation, shown in the app's chats. The
 * writes here come from the send helpers, the inbound handler and the status
 * webhook; outbound and status writes never throw (the message already went),
 * storeInbound does, so Meta retries the webhook.
 */

/**
 * A string safe for jsonb and text columns: a NUL character or a lone
 * surrogate (both can arrive in a customer's text, name or file name) makes
 * the insert fail, and the webhook would then answer 500 forever.
 */
export function cleanText(s: string): string {
  return s.replaceAll('\u0000', '').toWellFormed();
}

/** Every string inside a content object, cleaned (the content is stored as jsonb). */
export function cleanContent<T>(value: T): T {
  if (typeof value === 'string') return cleanText(value) as T;
  if (Array.isArray(value)) return value.map(cleanContent) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleanContent(v)])) as T;
  }
  return value;
}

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
  profileName = profileName ? cleanText(profileName) : profileName;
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

/**
 * What the staff member has seen of the chat: their own view row's
 * seen_through_id when they have one, else the chat's latest customer message.
 * The one answer an app send or a no-answer note gives is "through" this id.
 * Null when there is nothing to answer.
 */
const answersThroughSql = (chatId: number, userId: number | null) => sql`(
  select case
    when ${userId}::int is not null and exists (select 1 from wa_chat_views v where v.chat_id = ${chatId}::int and v.user_id = ${userId}::int)
      then (select v.seen_through_id from wa_chat_views v where v.chat_id = ${chatId}::int and v.user_id = ${userId}::int)
    else (select max(m.id) from wa_chat_messages m where m.chat_id = ${chatId}::int and m.direction = 'in')
  end)`;

/** The chat's latest customer message, for an answer that was not written looking at the chat (Telegram, a customer's screen). */
const latestInSql = (chatId: number) => sql`(select max(m.id) from wa_chat_messages m where m.chat_id = ${chatId}::int and m.direction = 'in')`;

/** The message's id when it is in this chat, else null: a customer's other number is another chat, with nothing answered in it. */
const messageInChatSql = (chatId: number, messageId: number) => sql`(select m.id from wa_chat_messages m where m.id = ${messageId}::int and m.chat_id = ${chatId}::int)`;

/**
 * The one rule for "waiting": the time of the earliest customer message (not a
 * reaction) that no staff answer covers. A row covers the messages up to its
 * answers_through_id when it is a staff send or a no-answer note whose delivery
 * has not failed or been refused. `through` adds a row not yet visible to the
 * statement (the note a no-answer inserts in the same statement).
 *
 * An "answer needed" note starts the count over: only it and the rows after it
 * cover anything, and its own answers_through_id stops just before the message
 * it asks to answer (markAnswerNeeded). So a tick that arrives later for an
 * earlier answer can't end the wait it started.
 */
const waitingSinceSql = (chatIdCol: ReturnType<typeof sql>, through: ReturnType<typeof sql> = sql`0`) => sql`(
  select min(m.created_at) from wa_chat_messages m
  where m.chat_id = ${chatIdCol} and m.direction = 'in' and m.content->>'kind' <> 'reaction'
    and m.id > greatest(
      coalesce(${through}, 0),
      coalesce((select max(a.answers_through_id) from wa_chat_messages a
                where a.chat_id = ${chatIdCol} and a.answers_through_id is not null
                  and a.id >= coalesce((select max(n.id) from wa_chat_messages n
                                        where n.chat_id = ${chatIdCol} and n.direction = 'note' and n.content->>'kind' = 'answer_needed'), 0)
                  and coalesce(a.status, '') not in ('failed', 'refused')), 0)))`;

/** Recompute the chat's waiting mark from its messages. Throws on a database error (callers decide). */
export async function refreshWaiting(chatId: number): Promise<void> {
  await db.execute(sql`update wa_chats set waiting_since = ${waitingSinceSql(sql`wa_chats.id`)} where id = ${chatId}`);
}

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
    const stored = cleanContent(content);
    const status: ChatStatus = result.ok ? 'sending' : result.code === null ? 'failed' : 'refused';
    // Which customer messages this row answers (see the answers_through_id column).
    const answersThrough =
      typeof chat.answers === 'object'
        ? messageInChatSql(chatId, chat.answers.throughMessageId)
        : !chat.answers || chat.source === 'auto'
          ? null
          : chat.source === 'app'
            ? answersThroughSql(chatId, chat.sentBy)
            : latestInSql(chatId);
    await db.insert(waChatMessages).values({
      chatId,
      direction: 'out',
      source: chat.source,
      sentBy: chat.sentBy,
      content: stored,
      waMessageId: result.ok ? result.messageId : null,
      status,
      errorCode: result.ok ? null : result.code,
      answersThroughId: answersThrough,
    });
    await db.update(waChats).set({ lastMessageAt: sql`now()` }).where(eq(waChats.id, chatId));
    if (answersThrough) await refreshWaiting(chatId);
  } catch (err) {
    console.error(`[wa-chats] could not record a send, group ${chat.groupId}, number ending ${last4(phone)}:`, err);
  }
}

/** The file of a media message that is still being fetched: stored as 'ready' (the screen shows a quiet "on the way" until its id lands). */
export type PendingFile = 'pending';

function toChatContent(item: InboundItem['content'], file: ForwardedFile | PendingFile | null): ChatContent {
  switch (item.kind) {
    case 'media':
      return {
        kind: 'media',
        media: item.media,
        mimeType: item.mimeType,
        caption: item.caption,
        filename: item.filename,
        file: file === 'pending' ? 'ready' : (file?.state ?? 'unavailable'),
      };
    case 'reaction_removed':
      // Never stored today (the handler returns first); total anyway.
      return { kind: 'reaction', emoji: '' };
    default:
      return item;
  }
}

/**
 * Store a customer's message. Throws on a database error so Meta's retry brings it back. A repeat delivery changes nothing.
 * `file` is the fetched file's outcome, or 'pending' when the message is stored before its file is fetched (so it keeps
 * its place in the conversation); the outcome is then recorded by setInboundFileOutcome.
 * Answers with the chat and the stored message's id, the same ones on a repeat delivery.
 */
export async function storeInbound(
  groupId: number,
  item: InboundItem,
  file: ForwardedFile | PendingFile | null
): Promise<{ chatId: number; messageId: number }> {
  const name = item.sender.name ? cleanText(item.sender.name) : null;
  const chatId = await chatIdFor(groupId, { phone: item.sender.phone, bsuid: item.sender.bsuid });
  const content = cleanContent(toChatContent(item.content, file));
  // One statement: the message and the chat's waiting mark stand or fall together,
  // so a retry after a failure still finds the chat unmarked and marks it. A
  // repeat delivery inserts nothing, so the update finds no new row and does nothing.
  const waiting =
    content.kind !== 'reaction'
      ? sql`, waiting_since = coalesce(waiting_since, now())`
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
  const [stored] = await db
    .select({ id: waChatMessages.id })
    .from(waChatMessages)
    .where(and(eq(waChatMessages.chatId, chatId), eq(waChatMessages.waMessageId, item.messageId)));
  if (!stored) throw new Error(`wa message not found after insert, chat ${chatId}`);
  return { chatId, messageId: stored.id };
}

/** A stored media message whose file could not be had: the row says so and its updated_at moves, so an open chat picks it up. Never throws. */
export async function setInboundFileOutcome(waMessageId: string, state: 'too_big' | 'unavailable'): Promise<void> {
  try {
    await db.execute(sql`
      update ${waChatMessages}
      set content = jsonb_set(content, '{file}', to_jsonb(${state}::text)), updated_at = now()
      where wa_message_id = ${waMessageId} and direction = 'in' and content->>'kind' = 'media'`);
  } catch (err) {
    console.error(`[wa-chats] could not record the file outcome of ${waMessageId}:`, err);
  }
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

/** SQL for a status column's rank, written from STATUS_RANK so the order exists once. */
const statusRankSql = sql`case ${waChatMessages.status} ${sql.join(
  Object.entries(STATUS_RANK).map(([status, rank]) => sql`when ${sql.raw(`'${status}'`)} then ${sql.raw(String(rank))}`),
  sql` `
)} end`;

/** A message that this very call moved to failed: who wrote it and what it said, so its writer can be told. */
export type FailedNow = {
  chatId: number;
  source: 'customer' | 'auto' | 'app' | 'telegram';
  sentBy: number | null;
  content: ChatContent;
  errorCode: number | null;
};

/**
 * A failed for a message that did arrive: the customer uses WhatsApp on several
 * devices and one of them missed it. The message stays delivered or read and
 * still answers; the chat only says so in a quiet line. True when this call marked it.
 */
async function markMissedDevice(waMessageId: string): Promise<boolean> {
  const rows = await db
    .update(waChatMessages)
    .set({ missedDevice: true, updatedAt: sql`now()` })
    .where(
      and(
        eq(waChatMessages.waMessageId, waMessageId),
        eq(waChatMessages.direction, 'out'),
        inArray(waChatMessages.status, ['delivered', 'read']),
        eq(waChatMessages.missedDevice, false)
      )
    )
    .returning({ id: waChatMessages.id });
  return rows.length > 0;
}

/**
 * Move an outgoing message's delivery status forward, in the order of
 * STATUS_RANK (never back, never off refused): delivered and read win over a
 * failed that arrives after them, and move a failed message on. Never throws.
 * Answers with the message when this call moved it to failed (the compare-and-set
 * below is the only thing that decides that), else null, so a repeated webhook
 * tells nobody twice.
 */
// Not filtered by group: outbound wamids are globally unique and only direction 'out' rows are touched.
export async function applyStatus(s: InboundStatus): Promise<FailedNow | null> {
  try {
    const next = TICKS.find((x) => x === s.status);
    if (!s.messageId || !next) {
      console.info('[wa-chats] status ignored:', s.status, s.messageId);
      return null;
    }
    const code = next === 'failed' && s.error?.code != null ? Number(s.error.code) : null;
    const rows = await db
      .update(waChatMessages)
      .set({
        status: next,
        updatedAt: sql`now()`,
        // Failed keeps Meta's code; any other status is a message that did arrive, so no code.
        // Arriving after a failed means one of the customer's devices missed it.
        ...(next !== 'failed' ? { errorCode: null, missedDevice: sql`${waChatMessages.missedDevice} or ${waChatMessages.status} = 'failed'` } : code !== null && Number.isFinite(code) ? { errorCode: code } : {}),
      })
      .where(
        and(
          eq(waChatMessages.waMessageId, s.messageId),
          eq(waChatMessages.direction, 'out'),
          sql`${statusRank(next)} > ${statusRankSql}`
        )
      )
      .returning({
        id: waChatMessages.id,
        chatId: waChatMessages.chatId,
        answers: sql<boolean>`${waChatMessages.answersThroughId} is not null`,
        source: waChatMessages.source,
        sentBy: waChatMessages.sentBy,
        content: waChatMessages.content,
        errorCode: waChatMessages.errorCode,
      });
    if (rows.length === 0) {
      if (next === 'failed' && (await markMissedDevice(s.messageId))) {
        console.info('[wa-chats] delivered, but not to every device of the customer:', s.messageId, code);
      } else {
        console.info('[wa-chats] status changed nothing:', s.status, s.messageId);
      }
      return null;
    }
    // A staff answer that failed no longer answers (the chat may wait again); one that arrived after all answers again.
    // The mark is derived from the rows, so it is worked out after every move past sent, never from a status read
    // beforehand: a failed handled between that read and this update would leave the chat waiting for good.
    const r = rows[0];
    if (next !== 'sent' && r.answers) {
      try {
        await refreshWaiting(r.chatId);
      } catch (err) {
        // The status is saved; only the waiting mark is stale until the next change. The writer is still told.
        console.error(`[wa-chats] could not refresh the waiting mark of chat ${r.chatId} after status ${s.status}:`, err);
      }
    }
    return next === 'failed' ? { chatId: r.chatId, source: r.source, sentBy: r.sentBy, content: r.content, errorCode: r.errorCode } : null;
  } catch (err) {
    console.error(`[wa-chats] could not apply status ${s.status} to ${s.messageId}:`, err);
    return null;
  }
}

/**
 * Staff decided the customer's messages need no answer: a note says who and
 * covers what that person has seen (their own view, else the latest message),
 * so a message they have not seen yet keeps the chat waiting. Nothing happens
 * when the chat isn't waiting, so a double tap adds one note. One statement, so
 * a failure leaves neither half (the client has no interactive transactions).
 */
export async function markNoAnswerNeeded(chatId: number, userId: number): Promise<void> {
  const content: ChatContent = { kind: 'no_answer_needed' };
  await db.execute(sql`
    with target as (
      select id, ${answersThroughSql(chatId, userId)} as thr from ${waChats} where id = ${chatId} and waiting_since is not null
    ), note as (
      insert into ${waChatMessages} (chat_id, direction, source, sent_by, content, answers_through_id)
      select id, 'note', 'app', ${userId}, ${JSON.stringify(content)}::jsonb, thr from target where thr is not null
    )
    update ${waChats} set waiting_since = ${waitingSinceSql(sql`wa_chats.id`, sql`(select thr from target)`)}
    where id in (select id from target where thr is not null)`);
}

/**
 * The opposite: staff decided an answered chat needs an answer after all (it was
 * closed too early, or a promise is still open). It waits again from the last
 * thing the customer wrote, until an answer or "no answer needed" as usual.
 * Nothing happens when the chat already waits, so a double tap adds one note, or
 * when the customer never wrote more than a reaction. One statement, as above.
 */
export async function markAnswerNeeded(chatId: number, userId: number): Promise<void> {
  const content: ChatContent = { kind: 'answer_needed' };
  await db.execute(sql`
    with target as (
      select m.id as last_in, m.created_at from wa_chat_messages m
      where m.chat_id = ${chatId} and m.direction = 'in' and m.content->>'kind' <> 'reaction'
        and exists (select 1 from wa_chats c where c.id = ${chatId} and c.waiting_since is null)
      order by m.id desc limit 1
    ), note as (
      insert into ${waChatMessages} (chat_id, direction, source, sent_by, content, answers_through_id)
      select ${chatId}::int, 'note', 'app', ${userId}::int, ${JSON.stringify(content)}::jsonb, last_in - 1 from target
    )
    update ${waChats} set waiting_since = (select created_at from target)
    where id = ${chatId} and exists (select 1 from target)`);
}
