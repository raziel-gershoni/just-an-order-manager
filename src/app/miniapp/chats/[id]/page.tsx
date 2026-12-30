'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useBackButton, useGoBack } from '@/hooks/useBackButton';
import { useTelegram } from '@/components/providers/TelegramProvider';
import { MessagesSquare } from 'lucide-react';
import { useApi } from '@/hooks/useApi';
import { useGroup } from '@/hooks/useGroup';
import { useT } from '@/hooks/useLang';
import { useToast } from '@/hooks/useToast';
import { useVisiblePolling } from '@/hooks/useVisiblePolling';
import { ChatBottom } from '@/components/chats/ChatBottom';
import { ChatComposer } from '@/components/chats/ChatComposer';
import { ChatHeaderBar } from '@/components/chats/ChatHeaderBar';
import { ChatInviteBar, type Occasion } from '@/components/chats/ChatInviteBar';
import { ChatMedia } from '@/components/chats/ChatMedia';
import { ChatThread } from '@/components/chats/ChatThread';
import { SaveCustomerSheet } from '@/components/chats/SaveCustomerSheet';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadError } from '@/components/ui/LoadError';
import { friendlyError } from '@/lib/utils';
import type { ChatHeader, ChatMessageView, ChatPoll } from '@/lib/wa-chat-types';
import {
  actionOutcome, composerMode, hasMoreOlder, highestId, inviteErrorText, inviteResultText, mergeMessages, mergePolled, nearBottom,
  markErrorText, optimisticDroppable, pendingEchoed, pollFailure, presenceLine, sendErrorText, sendFailureText, typingNow,
  validChatId, windowLine, type SendAnswer,
} from '@/lib/wa-chat-view';

const POLL_MS = 10_000;

/** The text being sent, shown until the history has it. `answeredSeq` is set when the send's answer lands. */
interface Pending {
  text: string;
  at: string;
  answeredSeq: number | null;
  /** The highest real message id when the send started. */
  baseId: number | null;
}

function scroller(): HTMLElement {
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement;
}

export default function ChatPage() {
  const { activeGroupId, activeGroupRole } = useGroup();
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const allowed = activeGroupRole === 'owner' || activeGroupRole === 'manager';
  // Bakers and drivers have no chats (the routes refuse them): a typed address sends them home.
  const refused = activeGroupRole !== null && !allowed;
  useEffect(() => {
    if (refused) router.replace('/miniapp');
  }, [refused, router]);
  // Here, not in the header, so back works while the chat loads or can't be found too.
  useBackButton(useGoBack(), !refused);
  if (refused || !activeGroupId) return null;
  const chatId = validChatId(params.id);
  if (chatId === null) return <ChatNotFound />;
  // Another bakery's chat id means nothing here: the screen starts over (and the poll answers 404).
  return <ChatScreen key={`${activeGroupId}:${chatId}`} chatId={chatId} />;
}

function ChatNotFound() {
  const t = useT();
  const goBack = useGoBack();
  const { nativeBack } = useTelegram();
  return (
    <div className="space-y-4 p-5">
      {!nativeBack && (
        <button type="button" onClick={goBack} className="text-sm font-medium text-primary">{t('chats.back')}</button>
      )}
      <EmptyState icon={MessagesSquare} title={t('chats.chat_not_found')} />
    </div>
  );
}

