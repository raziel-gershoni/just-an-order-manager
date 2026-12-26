import type { ReactNode } from 'react';
import { Loader2, MessagesSquare } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { useT } from '@/hooks/useLang';
import type { ChatContent, ChatMessageView } from '@/lib/wa-chat-types';
import { seenLine, withDayHeaders } from '@/lib/wa-chat-view';
import { ChatBubble } from './ChatBubble';

/**
 * The conversation, oldest first, newest at the bottom, a header before each
 * day, "הודעות קודמות" at the top while there may be more. `pending` is the
 * text being sent, kept apart from the server's messages.
 */
export function ChatThread({
  messages,
  pending,
  now,
  hasMore,
  loadingOlder,
  onEarlier,
  seenBy,
  renderMedia,
}: {
  messages: ChatMessageView[];
  pending: ChatMessageView | null;
  now: Date;
  hasMore: boolean;
  loadingOlder: boolean;
  onEarlier: () => void;
  seenBy: { name: string; at: string }[];
  renderMedia: (m: ChatMessageView, c: Extract<ChatContent, { kind: 'media' }>) => ReactNode;
}) {
  const t = useT();
  const items = withDayHeaders(pending ? [...messages, pending] : messages, now);
  const lastIn = [...messages].reverse().find((m) => m.direction === 'in');
  const seen = seenLine(seenBy);
  if (items.length === 0) return <EmptyState icon={MessagesSquare} title={t('chats.no_messages')} />;
  return (
    <div className="flex flex-col gap-2 px-4 py-3">
      {hasMore && (
        <button
          type="button"
          onClick={onEarlier}
          disabled={loadingOlder}
          className="mx-auto mb-1 inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-border bg-card px-4 text-sm text-muted-foreground active:bg-muted disabled:opacity-60"
        >
          {loadingOlder && <Loader2 className="h-4 w-4 animate-spin" />}
          {t('chats.earlier')}
        </button>
      )}
      {items.map((item) =>
        item.type === 'day' ? (
          <div key={`d-${item.key}`} className="my-1 flex justify-center">
            <span className="rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">{item.label}</span>
          </div>
        ) : (
          <ChatBubble key={item.message.id} message={item.message} renderMedia={renderMedia} seen={lastIn && item.message.id === lastIn.id ? seen : null} />
        )
      )}
    </div>
  );
}
