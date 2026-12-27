'use client';

import { useEffect, useRef } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTelegram } from '@/components/providers/TelegramProvider';
import { addBackHandler, hasPageBehind, parentPath, startLeaving } from '@/lib/app-nav';

/**
 * Hands `onBack` to Telegram's own back button (and Android's back gesture) while
 * `active`. A sheet passes what closes it, a page what leaves it; the newest wins.
 * Answers whether Telegram shows the button, so the caller can leave out its own
 * arrow. In a plain browser it answers false and does nothing.
 */
export function useBackButton(onBack: () => void, active = true): boolean {
  const { nativeBack } = useTelegram();
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });
  useEffect(() => {
    if (!nativeBack || !active) return;
    return addBackHandler(() => latest.current());
  }, [nativeBack, active]);
  return nativeBack;
}

/** Leaves the page: to the one before it, or, when there is none, to `above` (the page above it unless given). */
export function useGoBack(above?: string): () => void {
  const router = useRouter();
  const pathname = usePathname();
  return () => {
    if (!startLeaving()) return;
    if (hasPageBehind()) router.back();
    else router.push(above ?? parentPath(pathname ?? ''));
  };
}
