'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useApi } from '@/hooks/useApi';
import { useT } from '@/hooks/useLang';
import { useToast } from '@/hooks/useToast';
import { friendlyError } from '@/lib/utils';

/**
 * Opens the bakery's chat with a number (any saved spelling) and goes to it.
 * One request at a time: a tap while one is in flight does nothing. A failure
 * shows a toast, or goes to `onError` when the caller shows it in place.
 */
export function useOpenChat(opts: { onOpened?: () => void; onError?: (message: string) => void } = {}) {
  const { apiFetch } = useApi();
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [opening, setOpening] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function openChat(phone: string): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setOpening(true);
    try {
      const { id } = await apiFetch<{ id: number }>('/chats', {
        method: 'POST',
        body: JSON.stringify({ phone }),
      });
      // The user may have left while the request ran: then nothing moves them into the chat.
      if (mounted.current) {
        router.push(`/miniapp/chats/${id}`);
        opts.onOpened?.();
      }
      busy.current = false;
      if (mounted.current) setOpening(false);
    } catch (e) {
      console.error('[wa-chats] open chat failed:', e);
      const code = (e as { code?: string }).code;
      const message = code === 'bad_number' ? t('chats.err_bad_number') : friendlyError(e, t('chats.new_failed'));
      if (!mounted.current) return;
      if (opts.onError) opts.onError(message);
      else toast.error(message);
      busy.current = false;
      if (mounted.current) setOpening(false);
    }
  }

  return { openChat, opening };
}