function ChatScreen({ chatId }: { chatId: number }) {
  const { apiFetch } = useApi();
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const [chat, setChat] = useState<ChatHeader | null>(null);
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [others, setOthers] = useState<ChatPoll['others']>([]);
  const [seenBy, setSeenBy] = useState<ChatPoll['seenBy']>([]);
  const [now, setNow] = useState(() => new Date());
  const [hasMore, setHasMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [notFound, setNotFound] = useState(false);
  // The app's login lasted its hour: every request is refused until the app is reopened.
  const [expired, setExpired] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [invite, setInvite] = useState<Occasion | null>(null);
  const [inviteResult, setInviteResult] = useState<string | null>(null);
  const [markBusy, setMarkBusy] = useState(false);
  const [showSave, setShowSave] = useState(false);

  // What the poll needs without re-creating it.
  const messagesRef = useRef<ChatMessageView[]>([]);
  const sinceRef = useRef<string | null>(null);
  const typingRef = useRef(false);
  const pendingRef = useRef<Pending | null>(null);
  const sendingRef = useRef(false);
  const hasMoreRef = useRef(false);
  const bar = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const everLoaded = useRef(false);
  const warned = useRef(false);
  const stick = useRef(true);
  const atBottom = useRef(true);
  const anchor = useRef<{ height: number; top: number } | null>(null);

  const setPendingBoth = useCallback((p: Pending | null) => {
    pendingRef.current = p;
    setPending(p);
  }, []);

  // "Writing" only while the text box is on screen and has text (not under the invitations or the hidden note).
  const mode = chat ? composerMode(chat, now) : null;
  useEffect(() => {
    typingRef.current = mode !== null && typingNow(mode, text);
  }, [mode, text]);

  const { refreshNow } = useVisiblePolling(
    async (isCurrent) => {
      const started = ++seq.current;
      const first = !everLoaded.current;
      try {
        const d = await apiFetch<ChatPoll>(`/chats/${chatId}/poll`, {
          method: 'POST',
          body: JSON.stringify({ afterId: highestId(messagesRef.current), since: sinceRef.current, typing: typingRef.current }),
        });
        if (!isCurrent()) return;
        stick.current = first || nearBottom(scroller());
        const next = mergePolled(messagesRef.current, d.messages, hasMoreRef.current);
        messagesRef.current = next;
        sinceRef.current = d.serverTime;
        everLoaded.current = true;
        warned.current = false;
        if (first) {
          hasMoreRef.current = hasMoreOlder(d.messages.length);
          setHasMore(hasMoreRef.current);
        }
        setMessages(next);
        setChat(d.chat);
        setOthers(d.others);
        setSeenBy(d.seenBy);
        setNow(new Date());
        setFailed(false);
        const p = pendingRef.current;
        if (p && (optimisticDroppable(p.answeredSeq, started) || pendingEchoed(p.text, p.baseId, next))) setPendingBoth(null);
      } catch (err) {
        if (!isCurrent()) return;
        // A refusal is final for this page: polling stops (a full reload starts it again).
        const why = pollFailure(err);
        if (why === 'not_found') {
          console.warn('[wa-chats] chat not found:', chatId);
          setNotFound(true);
          return 'stop';
        }
        if (why === 'expired') {
          console.warn('[wa-chats] chat polling stopped: the app login expired');
          setExpired(true);
          return 'stop';
        }
        if (why === 'denied') {
          console.warn('[wa-chats] chat polling stopped: no longer allowed here');
          router.replace('/miniapp');
          return 'stop';
        }
        console.error('[wa-chats] chat poll failed:', err);
        if (!everLoaded.current) setFailed(true);
        else if (!warned.current) {
          // The screen stays as it was; say so once, not every 10 seconds.
          warned.current = true;
          toast.error(t('chats.chat_refresh_failed'));
        }
      }
    },
    POLL_MS,
    [chatId]
  );

  // Open at the bottom; stay there when new messages arrive only if the reader was there;
  // after older messages are added, keep what was on screen where it was.
  useLayoutEffect(() => {
    const el = scroller();
    if (anchor.current) {
      el.scrollTop = anchor.current.top + (el.scrollHeight - anchor.current.height);
      anchor.current = null;
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, pending, chat]);

  // Whoever was at the bottom stays there when the page changes size: on Telegram iOS the page
  // shrinks when the keyboard opens (late after focus), and the bottom bar grows with the text
  // box, an error line or the invitation panel, which would cover the last message.
  const barMounted = chat !== null;
  useEffect(() => {
    const onScroll = () => {
      atBottom.current = nearBottom(scroller());
    };
    let frame = 0;
    const onResize = () => {
      if (atBottom.current) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => (scroller().scrollTop = scroller().scrollHeight));
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    window.visualViewport?.addEventListener('resize', onResize);
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(onResize);
    if (bar.current) ro?.observe(bar.current);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      window.visualViewport?.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
  }, [barMounted]);

  async function send() {
    const body = text;
    if (sendingRef.current || body.trim() === '') return;
    sendingRef.current = true;
    setSending(true);
    setSendError(null);
    stick.current = true;
    const baseId = highestId(messagesRef.current);
    setPendingBoth({ text: body, at: new Date().toISOString(), answeredSeq: null, baseId });
    setText('');
    const restore = () => setText((cur) => (cur === '' ? body : `${body}\n${cur}`));
    try {
      const res = await apiFetch<SendAnswer>(`/chats/${chatId}/messages`, { method: 'POST', body: JSON.stringify({ text: body }) });
      const answered = ++seq.current;
      if (res.ok) {
        setPendingBoth({ text: body, at: pendingRef.current?.at ?? new Date().toISOString(), answeredSeq: answered, baseId });
      } else {
        console.warn('[wa-chats] send refused:', res);
        setSendError(sendFailureText(res));
        restore();
        // A refused send is in the history too: its bubble comes back with the next poll.
        if (res.reason === 'refused') setPendingBoth({ text: body, at: pendingRef.current?.at ?? new Date().toISOString(), answeredSeq: answered, baseId });
        else setPendingBoth(null);
      }
      refreshNow();
    } catch (err) {
      console.error('[wa-chats] send failed:', err);
      // A refusal (login, access, no such chat) means it did not go out; only a dropped
      // connection or a server error leaves it unknown. Either way the text stays in the box.
      if (actionOutcome(err) === 'expired') setExpired(true);
      setPendingBoth(null);
      restore();
      setSendError(sendErrorText(err));
      refreshNow();
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  async function sendInvite(occasion: Occasion) {
    if (!chat?.phone || invite !== null) return;
    setInvite(occasion);
    setInviteResult(null);
    try {
      const res = await apiFetch<{ sent: number; failed: number; skippedOptOut: number; skippedNoPhone?: number }>('/reminders/send', {
        method: 'POST',
        body: JSON.stringify({ occasion, phone: `+${chat.phone}` }),
      });
      setInviteResult(inviteResultText(res));
    } catch (err) {
      console.error('[wa-chats] invitation failed:', err);
      if (actionOutcome(err) === 'expired') setExpired(true);
      setInviteResult(inviteErrorText(err));
    } finally {
      setInvite(null);
      refreshNow();
    }
  }

  /** Set the waiting mark by hand: no answer needed, or an answer needed after all. */
  async function mark(as: 'no-answer' | 'answer-needed') {
    setMarkBusy(true);
    try {
      await apiFetch(`/chats/${chatId}/${as}`, { method: 'POST' });
      refreshNow();
    } catch (err) {
      console.error(`[wa-chats] ${as} failed:`, err);
      if (actionOutcome(err) === 'expired') setExpired(true);
      toast.error(markErrorText(err));
    } finally {
      setMarkBusy(false);
    }
  }

  async function loadEarlier() {
    const first = messagesRef.current[0]?.id;
    if (first === undefined || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const d = await apiFetch<{ messages: ChatMessageView[] }>(`/chats/${chatId}/messages?beforeId=${first}`);
      const el = scroller();
      anchor.current = { height: el.scrollHeight, top: el.scrollTop };
      stick.current = false;
      const next = mergeMessages(messagesRef.current, d.messages);
      messagesRef.current = next;
      setMessages(next);
      hasMoreRef.current = hasMoreOlder(d.messages.length);
      setHasMore(hasMoreRef.current);
    } catch (err) {
      console.error('[wa-chats] earlier messages failed:', err);
      toast.error(friendlyError(err, t('chats.earlier_failed')));
    } finally {
      setLoadingOlder(false);
    }
  }

  if (notFound) return <ChatNotFound />;
  if (failed && !chat) return <LoadError onRetry={refreshNow} />;
  if (!chat) {
    return (
      <div className="space-y-2 p-5" aria-busy="true">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-14 animate-pulse rounded-xl bg-muted" />
        ))}
      </div>
    );
  }

  const typing = others.some((o) => o.typing);
  const optimistic: ChatMessageView | null = pending
    ? { id: -1, direction: 'out', source: 'app', sentByName: null, content: { kind: 'text', text: pending.text }, hasFile: false, status: 'sending', errorCode: null, missedDevice: false, createdAt: pending.at }
    : null;

  return (
    <div className="chat-screen animate-fade-in">
      <ChatHeaderBar chat={chat} presence={presenceLine(others)} typing={typing} onSave={() => setShowSave(true)} />
      <div className="flex-1">
        <ChatThread
          messages={messages}
          pending={optimistic}
          now={now}
          hasMore={hasMore}
          loadingOlder={loadingOlder}
          onEarlier={loadEarlier}
          seenBy={seenBy}
          renderMedia={(m, c) => <ChatMedia key={m.id} chatId={chatId} message={m} content={c} now={now} />}
        />
      </div>
      <ChatBottom barRef={bar} mode={mode ?? 'hidden'} waiting={chat.waiting} customerWrote={chat.customerWrote} onNoAnswer={() => mark('no-answer')} onNeedsAnswer={() => mark('answer-needed')} markBusy={markBusy} locked={expired}>
        {mode === 'text' ? (
          <ChatComposer text={text} onText={setText} onSend={send} sending={sending} until={windowLine(chat.windowClosesAt, now)} error={sendError} locked={expired ? t('chats.login_expired') : null} />
        ) : (
          <ChatInviteBar optedOut={mode === 'invite_opted_out'} neverWrote={chat.windowClosesAt === null} sending={invite} result={inviteResult} onSend={sendInvite} locked={expired ? t('chats.login_expired') : null} />
        )}
      </ChatBottom>
      {showSave && chat.phone && (
        <SaveCustomerSheet phone={chat.phone} profileName={chat.profileName} onClose={() => setShowSave(false)} onSaved={refreshNow} />
      )}
    </div>
  );
}
