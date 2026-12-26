import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { users, waChats } from '@/db/schema';
import { notifyWhatsAppAnswerFailed } from './notifications';
import { customerOfChat, forwardCopyRows, latestCustomerWamid } from './wa-chat-send';
import type { FailedNow } from './wa-chat-store';
import { failureHead, failureKind, failureReason } from './wa-chat-types';
import { recordForwardCopies } from './wa-forward-copies';

/**
 * A text written in the app that WhatsApp accepted and then could not deliver
 * (the failed status comes later, by webhook): the person who wrote it is told
 * on Telegram, once, because `failed` is the row's own compare-and-set in
 * applyStatus. Not for invitations (their limit failures are common and show in
 * the chat), automatic messages, or Telegram replies (handleReplyStatus tells
 * those writers under their own message). Nobody else is told: the others see
 * the mark in the chat. The notice is recorded as a forward copy, so replying
 * to it continues the chat. Never throws, so the webhook still answers as before.
 */
export async function tellWriterAnswerFailed(failed: FailedNow | null, wamid: string): Promise<void> {
  if (!failed) return;
  try {
    if (failed.source !== 'app' || failed.content.kind !== 'text') return;
    if (failed.sentBy === null) {
      console.warn('[wa-failures] app answer failed but its writer is no longer on record, nobody told', { wamid, chatId: failed.chatId });
      return;
    }
    const [chat] = await db
      .select({ id: waChats.id, groupId: waChats.groupId, phone: waChats.phone, bsuid: waChats.bsuid, profileName: waChats.profileName })
      .from(waChats)
      .where(eq(waChats.id, failed.chatId));
    const [writer] = await db.select({ telegramId: users.telegramId }).from(users).where(eq(users.id, failed.sentBy));
    if (!chat?.phone || !writer) {
      console.warn('[wa-failures] app answer failed but its chat or writer is gone, nobody told', { wamid, chatId: failed.chatId });
      return;
    }
    const kind = failureKind('failed', failed.errorCode);
    if (!kind) return;
    const { senderLine, customerId } = await customerOfChat(chat, chat.phone, chat.groupId);
    const delivered = await notifyWhatsAppAnswerFailed(chat.groupId, writer.telegramId, {
      chatId: chat.id,
      senderLine,
      text: failed.content.text,
      what: failureHead(kind),
      reason: failureReason(failed.errorCode),
    });
    if (delivered.length === 0) {
      console.info('[wa-failures] writer of a failed app answer not told (no longer an owner or manager, or Telegram refused)', { wamid, chatId: chat.id, userId: failed.sentBy });
      return;
    }
    const inboundMessageId = await latestCustomerWamid(chat.id);
    if (!inboundMessageId) {
      // No customer message in the history (a chat from before chats shipped): a reply to the notice can't find its customer.
      console.warn('[wa-failures] failed-answer notice sent but not recorded: the chat has no customer message to hang it on', { wamid, chatId: chat.id });
      return;
    }
    await recordForwardCopies(forwardCopyRows(delivered, { groupId: chat.groupId, inboundMessageId, waPhone: chat.phone, customerId, senderLine }));
  } catch (err) {
    console.error('[wa-failures] telling the writer of a failed app answer failed', wamid, err);
  }
}
