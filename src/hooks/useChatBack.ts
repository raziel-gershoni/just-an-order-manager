'use client';

import { usePathname, useRouter } from 'next/navigation';
import { getEntryPath } from '@/lib/app-nav';
import { backTarget } from '@/lib/wa-chat-view';

/** Back from a chat: the page before it, or the chat list when this chat is the page the app was opened on. */
export function useChatBack(): () => void {
  const router = useRouter();
  const pathname = usePathname();
  return () => {
    if (backTarget(getEntryPath(), pathname ?? '') === 'back') router.back();
    else router.push('/miniapp/chats');
  };
}
