import { nanoid } from 'nanoid';
import { and, eq, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { db } from '@/db';
import { orderDrafts } from '@/db/schema';

export type DraftStatus = 'pending' | 'ready' | 'empty' | 'failed' | 'used';
export type DraftRow = typeof orderDrafts.$inferSelect;
export const DRAFT_TTL_DAYS = 7;

/**
 * One draft per Telegram message. Telegram re-sends an update it thinks failed,
 * so the insert is the dedupe: a second copy gets no row back and stops there.
 * Old drafts are pruned here rather than by a scheduled job.
 */
export async function createDraft(v: {
  groupId: number;
  createdBy: number;
  source: 'voice' | 'text';
  tgChatId: number;
  tgMessageId: number;
}): Promise<{ id: string } | null> {
  const [row] = await db
    .insert(orderDrafts)
    .values({ id: nanoid(), ...v })
    .onConflictDoNothing({ target: [orderDrafts.tgChatId, orderDrafts.tgMessageId] })
    .returning({ id: orderDrafts.id });
  await pruneDrafts();
  return row ?? null;
}

/**
 * Drops drafts past DRAFT_TTL_DAYS, except one of a customer's message that became
 * an order: it is the only record of that, and a create-order button that could
 * not be taken off the message can be tapped at any time. Never throws: a failed
 * prune only leaves old rows for the next draft to remove.
 */
async function pruneDrafts(): Promise<void> {
  try {
    await db
      .delete(orderDrafts)
      .where(
        and(
          lt(orderDrafts.createdAt, sql`now() - make_interval(days => ${DRAFT_TTL_DAYS})`),
          or(isNull(orderDrafts.chatMessageId), ne(orderDrafts.status, 'used'))
        )
      );
  } catch (e) {
    console.error('[order-draft] prune failed', e);
  }
}

/**
 * The one draft of a customer's WhatsApp message (`wa_chat_messages.id`),
 * created on the first tap; everyone who taps gets the same one, so the message
 * can become one order only. Pruned first, so an old message no order was made
 * from is read afresh.
 */
export async function chatMessageDraft(v: { groupId: number; createdBy: number; chatMessageId: number }): Promise<DraftRow> {
  await pruneDrafts();
  await db
    .insert(orderDrafts)
    .values({ id: nanoid(), source: 'whatsapp', ...v })
    .onConflictDoNothing({ target: orderDrafts.chatMessageId });
  const [row] = await db.select().from(orderDrafts).where(eq(orderDrafts.chatMessageId, v.chatMessageId)).limit(1);
  if (!row) throw new Error(`order draft not found after insert, chat message ${v.chatMessageId}`);
  return row;
}

/** Remembers the "מפענח…" message so the summary can replace it later. */
export async function setDraftReply(id: string, replyMessageId: number): Promise<void> {
  await db.update(orderDrafts).set({ replyMessageId }).where(eq(orderDrafts.id, id));
}

/**
 * Files what was read. Never over a draft an order was already saved from: a
 * customer's message can be opened twice, and a slow second reading would
 * otherwise open it for a second order. False when that happened.
 */
export async function finishDraft(
  id: string,
  r: {
    status: 'ready' | 'empty' | 'failed';
    transcript?: string | null;
    draft?: unknown;
    error?: string | null;
  }
): Promise<boolean> {
  const rows = await db
    .update(orderDrafts)
    .set({
      status: r.status,
      transcript: r.transcript ?? null,
      draft: r.draft ?? null,
      error: r.error ?? null,
    })
    .where(and(eq(orderDrafts.id, id), ne(orderDrafts.status, 'used')))
    .returning({ id: orderDrafts.id });
  return rows.length > 0;
}

export async function getDraft(id: string): Promise<DraftRow | null> {
  const [row] = await db.select().from(orderDrafts).where(eq(orderDrafts.id, id)).limit(1);
  return row ?? null;
}

/** A draft's link stops working after DRAFT_TTL_DAYS, even before the prune removes the row. */
export function isDraftFresh(row: { createdAt: Date }, now: Date = new Date()): boolean {
  return row.createdAt.getTime() >= now.getTime() - DRAFT_TTL_DAYS * 24 * 60 * 60 * 1000;
}

/**
 * Takes the draft for one save; null when it can't be. Answers with the customer's
 * message it was read from, when it was one. A single UPDATE that only matches a `ready`
 * draft of this bakery, so two saves racing each other can't both win and make
 * two orders (neon-http has no transactions to lean on).
 */
export async function claimDraft(id: string, groupId: number): Promise<{ chatMessageId: number | null } | null> {
  const rows = await db
    .update(orderDrafts)
    .set({ status: 'used' })
    .where(and(eq(orderDrafts.id, id), eq(orderDrafts.groupId, groupId), eq(orderDrafts.status, 'ready')))
    .returning({ chatMessageId: orderDrafts.chatMessageId });
  return rows[0] ?? null;
}

/**
 * Puts a claimed draft back after a failed save. Only while no order is
 * attached: once an order exists the draft stays used.
 */
export async function releaseDraft(id: string): Promise<void> {
  await db
    .update(orderDrafts)
    .set({ status: 'ready' })
    .where(and(eq(orderDrafts.id, id), eq(orderDrafts.status, 'used'), isNull(orderDrafts.orderId)));
}

/**
 * Drafts of this chat still `pending` well past the bot route's 300 s ceiling:
 * the platform ended that run before it could say anything, so they are marked
 * failed for the sender to be told. Returns their "מפענח…" messages.
 */
export async function failStaleDrafts(tgChatId: number): Promise<{ id: string; replyMessageId: number | null }[]> {
  return db
    .update(orderDrafts)
    .set({ status: 'failed', error: 'timed_out' })
    .where(
      and(
        eq(orderDrafts.tgChatId, tgChatId),
        eq(orderDrafts.status, 'pending'),
        lt(orderDrafts.createdAt, sql`now() - interval '6 minutes'`)
      )
    )
    .returning({ id: orderDrafts.id, replyMessageId: orderDrafts.replyMessageId });
}

export async function attachDraftOrder(id: string, orderId: number): Promise<void> {
  await db.update(orderDrafts).set({ orderId }).where(eq(orderDrafts.id, id));
}
