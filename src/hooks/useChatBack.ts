'use client';

import { useRouter } from 'next/navigation';
import { hasNavigated } from '@/lib/app-nav';
import { backTarget } from '@/lib/wa-chat-view';

/** Back from a chat: where the user came from, or the chat list when the chat was opened directly. */
export function useChatBack(): () => void {
  const router = useRouter();
  return () => {
    if (backTarget(hasNavigated()) === 'previous') router.back();
    else router.push('/miniapp/chats');
  };
}
