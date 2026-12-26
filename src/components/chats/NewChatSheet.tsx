'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { MessageCircle, Search } from 'lucide-react';
import { useApi } from '@/hooks/useApi';
import { useT } from '@/hooks/useLang';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { LoadError } from '@/components/ui/LoadError';
import { friendlyError } from '@/lib/utils';
import { savedNumberMatches } from '@/lib/wa-chat-list';
import { parseChatNumber } from '@/lib/wa-chat-types';

interface SheetCustomer {
  id: number;
  name: string;
  isActive?: boolean;
  phones: { id: number; phone: string; name: string | null; hasWhatsapp?: boolean }[];
}

/** Each active customer's WhatsApp numbers that a chat can be opened with. */
export function chatNumbersOf(customers: SheetCustomer[]) {
  return customers
    .filter((c) => c.isActive !== false)
    .map((c) => ({
      id: c.id,
      name: c.name,
      numbers: c.phones.filter((p) => p.hasWhatsapp !== false && parseChatNumber(p.phone) !== null),
    }))
    .filter((c) => c.numbers.length > 0);
}

/** Bottom sheet: open a chat with a typed number, or with one of a customer's WhatsApp numbers. */
export function NewChatSheet({ onClose }: { onClose: () => void }) {
  const { apiFetch } = useApi();
  const t = useT();
  const router = useRouter();
  const [number, setNumber] = useState('');
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customers, setCustomers] = useState<SheetCustomer[] | null>(null);
  const [customersFailed, setCustomersFailed] = useState(false);
  const [search, setSearch] = useState('');

  const loadCustomers = useCallback(async () => {
    try {
      const d = await apiFetch<{ customers: SheetCustomer[] }>('/customers');
      setCustomers(d.customers);
      setCustomersFailed(false);
    } catch (err) {
      console.error('[wa-chats] customers load for new chat failed:', err);
      setCustomersFailed(true);
    }
    // apiFetch changes every render; its inputs do not change while the sheet is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    loadCustomers();
  }, [loadCustomers]);

  async function open(raw: string) {
    if (parseChatNumber(raw) === null) {
      setError(t('chats.err_bad_number'));
      return;
    }
    setOpening(true);
    setError(null);
    try {
      const { id } = await apiFetch<{ id: number }>('/chats', {
        method: 'POST',
        body: JSON.stringify({ phone: raw }),
      });
      router.push(`/miniapp/chats/${id}`);
      onClose();
    } catch (e) {
      console.error('[wa-chats] open chat failed:', e);
      const code = (e as { code?: string }).code;
      setError(code === 'bad_number' ? t('chats.err_bad_number') : friendlyError(e, t('chats.new_failed')));
      setOpening(false);
    }
  }

  return (
    <NewChatSheetView
      number={number}
      onNumber={(v) => {
        setNumber(v);
        setError(null);
      }}
      opening={opening}
      error={error}
      onOpen={open}
      customers={customers}
      customersFailed={customersFailed}
      onRetry={loadCustomers}
      search={search}
      onSearch={setSearch}
      onClose={onClose}
    />
  );
}

/** The sheet's looks, without its data: what the screen shows for the state it is given. */
export function NewChatSheetView({
  number,
  onNumber,
  opening,
  error,
  onOpen,
  customers,
  customersFailed,
  onRetry,
  search,
  onSearch,
  onClose,
}: {
  number: string;
  onNumber: (v: string) => void;
  opening: boolean;
  error: string | null;
  onOpen: (raw: string) => void;
  customers: SheetCustomer[] | null;
  customersFailed: boolean;
  onRetry: () => void | Promise<unknown>;
  search: string;
  onSearch: (v: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const withNumbers = useMemo(() => chatNumbersOf(customers ?? []), [customers]);
  const q = search.trim().toLowerCase();
  const matches = withNumbers.filter(
    (c) =>
      q === '' ||
      c.name.toLowerCase().includes(q) ||
      c.numbers.some((p) => savedNumberMatches(p.phone, search))
  );

  return (
    <div className="kb-lift fixed inset-0 z-50 flex items-end justify-center bg-black/40" onClick={onClose}>
      <div
        className="flex max-h-[85vh] w-full max-w-md flex-col rounded-t-2xl bg-card pb-[calc(1rem+env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label={t('chats.new_title')}
      >
        <div className="space-y-3 px-5 pt-5 pb-3">
          <h3 className="font-semibold">{t('chats.new_title')}</h3>
          <div className="flex items-end gap-2">
            <Input
              id="new-chat-number"
              className="flex-1"
              label={t('chats.new_number')}
              type="tel"
              inputMode="tel"
              dir="ltr"
              autoComplete="off"
              placeholder={t('chats.new_number_hint')}
              value={number}
              onChange={(e) => onNumber(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && number.trim() && !opening) onOpen(number);
              }}
            />
            <Button className="min-h-[46px]" disabled={!number.trim()} loading={opening} onClick={() => onOpen(number)}>
              {t('chats.new_open')}
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto border-t border-dashed border-border px-5 pt-3">
          <div className="mb-2 text-sm font-medium text-muted-foreground">{t('chats.new_customers')}</div>
          {customersFailed ? (
            <LoadError compact onRetry={onRetry} />
          ) : customers === null ? (
            <div className="space-y-2" aria-busy="true">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-11 animate-pulse rounded-lg bg-muted" />
              ))}
            </div>
          ) : (
            <>
              <div className="relative mb-2">
                <Search className="absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  className="w-full rounded-lg border border-input bg-card ps-9 pe-3 py-2.5 text-base outline-none focus:border-ring focus:ring-2 focus:ring-ring/20 placeholder:text-muted-foreground/50"
                  placeholder={t('chats.new_customer_search')}
                  aria-label={t('chats.new_customer_search_label')}
                  value={search}
                  onChange={(e) => onSearch(e.target.value)}
                />
              </div>
              {matches.length === 0 ? (
                <p className="py-4 text-center text-sm text-muted-foreground">{t('chats.new_no_customers')}</p>
              ) : (
                <ul className="pb-2">
                  {matches.map((c) =>
                    c.numbers.map((p) => (
                      <li key={p.id}>
                        <button
                          type="button"
                          disabled={opening}
                          onClick={() => onOpen(p.phone)}
                          className="flex min-h-[48px] w-full items-center gap-3 rounded-lg px-2 py-2 text-start transition-colors active:bg-muted disabled:opacity-50"
                        >
                          <MessageCircle className="h-4 w-4 shrink-0 text-success" />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">{c.name}</span>
                            <span className="block truncate text-xs tabular-nums text-muted-foreground">
                              {p.name?.trim() ? `${p.name.trim()} · ` : ''}
                              <span dir="ltr">{p.phone}</span>
                            </span>
                          </span>
                        </button>
                      </li>
                    ))
                  )}
                </ul>
              )}
            </>
          )}
        </div>

        <div className="px-5 pt-2">
          <Button variant="ghost" className="w-full" onClick={onClose}>
            {t('chats.new_close')}
          </Button>
        </div>
      </div>
    </div>
  );
}
