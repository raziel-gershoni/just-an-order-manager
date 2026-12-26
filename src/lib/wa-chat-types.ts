import { t } from './i18n';
import { localPhoneDisplay, normalizePhoneNumber } from './phone-links';

// Types of the WhatsApp conversations feature. Client-safe: no server imports,
// because the chat screens import these too.

// Same values as MediaKind in src/lib/whatsapp-inbound.ts (declared again so
// this file never pulls the server module into the browser).
export type MediaKind = 'image' | 'video' | 'document' | 'voice' | 'audio' | 'sticker';

/** Meta's limit for one text message; the chat screen and the send route share it. */
export const CHAT_TEXT_MAX = 4096;

export type ChatStatus = 'sending' | 'sent' | 'delivered' | 'read' | 'failed' | 'refused';

export type ChatContent =
  | { kind: 'text'; text: string }
  | {
      kind: 'media';
      media: MediaKind;
      mimeType: string | null;
      caption: string | null;
      filename: string | null;
      file: 'ready' | 'too_big' | 'unavailable';
    }
  | { kind: 'location'; latitude: number; longitude: number; name: string | null; address: string | null }
  | { kind: 'contacts'; lines: { name: string; phones: string[] }[] }
  | { kind: 'reaction'; emoji: string }
  | { kind: 'other'; type: string }
  | { kind: 'template'; template: string; params: string[] }
  | { kind: 'no_answer_needed' };

/** Where an outgoing message came from: the app sends it automatically, or staff write it in the app or in Telegram. */
export type ChatSource = 'auto' | 'app' | 'telegram';

/** Who an outgoing message belongs to, for the chat history. */
export interface ChatContext {
  groupId: number;
  source: ChatSource;
  sentBy: number | null;
  /**
   * Whether this send answers the customer's waiting message(s): a staff answer
   * or a single invitation does, an automatic message or a bulk invitation
   * (which reaches many customers who were not asked anything) does not.
   */
  answers: boolean;
}

/** One customer record the chat's number belongs to. */
export interface ChatCustomer {
  id: number;
  name: string;
  optOut: boolean;
}

/** One row of the chat list. */
export interface ChatListItem {
  id: number;
  display: string;
  /** The name comes from a customer record. */
  saved: boolean;
  /** Meta hides this customer's number (the chat is known only by an id). */
  hidden: boolean;
  /** The number as bare digits (972…), for the list's search by digits; null when Meta hides it. */
  phone: string | null;
  preview: string;
  lastMessageAt: string | null;
  waiting: boolean;
}

/** One message as the chat screen gets it. The Telegram file id never leaves the server. */
export interface ChatMessageView {
  id: number;
  direction: 'in' | 'out' | 'note';
  source: 'customer' | 'auto' | 'app' | 'telegram';
  sentByName: string | null;
  content: ChatContent;
  hasFile: boolean;
  status: ChatStatus | null;
  errorCode: number | null;
  createdAt: string;
}

export interface ChatHeader {
  id: number;
  phone: string | null;
  display: string;
  profileName: string | null;
  customers: ChatCustomer[];
  /** When free text stops being allowed (24 hours after the customer's last message); null before they ever wrote. */
  windowClosesAt: string | null;
  waiting: boolean;
}

export interface ChatPoll {
  /** The database clock when the answer was read; the next poll sends it back as `since`. */
  serverTime: string;
  chat: ChatHeader;
  messages: ChatMessageView[];
  others: { name: string; typing: boolean }[];
  seenBy: { name: string; at: string }[];
}

const MEDIA_KEYS: Record<MediaKind, string> = {
  image: 'chats.media_image',
  video: 'chats.media_video',
  document: 'chats.media_document',
  voice: 'chats.media_voice',
  audio: 'chats.media_audio',
  sticker: 'chats.media_sticker',
};

/** What an automatic message was, in words; a template this screen doesn't know reads as a generic automatic message. */
export function templateLabel(template: string): string {
  const key = `chats.tpl.${template}`;
  const label = t(key);
  return label === key ? t('chats.tpl.other') : label;
}

/** A chat's number as staff read it: 050-1234567 for an Israeli one, +digits for any other. */
export function displayNumber(phone: string): string {
  return localPhoneDisplay(phone) ?? `+${phone.replace(/\D/g, '')}`;
}

/** One short line for the chat list: what the last message was. */
export function previewText(content: ChatContent): string {
  switch (content.kind) {
    case 'text':
      return content.text.split('\n').map((l) => l.trim()).find((l) => l !== '') ?? '';
    case 'media': {
      const caption = content.caption?.split('\n').map((l) => l.trim()).find((l) => l !== '');
      return caption || t(MEDIA_KEYS[content.media]);
    }
    case 'template': {
      // An invitation is something staff sent by hand: it reads as itself. Anything
      // else is automatic, and says which message it was when it is known.
      const label = templateLabel(content.template);
      if (content.template.startsWith('order_invite_')) return label;
      return label === t('chats.tpl.other') ? t('chats.preview_template') : `${t('chats.preview_template')}: ${label}`;
    }
    case 'location':
      return t('chats.preview_location');
    case 'contacts':
      return t('chats.preview_contacts');
    case 'reaction':
      return content.emoji ? `${t('chats.preview_reaction')} ${content.emoji}` : t('chats.preview_reaction');
    case 'no_answer_needed':
      return t('chats.preview_no_answer');
    default:
      return t('chats.preview_other');
  }
}

const STATUS_RANK: Record<ChatStatus, number> = { sending: 0, sent: 1, delivered: 2, read: 3, failed: 4, refused: 5 };

/** How far a message got: a status only ever moves to a higher rank. */
export function statusRank(s: ChatStatus): number {
  return STATUS_RANK[s];
}

/**
 * A number staff typed or pasted, as the digits WhatsApp takes (no +): an
 * Israeli number in any spelling, else an international one that says its
 * country (+ or 00 first, 8 to 15 digits). Bare digits that are not an Israeli
 * number are refused: the country is never guessed. Null when it is neither.
 */
export function parseChatNumber(input: string): string | null {
  const israeli = normalizePhoneNumber(input);
  if (israeli) return israeli;
  const stripped = input.replace(/[\s\-\u200B-\u200F\u2066-\u2069\u202A-\u202E\uFEFF]/g, '');
  const international = stripped.startsWith('00') ? `+${stripped.slice(2)}` : stripped;
  return /^\+[1-9]\d{7,14}$/.test(international) ? international.slice(1) : null;
}

/**
 * The digits to use for a number that may be Meta's own (a wa_id or a chat's
 * phone, any country, no +): taken as it is. Anything else is read as
 * parseChatNumber does. Null when it is neither.
 */
export function waDigits(input: string): string | null {
  return /^[1-9]\d{7,14}$/.test(input) ? input : parseChatNumber(input);
}
