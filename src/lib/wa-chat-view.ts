import { addDaysStr, israelDateStr } from './date-utils';
import { t } from './i18n';
import type { ChatHeader, ChatMessageView, MediaKind } from './wa-chat-types';

// Client-safe decisions of the chat screen, kept out of the components so they
// are tested on their own (Hebrew wording, Israel time, what to show when).

/** How many messages a poll or an "earlier" page returns at most (the server's page size). */
export const CHAT_PAGE = 100;

const clock = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Jerusalem' });
const dayPart = new Intl.DateTimeFormat('he-IL', { weekday: 'short', day: 'numeric', month: 'numeric', timeZone: 'Asia/Jerusalem' });

/** HH:mm on the bakery's clock. */
export function clockTime(iso: string): string {
  return clock.format(new Date(iso));
}

/** Messages by id: a message that arrives again replaces the one held (a tick moved), the result is in id order. */
export function mergeMessages(current: ChatMessageView[], incoming: ChatMessageView[]): ChatMessageView[] {
  const byId = new Map<number, ChatMessageView>();
  for (const m of current) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/** The highest message id held, which the next poll asks "after"; null while there are none. */
export function highestId(messages: ChatMessageView[]): number | null {
  return messages.reduce<number | null>((max, m) => (max === null || m.id > max ? m.id : max), null);
}

/** Who sent a bakery message, and from where. Nothing for the customer. */
export function signature(m: ChatMessageView): string {
  if (m.direction === 'in' || m.source === 'customer') return '';
  if (m.source === 'auto') return t('chats.auto');
  const via = t(m.source === 'telegram' ? 'chats.via_telegram' : 'chats.via_app');
  return m.sentByName ? `${m.sentByName} · ${via}` : via;
}

/** Who else has the chat open: someone writing first, else the names. Null when nobody. */
export function presenceLine(others: { name: string; typing: boolean }[]): string | null {
  if (others.length === 0) return null;
  const typing = others.find((o) => o.typing);
  if (typing) return t('chats.presence_typing').replace('{name}', typing.name);
  const names = others.map((o) => o.name);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} ו${names[names.length - 1]}`;
  return t('chats.presence_here').replace('{names}', list);
}

/** Which staff opened the chat since the customer's last message, and when (Israel time). */
export function seenLine(seenBy: { name: string; at: string }[]): string | null {
  if (seenBy.length === 0) return null;
  const list = seenBy.map((s) => `${s.name} ${clockTime(s.at)}`).join(', ');
  return t('chats.seen_by').replace('{list}', list);
}

export type ComposerMode = 'text' | 'invite' | 'invite_opted_out' | 'hidden';

/** The bottom of the screen: a text box while WhatsApp's 24-hour window is open, else the invitations (or why not). */
export function composerMode(chat: ChatHeader, now: Date): ComposerMode {
  if (chat.phone === null) return 'hidden';
  if (chat.windowClosesAt !== null && new Date(chat.windowClosesAt).getTime() > now.getTime()) return 'text';
  return chat.customers.some((c) => c.optOut) ? 'invite_opted_out' : 'invite';
}

/** What an automatic message was, in words; a template this screen doesn't know reads as a generic automatic message. */
export function templateLabel(template: string): string {
  const key = `chats.tpl.${template}`;
  const label = t(key);
  return label === key ? t('chats.tpl.other') : label;
}

/**
 * An optimistic bubble stands in for a send until the history shows it. Only a
 * poll that started AFTER the send's answer came back can have read the new
 * row; one already in flight at that moment may not have. Both numbers come
 * from one counter that ticks at each event.
 */
export function optimisticDroppable(answeredSeq: number | null, pollStartedSeq: number): boolean {
  return answeredSeq !== null && pollStartedSeq > answeredSeq;
}

/** A day's header: היום, אתמול, else the short weekday and d/M, by the Israel calendar day. */
export function dayLabel(iso: string, now: Date): string {
  const at = new Date(iso);
  const day = israelDateStr(at);
  const today = israelDateStr(now);
  if (day === today) return t('chats.today');
  if (day === addDaysStr(today, -1)) return t('chats.yesterday');
  const parts = dayPart.formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')}/${part('month')}`;
}

export type ThreadItem = { type: 'day'; key: string; label: string } | { type: 'message'; message: ChatMessageView };

/** The messages with a header before the first of each Israel day. */
export function withDayHeaders(messages: ChatMessageView[], now: Date): ThreadItem[] {
  const items: ThreadItem[] = [];
  let last = '';
  for (const message of messages) {
    const day = israelDateStr(new Date(message.createdAt));
    if (day !== last) {
      items.push({ type: 'day', key: day, label: dayLabel(message.createdAt, now) });
      last = day;
    }
    items.push({ type: 'message', message });
  }
  return items;
}

