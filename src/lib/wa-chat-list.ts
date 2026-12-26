import { israelDateStr, addDaysStr } from './date-utils';
import { t } from './i18n';
import { displayNumber, parseChatNumber, type ChatListItem } from './wa-chat-types';

// Client-safe helpers of the chat list: the time label of a row and the search.

const clock = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' });
const dayPart = new Intl.DateTimeFormat('he-IL', { weekday: 'short', day: 'numeric', month: 'numeric', timeZone: 'Asia/Jerusalem' });

/**
 * When a chat last spoke, as one short label on its row, on the bakery's clock:
 * HH:mm for today, "אתמול" for the day before, else the short weekday and d/M.
 * `now` is the current time at the call (never a build-time value).
 */
export function chatTimeLabel(iso: string | null, now: Date): string {
  if (!iso) return '';
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const day = israelDateStr(at);
  const today = israelDateStr(now);
  if (day === today) return clock.format(at);
  if (day === addDaysStr(today, -1)) return t('chats.yesterday');
  const parts = dayPart.formatToParts(at);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')}/${part('month')}`;
}

/**
 * Does a row match what was typed? By display name (any case), or by digits:
 * "050-123" and "0501234" are read against the stored 972… number. A chat
 * whose number is hidden has no digits to match.
 */
export function chatMatches(item: Pick<ChatListItem, 'display'> & { phone: string | null }, query: string): boolean {
  const q = query.trim();
  if (q === '') return true;
  if (item.display.toLowerCase().includes(q.toLowerCase())) return true;
  return item.phone !== null && digitsMatch(item.phone, q);
}

/** The digit rule of every number search: "050-123", "0501234" and "+972 50" are read against a 972… number. */
function digitsMatch(phone: string, q: string): boolean {
  let digits = q.replace(/\D/g, '');
  if (digits === '') return false;
  if (digits.startsWith('00')) digits = digits.slice(2);
  else if (digits.startsWith('0')) digits = '972' + digits.slice(1);
  return phone.includes(digits);
}

/** A number as saved on a customer (any spelling) against what was typed, by the list's digit rule. */
export function savedNumberMatches(stored: string, query: string): boolean {
  if (query.trim() === '') return true;
  const key = parseChatNumber(stored);
  return key !== null && digitsMatch(key, query.trim());
}

/** A display that is only a phone number (an unsaved chat with no WhatsApp name): its digits read left to right. */
export const NUMBER_LIKE = /^[+\d][\d\s-]*$/;

/**
 * The small number under a row's name, for the rows that need it: a name that
 * more than one row carries (two customers, or a customer and a WhatsApp name,
 * look the same otherwise) and an unsaved row that shows a WhatsApp name. A row
 * whose name is already the number, a hidden one, and a unique saved name show none.
 */
export function listNumbers(chats: ChatListItem[]): Map<number, string> {
  const uses = new Map<string, number>();
  for (const c of chats) uses.set(c.display, (uses.get(c.display) ?? 0) + 1);
  const out = new Map<number, string>();
  for (const c of chats) {
    if (c.phone === null || c.hidden || NUMBER_LIKE.test(c.display)) continue;
    if (!c.saved || (uses.get(c.display) ?? 0) > 1) out.set(c.id, displayNumber(c.phone));
  }
  return out;
}
