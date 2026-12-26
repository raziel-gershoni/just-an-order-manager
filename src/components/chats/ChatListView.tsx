'use client';

import { MessagesSquare, Plus, Search, SearchX } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadError } from '@/components/ui/LoadError';
import { useT } from '@/hooks/useLang';
import { chatMatches, listNumbers } from '@/lib/wa-chat-list';
import type { ChatListItem } from '@/lib/wa-chat-types';
import { ChatListRow } from './ChatListRow';

/** The conversations screen without its data fetching: header, search, and the list or what stands in for it. */
export function ChatListView({
  chats,
  query,
  onQuery,
  onNew,
  loading,
  failed,
  expired = false,
  onRetry,
  now,
}: {
  chats: ChatListItem[];
  query: string;
  onQuery: (q: string) => void;
  onNew: () => void;
  loading: boolean;
  failed: boolean;
  /** The login ran out: the list stays readable, a lasting line says what to do. */
  expired?: boolean;
  onRetry: () => void;
  now: Date;
}) {
  const t = useT();
  const shown = chats.filter((c) => chatMatches(c, query));
  const numbers = listNumbers(chats);
  return (
    <div className="p-5 space-y-4 animate-fade-in">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-bold tracking-tight">{t('chats.title')}</h1>
        <Button size="sm" onClick={onNew}>
          <Plus className="h-4 w-4" />
          {t('chats.new')}
        </Button>
      </div>

      <div className="relative">
        <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <input
          className="w-full rounded-lg border border-input bg-card ps-9 pe-3 py-2.5 text-base outline-none focus:border-ring focus:ring-2 focus:ring-ring/20 placeholder:text-muted-foreground/50"
          placeholder={t('chats.search')}
          aria-label={t('chats.search_label')}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
      </div>

      {expired && (
        <p role="status" className="text-sm text-destructive">
          {t('chats.login_expired_list')}
        </p>
      )}

      {failed ? (
        <LoadError onRetry={onRetry} />
      ) : loading ? (
        <div className="space-y-2">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
      ) : chats.length === 0 ? (
        <EmptyState icon={MessagesSquare} title={t('chats.empty')} description={t('chats.empty_hint')} />
      ) : shown.length === 0 ? (
        <EmptyState icon={SearchX} title={t('chats.no_results')} />
      ) : (
        <Card className="overflow-hidden p-0">
          {shown.map((c, i) => (
            <ChatListRow key={c.id} chat={c} now={now} first={i === 0} number={numbers.get(c.id) ?? null} />
          ))}
        </Card>
      )}
    </div>
  );
}
