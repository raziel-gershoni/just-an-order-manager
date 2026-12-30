import { after } from 'next/server';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import { db } from '@/db';
import { customerPhones, customers, users, waChatMessages, waChatViews, waChats } from '@/db/schema';
import { findCustomersByPhone } from './customer-phones';
import { markWhatsAppRead } from './whatsapp';
import { t } from './i18n';
import {
  previewText,
  type ChatContent,
  type ChatCustomer,
  type ChatHeader,
  type ChatListItem,
  type ChatMessageView,
  type ChatPoll,
  displayNumber,
  parseChatNumber,
  waDigits,
} from './wa-chat-types';

/**
 * What the chat screens read: the list, the waiting count, one chat's live poll
 * (messages, who else is here, who has seen the customer's last message) and
 * older pages. Every query is scoped to the caller's group.
 */

/** Presence: "here" is a poll within this many seconds, "writing" a typing poll within the second. */
const HERE_SECONDS = 25;
const TYPING_SECONDS = 15;
const PAGE = 100;
/** A write's timestamp is taken before its commit, so a poll may miss a row stamped just before its own `since`; asking again for this much earlier closes that. The client merges by id, so repeats are harmless. */
const OVERLAP_SECONDS = 2;
const WINDOW_MS = 24 * 3600 * 1000;

/**
 * Meta's read receipt goes out once the response has gone, so opening a chat
 * never waits for it. Outside a request (where after() is unavailable) it is
 * sent at once, not awaited. Never throws.
 */
function markReadAfterResponse(wamid: string): void {
  const send = async () => {
    try {
      await markWhatsAppRead(wamid);
    } catch (err) {
      console.error('[wa-chats] read receipt failed:', wamid, err);
    }
  };
  try {
    after(send);
  } catch (err) {
    console.warn('[wa-chats] no request to run the read receipt after, sending it now:', wamid, err);
    void send();
  }
}

