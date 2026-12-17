import { t, type Lang } from './i18n';
import { escapeHtml } from './telegram-html';

/**
 * The owner's copy of a staff message ends with who else it reached and who it
 * did not. Empty when there is nobody to name; otherwise it starts with a blank
 * line so it can be appended to a message text as is. Lives apart from
 * notifications.ts because the delivered-message redraw (order-buttons.ts) needs
 * it too, and notifications.ts imports order-buttons.ts.
 */
export function recipientsLine(reached: string[], missed: string[], lang: Lang): string {
  const names = (list: string[]) => list.map(escapeHtml).join(', ');
  const lines: string[] = [];
  if (reached.length > 0) lines.push(`<i>${t('notify.sent_also', lang).replace('{names}', () => names(reached))}</i>`);
  if (missed.length > 0) lines.push(`<i>${t('notify.not_reached', lang).replace('{names}', () => names(missed))}</i>`);
  return lines.length > 0 ? `\n\n${lines.join('\n')}` : '';
}
