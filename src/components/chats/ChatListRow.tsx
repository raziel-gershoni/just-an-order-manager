import Link from 'next/link';
import { cn } from '@/lib/utils';
import { useT } from '@/hooks/useLang';
import { chatTimeLabel } from '@/lib/wa-chat-list';
import type { ChatListItem } from '@/lib/wa-chat-types';

/** A display that is only a phone number (an unsaved chat with no WhatsApp name): its digits read left to right. */
const NUMBER_LIKE = /^[+\d][\d\s-]*$/;

/**
 * One conversation in the list. A dot at the start marks a customer waiting
 * for an answer; under the name sits the last message, and the time of it
 * ends the row. Same dashed rule between rows as the app's other lists.
 */
export function ChatListRow({ chat, now, first }: { chat: ChatListItem; now: Date; first?: boolean }) {
  const t = useT();
  const time = chatTimeLabel(chat.lastMessageAt, now);
  const numberOnly = !chat.saved && !chat.hidden && NUMBER_LIKE.test(chat.display);
  // A saved name needs no note. A number nobody saved says so; a hidden one says that
  // (and a hidden chat with no WhatsApp name already reads "מספר מוסתר" as its name).
  const note = chat.hidden
    ? chat.display === t('chats.hidden_number') ? null : t('chats.hidden_number')
    : chat.saved ? null : t('chats.unsaved');
  return (
    <Link
      href={`/miniapp/chats/${chat.id}`}
      className={cn(
        'flex items-start gap-3 px-4 py-3 transition-colors active:bg-muted/60',
        !first && 'border-t border-dashed border-border'
      )}
    >
      <span className="mt-[7px] flex h-2.5 w-2.5 shrink-0 items-center justify-center" aria-hidden={!chat.waiting}>
        {chat.waiting && <span role="img" aria-label={t('chats.waiting')} className="h-2.5 w-2.5 rounded-full bg-warning" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className={cn('min-w-0 truncate', chat.waiting ? 'font-bold' : 'font-semibold')}>
            {numberOnly ? <span dir="ltr">{chat.display}</span> : chat.display}
          </span>
          {note && <span className="shrink-0 text-xs text-muted-foreground">{note}</span>}
        </div>
        {chat.preview && (
          <div className={cn('mt-0.5 truncate text-sm', chat.waiting ? 'text-foreground/80' : 'text-muted-foreground')}>
            {chat.preview}
          </div>
        )}
      </div>
      {time && (
        <span className="mt-0.5 shrink-0 text-xs tabular-nums text-muted-foreground">{time}</span>
      )}
    </Link>
  );
}