/** The database clock as ISO text with microseconds (a Date would round it). */
const dbNow = sql<string>`to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** Active customers' numbers in this group, keyed by the normalized number, customers in id order. */
export async function customersByNumber(groupId: number): Promise<Map<string, ChatCustomer[]>> {
  const rows = await db
    .select({ id: customers.id, name: customers.name, optOut: customers.reminderOptOut, phone: customerPhones.phone, label: customerPhones.name })
    .from(customerPhones)
    .innerJoin(customers, eq(customers.id, customerPhones.customerId))
    .where(and(eq(customers.groupId, groupId), eq(customers.isActive, true)))
    .orderBy(asc(customers.id), asc(customerPhones.id));
  const map = new Map<string, ChatCustomer[]>();
  for (const r of rows) {
    const key = parseChatNumber(r.phone);
    if (!key) continue;
    const list = map.get(key) ?? [];
    const same = list.find((c) => c.id === r.id);
    // The same number saved twice on one customer: the first label given counts.
    if (same) same.label ??= labelText(r.label);
    else list.push({ id: r.id, name: r.name, label: labelText(r.label), optOut: r.optOut });
    map.set(key, list);
  }
  return map;
}

/** A number's label as saved, or null when it says nothing. */
function labelText(name: string | null): string | null {
  return name?.trim() || null;
}

/** A chat's key into `customersByNumber`: Meta's digits, read the same way as the stored numbers. */
function numberKey(phone: string | null): string | null {
  return phone ? waDigits(phone) : null;
}

/**
 * The one display rule of the list and the chat header. The label tells two
 * numbers of one customer apart; one that only repeats the customer's name
 * says nothing, and a number on several customers shows each different label once.
 */
function displayOf(chat: { phone: string | null; profileName: string | null }, linked: ChatCustomer[]): { display: string; label: string | null; saved: boolean; hidden: boolean } {
  const hidden = chat.phone === null;
  if (linked.length > 0) {
    const labels = new Set(linked.filter((c) => c.label !== null && c.label !== c.name.trim()).map((c) => c.label));
    return { display: linked.map((c) => c.name).join(' / '), label: [...labels].join(' / ') || null, saved: true, hidden };
  }
  if (chat.profileName) return { display: chat.profileName, label: null, saved: false, hidden };
  if (chat.phone === null) return { display: t('chats.hidden_number'), label: null, saved: false, hidden: true };
  return { display: displayNumber(chat.phone), label: null, saved: false, hidden: false };
}

// The subqueries name wa_chats.id in plain SQL: drizzle drops the table name from
// a column in a one-table select, so ${waChats.id} would read the inner m.id.
/** A list row shows a short line: at most this many characters (code points, so an emoji is never cut in half), then an ellipsis. */
const PREVIEW_MAX = 100;
function capPreview(text: string): string {
  const chars = Array.from(text);
  return chars.length <= PREVIEW_MAX ? text : chars.slice(0, PREVIEW_MAX).join('') + '…';
}

export async function listChats(groupId: number): Promise<ChatListItem[]> {
  const [rows, byNumber] = await Promise.all([
    db
      .select({
        id: waChats.id,
        phone: waChats.phone,
        profileName: waChats.profileName,
        lastMessageAt: waChats.lastMessageAt,
        waitingSince: waChats.waitingSince,
        last: sql<{ content: ChatContent; status: ChatListItem['lastStatus']; errorCode: number | null } | null>`(select jsonb_build_object('content', m.content, 'status', m.status, 'errorCode', m.error_code) from ${waChatMessages} m where m.chat_id = wa_chats.id order by m.id desc limit 1)`,
      })
      .from(waChats)
      .where(and(eq(waChats.groupId, groupId), sql`exists (select 1 from ${waChatMessages} m where m.chat_id = wa_chats.id)`))
      .orderBy(sql`${waChats.lastMessageAt} desc nulls last`, desc(waChats.id)),
    customersByNumber(groupId),
  ]);
  return rows.map((r) => {
    const key = numberKey(r.phone);
    return {
      id: r.id,
      ...displayOf(r, (key && byNumber.get(key)) || []),
      phone: r.phone ? r.phone.replace(/\D/g, '') : null,
      preview: r.last ? capPreview(previewText(r.last.content)) : '',
      lastStatus: r.last?.status ?? null,
      lastErrorCode: r.last?.errorCode ?? null,
      lastMessageAt: r.lastMessageAt ? r.lastMessageAt.toISOString() : null,
      waiting: r.waitingSince !== null,
    };
  });
}

export async function waitingCount(groupId: number): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(waChats)
    .where(and(eq(waChats.groupId, groupId), sql`${waChats.waitingSince} is not null`));
  return row?.n ?? 0;
}

const messageColumns = {
  id: waChatMessages.id,
  direction: waChatMessages.direction,
  source: waChatMessages.source,
  sentByName: users.name,
  content: waChatMessages.content,
  hasFile: sql<boolean>`${waChatMessages.tgFileId} is not null`,
  status: waChatMessages.status,
  errorCode: waChatMessages.errorCode,
  missedDevice: waChatMessages.missedDevice,
  createdAt: waChatMessages.createdAt,
};

function toView(r: {
  id: number; direction: ChatMessageView['direction']; source: ChatMessageView['source']; sentByName: string | null;
  content: ChatContent; hasFile: boolean; status: ChatMessageView['status']; errorCode: number | null; missedDevice: boolean; createdAt: Date;
}): ChatMessageView {
  return { ...r, createdAt: r.createdAt.toISOString() };
}

/**
 * One poll of an open chat: records that this user is here (and typing), marks
 * the customer's messages read at WhatsApp once, and answers what changed.
 * Null when the chat is not in the group. Statements: one to find the chat and
 * read the database clock, then four at once (view upsert, read claim,
 * messages, presence) beside the customer lookup.
 */
export async function pollChat(
  chatId: number,
  groupId: number,
  user: { id: number },
  input: { afterId: number | null; since: string | null; typing: boolean }
): Promise<ChatPoll | null> {
  const [chat] = await db
    .select({
      id: waChats.id,
      phone: waChats.phone,
      profileName: waChats.profileName,
      lastInboundAt: waChats.lastInboundAt,
      waitingSince: waChats.waitingSince,
      now: dbNow,
      latestIn: sql<number | null>`(select max(m.id) from ${waChatMessages} m where m.chat_id = ${chatId} and m.direction = 'in')`,
      customerWrote: sql<boolean>`exists (select 1 from ${waChatMessages} m where m.chat_id = ${chatId} and m.direction = 'in' and m.content->>'kind' <> 'reaction')`,
    })
    .from(waChats)
    .where(and(eq(waChats.id, chatId), eq(waChats.groupId, groupId)));
  if (!chat) return null;

  // Read once, with the chat row: a customer message that lands while the other
  // statements run is neither marked read nor seen by this poll (the next one gets it).
  const latestIn = chat.latestIn;

  const upsertView = db.execute(sql`
    insert into ${waChatViews} (chat_id, user_id, last_seen_at, typing_at, seen_through_id, seen_through_at)
    values (${chatId}, ${user.id}, now(), ${input.typing ? sql`now()` : sql`null`}, ${latestIn}::int, case when ${latestIn}::int is null then null else now() end)
    on conflict (chat_id, user_id) do update set
      last_seen_at = now(),
      typing_at = excluded.typing_at,
      seen_through_at = case when excluded.seen_through_id > coalesce(${waChatViews.seenThroughId}, 0) then now() else ${waChatViews.seenThroughAt} end,
      seen_through_id = case when excluded.seen_through_id > coalesce(${waChatViews.seenThroughId}, 0) then excluded.seen_through_id else ${waChatViews.seenThroughId} end`);

  // One UPDATE claims the unread messages, so two viewers at once send one receipt.
  // marked_read_at is not a change the screen shows: updated_at stays as it is.
  const claim = latestIn === null ? Promise.resolve() : db
    .update(waChatMessages)
    .set({ markedReadAt: sql`now()` })
    .where(and(eq(waChatMessages.chatId, chatId), eq(waChatMessages.direction, 'in'), sql`${waChatMessages.markedReadAt} is null`, sql`${waChatMessages.id} <= ${latestIn}`))
    .returning({ id: waChatMessages.id, wamid: waChatMessages.waMessageId })
    .then(async (claimed) => {
      const newest = claimed.reduce<(typeof claimed)[number] | null>((a, r) => (!a || r.id > a.id ? r : a), null);
      if (newest?.wamid) markReadAfterResponse(newest.wamid);
    });

  const base = db
    .select(messageColumns)
    .from(waChatMessages)
    .leftJoin(users, eq(users.id, waChatMessages.sentBy));
  const messages = (async () => {
    if (input.afterId === null) {
      const rows = await base.where(eq(waChatMessages.chatId, chatId)).orderBy(desc(waChatMessages.id)).limit(PAGE);
      return rows.reverse();
    }
    const changed = input.since
      ? sql`or ${waChatMessages.updatedAt} > ${input.since}::timestamptz - make_interval(secs => ${OVERLAP_SECONDS})`
      : sql``;
    return base
      .where(and(eq(waChatMessages.chatId, chatId), sql`(${waChatMessages.id} > ${input.afterId} ${changed})`))
      .orderBy(asc(waChatMessages.id));
  })();

  const presence = db
    .select({
      userId: waChatViews.userId,
      name: users.name,
      here: sql<boolean>`${waChatViews.lastSeenAt} > now() - make_interval(secs => ${HERE_SECONDS})`,
      typing: sql<boolean>`coalesce(${waChatViews.typingAt} > now() - make_interval(secs => ${TYPING_SECONDS}), false)`,
      seenThroughId: waChatViews.seenThroughId,
      seenThroughAt: waChatViews.seenThroughAt,
    })
    .from(waChatViews)
    .innerJoin(users, eq(users.id, waChatViews.userId))
    .where(and(eq(waChatViews.chatId, chatId), ne(waChatViews.userId, user.id)))
    .orderBy(asc(waChatViews.userId));

  const linked = chat.phone
    ? findCustomersByPhone(chat.phone).then((rows) =>
        rows
          .filter((c) => c.groupId === groupId)
          .map((c) => ({ id: c.id, name: c.name, label: c.phones.map((p) => labelText(p.name)).find((l) => l !== null) ?? null, optOut: c.reminderOptOut }))
      )
    : Promise.resolve<ChatCustomer[]>([]);

  const [, , messageRows, presenceRows, customerRows] = await Promise.all([upsertView, claim, messages, presence, linked]);

  const { display, label } = displayOf(chat, customerRows);
  const header: ChatHeader = {
    id: chat.id,
    phone: chat.phone,
    display,
    label,
    profileName: chat.profileName,
    customers: customerRows,
    windowClosesAt: chat.lastInboundAt ? new Date(chat.lastInboundAt.getTime() + WINDOW_MS).toISOString() : null,
    waiting: chat.waitingSince !== null,
    customerWrote: chat.customerWrote,
  };
  return {
    serverTime: chat.now,
    chat: header,
    messages: messageRows.map(toView),
    others: presenceRows.filter((p) => p.here).map((p) => ({ name: p.name, typing: p.typing })),
    seenBy: presenceRows
      .filter((p) => latestIn !== null && p.seenThroughId !== null && p.seenThroughId >= latestIn && p.seenThroughAt)
      .map((p) => ({ name: p.name, at: p.seenThroughAt!.toISOString() })),
  };
}

/** The 100 messages before `beforeId`, in id order. Null when the chat is not in the group. */
export async function olderMessages(chatId: number, groupId: number, beforeId: number): Promise<ChatMessageView[] | null> {
  const [chat] = await db.select({ id: waChats.id }).from(waChats).where(and(eq(waChats.id, chatId), eq(waChats.groupId, groupId)));
  if (!chat) return null;
  const rows = await db
    .select(messageColumns)
    .from(waChatMessages)
    .leftJoin(users, eq(users.id, waChatMessages.sentBy))
    .where(and(eq(waChatMessages.chatId, chatId), sql`${waChatMessages.id} < ${beforeId}`))
    .orderBy(desc(waChatMessages.id))
    .limit(PAGE);
  return rows.reverse().map(toView);
}