/** Until when free text is possible, or null when the window is closed. */
export function windowLine(closesAt: string | null, now: Date): string | null {
  if (closesAt === null || new Date(closesAt).getTime() <= now.getTime()) return null;
  const day = israelDateStr(new Date(closesAt));
  const today = israelDateStr(now);
  const dayText =
    day === today ? t('chats.today') : day === addDaysStr(today, 1) ? t('chats.tomorrow') : dayLabel(closesAt, now);
  return t('chats.window_until').replace('{time}', clockTime(closesAt)).replace('{day}', dayText);
}

/** A message younger than this may still be waiting for its file reference (it is saved a moment after the message). */
const FILE_GRACE_MS = 60_000;

export type MediaFetch = { state: 'idle' | 'loading' | 'ready' } | { state: 'error'; status?: number };
export type MediaViewState =
  | 'too_big'
  | 'unavailable'
  | 'waiting'
  | 'download_only'
  | 'idle'
  | 'loading'
  | 'ready'
  | 'retry';

/** Which state a media bubble is in. A missing file beats everything; a type the browser can't play, or a document, is only offered as a download. */
export function mediaView(i: {
  media: MediaKind;
  file: 'ready' | 'too_big' | 'unavailable';
  hasFile: boolean;
  ageMs: number;
  canPlay: boolean;
  fetch: MediaFetch;
}): MediaViewState {
  if (i.file === 'too_big') return 'too_big';
  if (i.file === 'unavailable') return 'unavailable';
  if (!i.hasFile) return i.ageMs < FILE_GRACE_MS ? 'waiting' : 'unavailable';
  if (i.media === 'document') return 'download_only';
  if ((i.media === 'voice' || i.media === 'audio' || i.media === 'video') && !i.canPlay) return 'download_only';
  if (i.fetch.state === 'error') {
    if (i.fetch.status === 413) return 'too_big';
    if (i.fetch.status === 404) return 'unavailable';
    return 'retry';
  }
  return i.fetch.state;
}

/** Why a bakery message did not go out, in B's wording; null for a message that did. */
export function failureText(m: ChatMessageView): string | null {
  if (m.status !== 'failed' && m.status !== 'refused') return null;
  if (m.errorCode === 131047) return t('wa.reply_window_closed');
  if (m.errorCode !== null) return t('wa.reply_failed').replace('{code}', String(m.errorCode));
  return t('wa.reply_not_sent');
}

/** What an invitation did, from the send route's answer for one number. */
export function inviteResultText(r: { sent: number; failed: number; skippedOptOut: number; skippedNoPhone?: number }): string {
  if (r.sent > 0) return t('chats.invite_sent');
  if (r.skippedOptOut > 0) return t('chats.invite_skipped_opt_out');
  if ((r.skippedNoPhone ?? 0) > 0) return t('chats.invite_skipped_no_phone');
  return t('chats.invite_failed');
}

/** A value made only of digits and the signs around them (a price, a number): the one kind of text that is set left to right inside Hebrew. */
export function isNumericParam(s: string): boolean {
  return /^[\d\s₪+\-.,:/()]+$/.test(s) && /\d/.test(s);
}

/** Whether the reader is close enough to the end that new messages should keep it there. */
export function nearBottom(el: { scrollHeight: number; scrollTop: number; clientHeight: number }, slackPx = 150): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= slackPx;
}

/** A full page means there may be more before it. */
export function hasMoreOlder(returned: number): boolean {
  return returned >= CHAT_PAGE;
}

/** A map link for a shared location. */
export function locationUrl(latitude: number, longitude: number): string {
  return `https://www.google.com/maps?q=${latitude},${longitude}`;
}

export type SendAnswer = { ok: true } | { ok: false; reason: string; code?: number | null };

/** What to tell staff when a send was refused, under the box. */
export function sendFailureText(a: Extract<SendAnswer, { ok: false }>): string {
  switch (a.reason) {
    case 'not_found':
      return t('chats.chat_not_found');
    case 'hidden_number':
      return t('chats.err_hidden_number');
    case 'empty':
      return t('chats.err_empty');
    case 'too_long':
      return t('chats.err_too_long');
    case 'refused':
      return a.code === 131047 ? t('chats.err_window_closed') : a.code != null ? t('chats.err_refused').replace('{code}', String(a.code)) : t('chats.err_not_sent');
    default:
      return t('chats.err_not_sent');
  }
}
