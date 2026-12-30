import { and, asc, eq, lt, sql } from 'drizzle-orm';
import { db } from '@/db';
import { waForwardCopies } from '@/db/schema';

/**
 * One Telegram message a forwarded WhatsApp message became (or a copy of a
 * staff answer to it). A staff reply to it goes back to the customer through
 * src/lib/wa-replies.ts. waPhone is the number exactly as Meta gave it, null
 * when Meta hid it; customerId only when exactly one customer matched.
 */
export type ForwardCopy = {
  chatId: string;
  messageId: number;
  groupId: number;
  inboundMessageId: string;
  waPhone: string | null;
  customerId: number | null;
  senderLine: string;
  /** This copy carries the create-order button (src/lib/wa-order-button.ts). */
  orderButton?: boolean;
};

/** How long a forwarded message can still be answered from Telegram. */
const KEEP_DAYS = 30;

/**
 * Remember these copies, then drop the ones past their 30 days. The messages
 * already reached staff, so a failure here is logged and swallowed: it costs
 * only the reply from Telegram, never the forward.
 */
export async function recordForwardCopies(rows: ForwardCopy[]): Promise<void> {
  if (rows.length === 0) return;
  try {
    await db.insert(waForwardCopies).values(rows).onConflictDoNothing();
  } catch (err) {
    console.error(`[wa-forward-copies] could not record ${rows.length} copy(ies) of ${rows[0].inboundMessageId}, replies to them won't reach the customer:`, err);
    return;
  }
  try {
    await db.delete(waForwardCopies).where(lt(waForwardCopies.createdAt, sql`now() - make_interval(days => ${KEEP_DAYS})`));
  } catch (err) {
    console.error('[wa-forward-copies] pruning old copies failed:', err);
  }
}

/** The copy a Telegram message is, or null when it isn't one (or is past 30 days). */
export async function findForwardCopy(chatId: string, messageId: number): Promise<(ForwardCopy & { id: number }) | null> {
  const [row] = await db
    .select({
      id: waForwardCopies.id,
      chatId: waForwardCopies.chatId,
      messageId: waForwardCopies.messageId,
      groupId: waForwardCopies.groupId,
      inboundMessageId: waForwardCopies.inboundMessageId,
      waPhone: waForwardCopies.waPhone,
      customerId: waForwardCopies.customerId,
      senderLine: waForwardCopies.senderLine,
    })
    .from(waForwardCopies)
    .where(and(eq(waForwardCopies.chatId, chatId), eq(waForwardCopies.messageId, messageId)))
    .limit(1);
  return row ?? null;
}

/** Every chat that holds a copy of this forwarded message in this group. */
export async function forwardCopyChats(inboundMessageId: string, groupId: number): Promise<string[]> {
  const rows = await db
    .selectDistinct({ chatId: waForwardCopies.chatId })
    .from(waForwardCopies)
    .where(and(eq(waForwardCopies.inboundMessageId, inboundMessageId), eq(waForwardCopies.groupId, groupId)))
    .orderBy(asc(waForwardCopies.chatId));
  return rows.map((r) => r.chatId);
}
