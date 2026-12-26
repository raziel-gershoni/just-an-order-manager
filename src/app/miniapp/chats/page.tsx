'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useApi } from '@/hooks/useApi';
import { useGroup } from '@/hooks/useGroup';
import { useT } from '@/hooks/useLang';
import { useToast } from '@/hooks/useToast';
import { useVisiblePolling } from '@/hooks/useVisiblePolling';
import { pollFailure } from '@/lib/wa-chat-view';
import { ChatListView } from '@/components/chats/ChatListView';
import { NewChatSheet } from '@/components/chats/NewChatSheet';
import type { ChatListItem } from '@/lib/wa-chat-types';

const LIST_POLL_MS = 30_000;

export default function ChatsPage() {
  const { apiFetch } = useApi();
  const { activeGroupId, activeGroupRole } = useGroup();
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const allowed = activeGroupRole === 'owner' || activeGroupRole === 'manager';
  const [chats, setChats] = useState<ChatListItem[]>([]);
  const [now, setNow] = useState(() => new Date());
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [expired, setExpired] = useState(false);
  // Whether a list has ever arrived: only the first failure replaces the screen, later ones keep the list.
  const everLoaded = useRef(false);
  const warned = useRef(false);

  // Another bakery's chats never show under this one: drop them the moment the bakery changes.
  const [forGroup, setForGroup] = useState(activeGroupId);
  if (forGroup !== activeGroupId) {
    setForGroup(activeGroupId);
    setChats([]);
    setLoaded(false);
    setFailed(false);
    setQuery('');
    setExpired(false);
  }
  useEffect(() => {
    everLoaded.current = false;
    warned.current = false;
  }, [activeGroupId]);

  const { refreshNow } = useVisiblePolling(
    async (isCurrent) => {
      if (!allowed || !activeGroupId) return;
      try {
        const d = await apiFetch<{ chats: ChatListItem[] }>('/chats');
        if (!isCurrent()) return;
        everLoaded.current = true;
        warned.current = false;
        setChats(d.chats);
        setNow(new Date());
        setLoaded(true);
        setFailed(false);
      } catch (err) {
        if (!isCurrent()) return;
        const why = pollFailure(err);
        if (why === 'expired') {
          // The app's login lasted its hour: stop asking, keep the list readable, say what to do.
          console.warn('[wa-chats] list polling stopped: the app login expired');
          setExpired(true);
          return 'stop';
        }
        if (why === 'denied') {
          console.warn('[wa-chats] list polling stopped: no longer allowed here');
          router.replace('/miniapp');
          return 'stop';
        }
        console.error('[wa-chats] list load failed:', err);
        if (!everLoaded.current) {
          setFailed(true);
        } else if (!warned.current) {
          // The list stays as it was; say so once, not every 30 seconds.
          warned.current = true;
          toast.error(t('chats.refresh_failed'));
        }
      }
    },
    LIST_POLL_MS,
    [activeGroupId, allowed]
  );

  // Bakers and drivers have no tab here (and the routes refuse them): a typed address sends them home.
  const refused = activeGroupRole !== null && !allowed;
  useEffect(() => {
    if (refused) router.replace('/miniapp');
  }, [refused, router]);
  if (refused) return null;

  return (
    <>
      <ChatListView
        chats={chats}
        query={query}
        onQuery={setQuery}
        onNew={() => setShowNew(true)}
        loading={!loaded && !failed}
        failed={failed && !expired}
        expired={expired}
        onRetry={refreshNow}
        now={now}
      />
      {showNew && <NewChatSheet onClose={() => setShowNew(false)} />}
    </>
  );
}
