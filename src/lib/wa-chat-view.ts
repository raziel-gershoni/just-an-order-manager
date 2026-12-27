import { addDaysStr, israelDateStr } from './date-utils';
import { t } from './i18n';
import type { GroupRole } from '@/hooks/useGroup';
import {
  CHAT_TEXT_MAX, WINDOW_CLOSED_CODE, displayNumber, failureHead, failureKind, failureLine, failureReason, templateLabel,
  type ChatHeader, type ChatMessageView, type ChatStatus, type MediaKind,
} from './wa-chat-types';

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

export { templateLabel };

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
    case 'refused': {
      const code = a.code ?? null;
      const reason = failureReason(code);
      if (reason === null) return t('chats.err_not_sent');
      const text = t('chats.err_not_sent_why').replace('{reason}', reason);
      // Past the 24 hours only an invitation can go out: say what to do now.
      return code === WINDOW_CLOSED_CODE ? `${text}. ${t('chats.hint_invite_only')}` : text;
    }
    default:
      return t('chats.err_not_sent');
  }
}

/** Why a bakery message did not arrive, in two parts so the screen can set the first words apart; null for a message that did. */
export function failureParts(m: ChatMessageView): { head: string; reason: string | null } | null {
  const kind = failureKind(m.status, m.errorCode);
  return kind ? { head: failureHead(kind), reason: failureReason(m.errorCode) } : null;
}

/** The same, as one line. */
export function failureText(m: ChatMessageView): string | null {
  const kind = failureKind(m.status, m.errorCode);
  return kind ? failureLine(kind, m.errorCode) : null;
}

/** The quiet line under a message that reached the customer but not every device they use; null for any other. */
export function missedDeviceText(m: ChatMessageView): string | null {
  return m.missedDevice && (m.status === 'delivered' || m.status === 'read') ? t('chats.missed_device') : null;
}

/** The label of a message's tick. A failed or refused message has no label: the line under its bubble says it. */
export function tickLabel(status: Exclude<ChatStatus, 'failed' | 'refused'>): string {
  switch (status) {
    case 'sending': return t('chats.status_sending');
    case 'sent': return t('chats.status_sent');
    case 'delivered': return t('chats.status_delivered');
    case 'read': return t('chats.status_read');
  }
}

/**
 * Merges a poll's rows. A poll returns every row changed lately whatever its
 * id, so a late tick on a message older than the oldest one held would land at
 * the top and "earlier messages" would then skip everything between. Such rows
 * are ignored while older pages exist (rows from the older-page route are
 * merged with mergeMessages, never through this).
 */
export function mergePolled(current: ChatMessageView[], incoming: ChatMessageView[], olderExist: boolean): ChatMessageView[] {
  if (current.length === 0 || !olderExist) return mergeMessages(current, incoming);
  const oldest = current[0].id;
  return mergeMessages(current, incoming.filter((m) => m.id >= oldest));
}

/** Whether to tell the others "writing": only while the text box is on screen and has text. */
export function typingNow(mode: ComposerMode, text: string): boolean {
  return mode === 'text' && text.trim() !== '';
}

/** A document's name without its extension (which reads scrambled in right-to-left text), and the type as its own label. */
export function fileLabel(fileName: string | null): { name: string; type: string | null } {
  const fallback = t('chats.media_document');
  const raw = (fileName ?? '').trim();
  const m = /^(.*)\.([A-Za-z0-9]{1,5})$/.exec(raw);
  if (!m) return { name: raw || fallback, type: null };
  return { name: m[1].trim() || fallback, type: m[2].toUpperCase() };
}

/**
 * The history already shows the text being sent when a message newer than the
 * highest id at send time is an app text with the same words: a poll that read
 * the new row before the send's answer came back must not leave two bubbles.
 */
export function pendingEchoed(text: string, highestAtSend: number | null, messages: ChatMessageView[]): boolean {
  return messages.some(
    (m) =>
      (highestAtSend === null || m.id > highestAtSend) &&
      m.direction === 'out' &&
      m.source === 'app' &&
      m.content.kind === 'text' &&
      m.content.text === text
  );
}

/** A failed file fetch is forgotten when the message's file info changed, so the file gets another try. */
export function clearedFetch(f: MediaFetch, fileInfoChanged: boolean): MediaFetch {
  return f.state === 'error' && fileInfoChanged ? { state: 'idle' } : f;
}

/** The chat id from the address, or null when it is not a positive whole number. */
export function validChatId(raw: string | undefined): number | null {
  return raw !== undefined && /^[1-9]\d*$/.test(raw) ? Number(raw) : null;
}

/** What a WhatsApp button does: owners and managers open the bakery's chat, everyone else (and a role still loading) keeps the wa.me link. */
export function chatButtonTarget(role: GroupRole | null): 'chat' | 'wa' {
  return role === 'owner' || role === 'manager' ? 'chat' : 'wa';
}

const bare = (path: string) => path.split(/[?#]/)[0].replace(/\/+$/, '');

/**
 * Where a chat's back arrow goes. The page the app was opened on has nothing behind it
 * (a Telegram button opens a chat as the first page), so there it goes to the chat list;
 * on any other page, or one reached by moving around, it goes back. An unknown entry page is the list.
 */
export function backTarget(entryPath: string | null, currentPath: string): 'list' | 'back' {
  if (entryPath === null) return 'list';
  return bare(entryPath) === bare(currentPath) ? 'list' : 'back';
}

/** The number under a chat's name in the header, or null when there is none or the name already is the number. */
export function shownNumber(display: string, phone: string | null): string | null {
  if (phone === null) return null;
  const n = displayNumber(phone);
  return display === n ? null : n;
}

/** What a failed poll means for the screen: the login ran out, the member lost access, the chat is gone, or a passing problem. */
export function pollFailure(err: unknown): 'expired' | 'denied' | 'not_found' | 'transient' {
  switch ((err as { status?: number } | null)?.status) {
    case 401:
      return 'expired';
    case 403:
      return 'denied';
    case 404:
      return 'not_found';
    default:
      return 'transient';
  }
}

/** What a failed action (send, invitation, "no answer needed") tells us: a refusal means it did not happen for certain; anything else may have. */
export function actionOutcome(err: unknown): 'expired' | 'not_done' | 'unknown' {
  const status = (err as { status?: number } | null)?.status;
  if (status === 401) return 'expired';
  return status === 403 || status === 404 ? 'not_done' : 'unknown';
}

export function sendErrorText(err: unknown): string {
  const o = actionOutcome(err);
  return o === 'expired' ? t('chats.err_expired_send') : o === 'not_done' ? t('chats.err_not_sent') : t('chats.send_unknown');
}

export function inviteErrorText(err: unknown): string {
  const o = actionOutcome(err);
  return o === 'expired' ? t('chats.err_expired') : o === 'not_done' ? t('chats.invite_failed') : t('chats.invite_unknown');
}

export function noAnswerErrorText(err: unknown): string {
  const o = actionOutcome(err);
  return o === 'expired' ? t('chats.err_expired') : o === 'not_done' ? t('chats.no_answer_failed') : t('chats.no_answer_unknown');
}

/** The text box's limit: a text over Meta's limit is never cut, it blocks the send and the counter says by how much. */
export function composerLimit(text: string): { tooLong: boolean; canSend: boolean; showCounter: boolean } {
  const tooLong = text.length > CHAT_TEXT_MAX;
  return { tooLong, canSend: text.trim() !== '' && !tooLong, showCounter: text.length >= 3500 };
}
