import { and, eq } from 'drizzle-orm';
import type { Api } from 'grammy';
import { db } from '@/db';
import { waChatMessages, waChats } from '@/db/schema';
import { getBot } from './bot';
import { findCustomersByPhone } from './customer-phones';
import { comingFriday, israelDateStr } from './date-utils';
import { describeGeminiError } from './gemini';
import { audioMimeType, fetchTelegramAudio } from './order-draft-process';
import { blankDraft, type OrderDraft } from './order-draft-types';
import { chatMessageDraft, finishDraft, getDraft } from './order-drafts';
import { loadDraftContext, parseOrderMessage, type MessageInput } from './order-from-message';
import { displayNumber, type ChatContent } from './wa-chat-types';

/**
 * "צור הזמנה" under a customer's WhatsApp message on Telegram: that one message
 * read into a draft for the new-order form, with its sender as the customer.
 * The draft belongs to the message, not to who tapped: the reading is kept, and
 * one order can be saved from it (claimDraft in ./order-drafts). Whatever goes
 * wrong with the reading, the form still opens for that customer.
 */

export type ChatOrderDraft =
  | {
      status: 'ready';
      groupId: number;
      code: string;
      transcript: string;
      draft: OrderDraft;
      /** The sender's number as staff read it, when no customer has it yet: saved with the new customer. */
      senderPhone: string | null;
    }
  | { status: 'used'; groupId: number; orderId: number | null };

/** Null when this bakery has no such customer message. */
export async function draftFromChatMessage(messageId: number, groupId: number, userId: number): Promise<ChatOrderDraft | null> {
  const [msg] = await db
    .select({
      content: waChatMessages.content,
      tgFileId: waChatMessages.tgFileId,
      createdAt: waChatMessages.createdAt,
      phone: waChats.phone,
      profileName: waChats.profileName,
    })
    .from(waChatMessages)
    .innerJoin(waChats, eq(waChats.id, waChatMessages.chatId))
    .where(and(eq(waChatMessages.id, messageId), eq(waChatMessages.direction, 'in'), eq(waChats.groupId, groupId)));
  if (!msg) return null;

  let row = await chatMessageDraft({ groupId, createdBy: userId, chatMessageId: messageId });
  // Read once; a reading that failed keeps its error and is tried again.
  if (row.status !== 'used' && (row.status !== 'ready' || row.error !== null)) {
    const read = await readMessage(msg, { groupId, draftId: row.id });
    await finishDraft(row.id, { status: 'ready', ...read });
    // Read back, not assumed: someone may have saved the order meanwhile.
    row = (await getDraft(row.id)) ?? row;
  }
  if (row.status === 'used') return { status: 'used', groupId, orderId: row.orderId };

  // The sender now, not when the message was read: they may have been saved since.
  const matches = msg.phone ? (await findCustomersByPhone(msg.phone)).filter((c) => c.groupId === groupId) : [];
  const draft = row.draft as OrderDraft;
  return {
    status: 'ready',
    groupId,
    code: row.id,
    transcript: row.transcript ?? '',
    draft: {
      ...draft,
      customer: { spokenName: matches.length ? null : msg.profileName?.trim() || null, candidateIds: matches.map((c) => c.id) },
    },
    senderPhone: matches.length === 0 && msg.phone ? displayNumber(msg.phone) : null,
  };
}

interface Reading {
  transcript: string;
  draft: OrderDraft;
  error: string | null;
}

/** The message read into a draft. Never throws: a failure is a blank draft that says so, with its error. */
async function readMessage(
  msg: { content: ChatContent; tgFileId: string | null; createdAt: Date },
  ids: { groupId: number; draftId: string }
): Promise<Reading> {
  const log = { draftId: ids.draftId, source: 'whatsapp' };
  const started = Date.now();
  const written = writtenText(msg.content);
  const notRead = (error: string): Reading => ({ transcript: written, draft: blankDraft('not_read'), error });
  try {
    const input = await messageInput(msg.content, written, msg.tgFileId, getBot().api);
    if (input === 'no_file' || input === 'too_big') {
      console.warn('[order-draft] recording cannot be read', { ...log, reason: input });
      return notRead(input);
    }
    if (!input) {
      console.info('[order-draft] nothing to read', { ...log, kind: msg.content.kind });
      return { transcript: '', draft: blankDraft('no_order'), error: null };
    }
    const writtenOn = israelDateStr(msg.createdAt);
    const ctx = await loadDraftContext(ids.groupId, { writtenOn });
    const result = await parseOrderMessage(input, ctx, { logContext: log, fromCustomer: true });
    console.info('[order-draft] done', { ...log, hasOrder: result.hasOrder, lines: result.draft.lines.length, ms: Date.now() - started });
    return {
      // What the customer wrote, as they wrote it; only a recording is shown as it was heard.
      transcript: written || result.transcript,
      draft: result.hasOrder ? onItsWeek(result.draft, writtenOn) : blankDraft('no_order'),
      error: null,
    };
  } catch (e) {
    console.error('[order-draft] failed', { ...log, ms: Date.now() - started, ...describeGeminiError(e) });
    return notRead((e instanceof Error ? e.message : String(e)).slice(0, 1000));
  }
}

/** "לשבת" is the Friday of the week it was written in, whenever the form is opened. */
function onItsWeek(draft: OrderDraft, writtenOn: string): OrderDraft {
  if (draft.timing.kind !== 'shabbat') return draft;
  return { ...draft, timing: { ...draft.timing, kind: 'date', date: comingFriday(writtenOn) } };
}

/** The words the customer typed: a text, or what they wrote under a photo, video or file. */
function writtenText(content: ChatContent): string {
  if (content.kind === 'text') return content.text.trim();
  return content.kind === 'media' ? (content.caption?.trim() ?? '') : '';
}

/** What there is to read, null when nothing is (a photo with no caption). */
async function messageInput(
  content: ChatContent,
  written: string,
  tgFileId: string | null,
  api: Api
): Promise<MessageInput | 'no_file' | 'too_big' | null> {
  if (content.kind === 'media' && (content.media === 'voice' || content.media === 'audio')) {
    // Kept at Telegram by the forward; missing when it was too big or could not be fetched.
    if (!tgFileId) return 'no_file';
    const audio = await fetchTelegramAudio(api, tgFileId);
    if (audio === 'too_big') return 'too_big';
    return { kind: 'voice', audioBase64: audio, mimeType: audioMimeType(content.mimeType), caption: written || null };
  }
  return written ? { kind: 'text', text: written } : null;
}
