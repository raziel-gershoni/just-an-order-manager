import Link from 'next/link';
import { MessageCircleWarning } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useT } from '@/hooks/useLang';
import { chatTimeLabel, NUMBER_LIKE } from '@/lib/wa-chat-list';
import { failureKind, failureLine, type ChatListItem } from '@/lib/wa-chat-types';
import { MessageTicks } from './MessageTicks';

/**
 * One conversation in the list. A sign at the start marks an unanswered one, as
 * a call log marks a missed call, and nothing else does: a dot or a bold name
 * would read as "unread", and reading a chat doesn't answer it. Beside the name
 * sits the number's label, when it has one, under it the last message, after its
 * WhatsApp ticks when the bakery sent it, and the time of it ends the row. Same
 * dashed rule between rows as the app's other lists.
 */
export function ChatListRow({ chat, now, first, number }: { chat: ChatListItem; now: Date; first?: boolean; number?: string | null }) {
  const t = useT();
  const time = chatTimeLabel(chat.lastMessageAt, now);
  const numberOnly = !chat.saved && !chat.hidden && NUMBER_LIKE.test(chat.display);
  // A saved name needs no note. A number nobody saved says so; a hidden one says that
  // (and a hidden chat with no WhatsApp name already reads "מספר מוסתר" as its name).
  const note = chat.hidden
    ? chat.display === t('chats.hidden_number') ? null : t('chats.hidden_number')
    : chat.saved ? null : t('chats.unsaved');
  const failure = failureKind(chat.lastStatus, chat.lastErrorCode);
  return (
    <Link
      href={`/miniapp/chats/${chat.id}`}
      className={cn(
        'flex items-start gap-3 px-4 py-3 transition-colors active:bg-muted/60',
        !first && 'border-t border-dashed border-border'
      )}
    >
      <span className="mt-[3px] h-[18px] w-[18px] shrink-0">
        {chat.waiting && <MessageCircleWarning role="img" aria-label={t('chats.waiting')} className="h-[18px] w-[18px] text-warning" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="min-w-0 max-w-full truncate font-semibold">
            {numberOnly ? <span dir="ltr">{chat.display}</span> : chat.display}
          </span>
          {chat.label && <bdi className="min-w-0 max-w-full truncate text-xs text-muted-foreground">{chat.label}</bdi>}
          {note && <span className="shrink-0 text-xs text-muted-foreground">{note}</span>}
        </div>
        {number && (
          <div className="mt-0.5 truncate text-xs text-muted-foreground">
            <span dir="ltr" className="inline-block">{number}</span>
          </div>
        )}
        {chat.preview && (
          <div className="mt-0.5 flex items-center gap-1 text-sm text-muted-foreground">
            <MessageTicks status={chat.lastStatus} failure={failure && failureLine(failure, chat.lastErrorCode)} />
            <span className="min-w-0 truncate">{chat.preview}</span>
          </div>
        )}
      </div>
      {time && (
        <span className="mt-0.5 shrink-0 text-xs tabular-nums text-muted-foreground">{time}</span>
      )}
    </Link>
  );
}
