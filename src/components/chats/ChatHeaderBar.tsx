'use client';

import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { useT } from '@/hooks/useLang';
import { useGoBack } from '@/hooks/useBackButton';
import { useTelegram } from '@/components/providers/TelegramProvider';
import type { ChatHeader } from '@/lib/wa-chat-types';
import { shownNumber } from '@/lib/wa-chat-view';
import { NUMBER_LIKE } from '@/lib/wa-chat-list';
import { ChatPresence } from './ChatPresence';

const linkCls = 'inline-flex min-h-[32px] shrink-0 items-center rounded-md px-2 text-sm font-medium text-primary active:bg-primary/10';

/**
 * The top of a chat: back to the list, the name, and what to do about the
 * customer: open the one saved, one link per saved customer when the number is
 * on several, or save the number (only when there is one). Under the name, the
 * number's label and the number; then who else is here, in a line of fixed height.
 */
export function ChatHeaderBar({
  chat,
  presence,
  typing,
  onSave,
}: {
  chat: Pick<ChatHeader, 'display' | 'label' | 'phone' | 'customers'>;
  presence: string | null;
  typing: boolean;
  onSave: () => void;
}) {
  const t = useT();
  const goBack = useGoBack();
  const { nativeBack } = useTelegram();
  const many = chat.customers.length > 1;
  const number = shownNumber(chat.display, chat.phone);
  return (
    <div data-sticky-header className="sticky top-[var(--safe-top)] z-30 border-b border-border bg-card/90 px-4 py-2 backdrop-blur-sm">
      <div className="flex items-center gap-2">
        {!nativeBack && (
          <button type="button" onClick={goBack} aria-label={t('chats.back')} className="-ms-2 flex h-11 w-11 shrink-0 items-center justify-center rounded-lg active:bg-muted">
            <ChevronRight className="h-5 w-5 text-muted-foreground" />
          </button>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lg font-bold leading-tight tracking-tight">
            {NUMBER_LIKE.test(chat.display) ? <span dir="ltr">{chat.display}</span> : chat.display}
          </h1>
          {(chat.label || number) && (
            // A long label gives way; the number always shows whole.
            <p className="flex gap-1 text-xs leading-tight text-muted-foreground">
              {chat.label && <bdi className="min-w-0 truncate">{chat.label}</bdi>}
              {chat.label && number && <span aria-hidden="true">·</span>}
              {number && <span dir="ltr" className="shrink-0">{number}</span>}
            </p>
          )}
          <ChatPresence line={presence} typing={typing} />
        </div>
        {chat.customers.length === 1 && (
          <Link href={`/miniapp/customers/${chat.customers[0].id}`} className={linkCls}>
            {t('chats.open_customer')}
          </Link>
        )}
        {chat.customers.length === 0 && chat.phone !== null && (
          <button type="button" onClick={onSave} className={linkCls}>
            {t('chats.save_customer')}
          </button>
        )}
      </div>
      {many && (
        <div className="flex flex-wrap gap-x-2 ps-9">
          {chat.customers.map((c) => (
            <Link key={c.id} href={`/miniapp/customers/${c.id}`} className={linkCls}>
              {t('chats.open_customer_named').replace('{name}', c.name)}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
