import { and, eq, inArray } from 'drizzle-orm';
import { GrammyError } from 'grammy';
import { db } from '@/db';
import { groupMembers, users, waChatMessages, waReplies } from '@/db/schema';
import { getBot } from './bot';
import { t } from './i18n';
import { notifyWhatsAppReplied } from './notifications';
import { sendWhatsAppText } from './whatsapp';
import { findForwardCopy, forwardCopyChats, recordForwardCopies, type ForwardCopy } from './wa-forward-copies';
import { failureKind, failureLine, failureReason, WINDOW_CLOSED_CODE } from './wa-chat-types';
import { last4, type InboundStatus } from './whatsapp-inbound';

/** Why a reply was refused, as the replier is told: Meta's reason, and past the 24 hours what can be sent instead. */
function refusalText(code: number | null): string {
  const reason = failureReason(code);
  return reason === null ? t('wa.reply_not_sent') : withInviteHint(code, t('wa.reply_not_sent_why').replace('{reason}', reason));
}

/** Past the 24 hours only a ready-made message can go out: the replier is told what to do now. */
function withInviteHint(code: number | null, text: string): string {
  return code === WINDOW_CLOSED_CODE ? `${text}. ${t('wa.reply_hint_invite')}` : text;
}

/** A short answer to staff, under the message it is about; its id, or null when it failed (logged). */
async function notice(chatId: string, replyTo: number, text: string): Promise<number | null> {
  try {
    const sent = await getBot().api.sendMessage(chatId, text, {
      reply_parameters: { message_id: replyTo, allow_sending_without_reply: true },
    });
    return sent.message_id;
  } catch (err) {
    const why = err instanceof GrammyError ? { code: err.error_code, description: err.description } : err;
    console.error(`[wa-replies] notice to chatId ${chatId} failed:`, why);
    return null;
  }
}

/**
 * The replier's own message and the bot's answer under it become copies of the
 * same forward, so replying to either (the natural next step in the thread)
 * still goes to the customer instead of becoming an order draft.
 */
async function keepThread(copy: ForwardCopy, chatId: string, ids: (number | null)[]): Promise<void> {
  await recordForwardCopies(
    ids
      .filter((id): id is number => id !== null)
      .map((messageId) => ({
        chatId,
        messageId,
        groupId: copy.groupId,
        inboundMessageId: copy.inboundMessageId,
        waPhone: copy.waPhone,
        customerId: copy.customerId,
        senderLine: copy.senderLine,
      }))
  );
}

/** The replier, when they are an owner or a manager of the group the forward came to. */
async function replierIn(telegramId: string, groupId: number): Promise<{ id: number; name: string } | null> {
  const [row] = await db
    .select({ id: users.id, name: users.name })
    .from(groupMembers)
    .innerJoin(users, eq(groupMembers.userId, users.id))
    .where(and(eq(users.telegramId, telegramId), eq(groupMembers.groupId, groupId), inArray(groupMembers.role, ['owner', 'manager'])))
    .limit(1);
  return row ?? null;
}

/**
 * A private Telegram message from staff that replies to a forwarded WhatsApp
 * message (or to a copy of an earlier answer) goes to the customer, from the
 * bakery's number, as written. 'pass' when it isn't such a reply, so the bot
 * treats it as before (an order message). Whether WhatsApp still takes free
 * text (24 hours since the customer last wrote) is Meta's call: a refusal is
 * reported to the replier. Every attempt is stored in wa_replies, which is
 * claimed first, so an update Telegram delivers twice is sent once.
 */
export async function handleStaffReply(input: {
  chatId: string;
  fromTelegramId: string;
  messageId: number;
  replyToMessageId: number;
  text: string | null;
}): Promise<'handled' | 'pass'> {
  const { chatId, messageId } = input;
  if (input.fromTelegramId !== chatId) return 'pass';
  const copy = await findForwardCopy(chatId, input.replyToMessageId);
  if (!copy) return 'pass';
  const log = { chatId, messageId, inbound: copy.inboundMessageId, group: copy.groupId };

  const replier = await replierIn(input.fromTelegramId, copy.groupId);
  if (!replier) {
    console.warn('[wa-replies] reply from someone who is not an owner or manager of the group, treated as a message', log);
    return 'pass';
  }
  if (input.text === null) {
    console.info('[wa-replies] non-text reply, not sent', log);
    await keepThread(copy, chatId, [messageId, await notice(chatId, messageId, t('wa.reply_text_only'))]);
    return 'handled';
  }
  if (!copy.waPhone) {
    console.info('[wa-replies] Meta hid the customer number, reply not sent', log);
    await keepThread(copy, chatId, [messageId, await notice(chatId, messageId, t('wa.reply_no_number'))]);
    return 'handled';
  }

  const [claim] = await db
    .insert(waReplies)
    .values({
      groupId: copy.groupId,
      inboundMessageId: copy.inboundMessageId,
      userId: replier.id,
      chatId,
      tgMessageId: messageId,
      toPhone: copy.waPhone,
      text: input.text,
      status: 'sending',
    })
    .onConflictDoNothing()
    .returning({ id: waReplies.id });
  if (!claim) {
    console.info('[wa-replies] update delivered again, already sent once', log);
    return 'handled';
  }

  const res = await sendWhatsAppText(copy.waPhone, input.text, { groupId: copy.groupId, source: 'telegram', sentBy: replier.id, answers: true });
  if (!res.ok) {
    console.warn('[wa-replies] reply refused', { ...log, to: last4(copy.waPhone), code: res.code });
    try {
      await db.update(waReplies).set({ status: 'refused', errorCode: res.code }).where(eq(waReplies.id, claim.id));
    } catch (err) {
      console.error('[wa-replies] could not store the refusal', log, err);
    }
    await keepThread(copy, chatId, [messageId, await notice(chatId, messageId, refusalText(res.code))]);
    return 'handled';
  }

  console.info('[wa-replies] reply sent', { ...log, to: last4(copy.waPhone), wamid: res.messageId });
  try {
    await db.update(waReplies).set({ status: 'sent', waMessageId: res.messageId }).where(eq(waReplies.id, claim.id));
  } catch (err) {
    // The text went out; only a later delivery failure from Meta can't be matched to it.
    console.error('[wa-replies] could not store the sent reply', log, err);
  }
  await keepThread(copy, chatId, [messageId, await notice(chatId, messageId, t('wa.reply_sent'))]);

  try {
    const others = (await forwardCopyChats(copy.inboundMessageId, copy.groupId)).filter((c) => c !== chatId);
    if (others.length === 0) return 'handled';
    const delivered = await notifyWhatsAppReplied(copy.groupId, others, {
      replierName: replier.name,
      senderLine: copy.senderLine,
      text: input.text,
    });
    await recordForwardCopies(
      delivered.map((d) => ({
        chatId: d.chatId,
        messageId: d.messageId,
        groupId: copy.groupId,
        inboundMessageId: copy.inboundMessageId,
        waPhone: copy.waPhone,
        customerId: copy.customerId,
        senderLine: copy.senderLine,
      }))
    );
  } catch (err) {
    console.error('[wa-replies] copying the answer to the other staff failed', log, err);
  }
  return 'handled';
}

/**
 * Meta accepted a reply but could not deliver it (the failed status comes
 * later, by webhook): the replier is told once, under their message, unless the
 * chat's history already has the message as delivered or read (WhatsApp may
 * report both for one message, and delivered wins). A message the history has
 * no row for (a failed record, or a status that came before it) is told as
 * ever. Statuses of other sends match no row. Never throws, so the webhook
 * answers as before.
 */
export async function handleReplyStatus(status: InboundStatus): Promise<void> {
  if (status.status !== 'failed' || !status.messageId) return;
  try {
    const [stored] = await db
      .select({ status: waChatMessages.status })
      .from(waChatMessages)
      .where(and(eq(waChatMessages.waMessageId, status.messageId), eq(waChatMessages.direction, 'out')))
      .limit(1);
    if (stored?.status === 'delivered' || stored?.status === 'read') {
      console.info('[wa-replies] failed status after the message was delivered, replier not told', status.messageId, stored.status);
      return;
    }
    const raw = status.error?.code;
    const parsed = raw === null || raw === undefined ? NaN : Number(raw);
    const code = Number.isFinite(parsed) ? parsed : null;
    const [row] = await db
      .update(waReplies)
      .set({ status: 'failed', errorCode: code })
      .where(and(eq(waReplies.waMessageId, status.messageId), eq(waReplies.status, 'sent')))
      .returning({ chatId: waReplies.chatId, tgMessageId: waReplies.tgMessageId });
    if (!row) return;
    console.warn('[wa-replies] Meta could not deliver a reply', { wamid: status.messageId, chatId: row.chatId, code });
    await notice(row.chatId, row.tgMessageId, withInviteHint(code, failureLine(failureKind('failed', code) ?? 'not_sent', code)));
  } catch (err) {
    console.error('[wa-replies] handling a failed status failed', status.messageId, err);
  }
}
