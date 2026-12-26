'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleAlert, Download, FileText, ImageOff, Loader2, Play } from 'lucide-react';
import { useApi } from '@/hooks/useApi';
import { useT } from '@/hooks/useLang';
import { useToast } from '@/hooks/useToast';
import { downloadFromLink } from '@/lib/download-file';
import { friendlyError } from '@/lib/utils';
import type { ChatContent, ChatMessageView, MediaKind } from '@/lib/wa-chat-types';
import { clearedFetch, fileLabel, mediaView, type MediaFetch, type MediaViewState } from '@/lib/wa-chat-view';

type MediaContent = Extract<ChatContent, { kind: 'media' }>;

const DOWNLOADABLE: MediaKind[] = ['image', 'document', 'audio', 'voice'];

/** What the browser can play: an unknown type is tried, an empty answer to canPlayType is not. */
function browserCanPlay(media: MediaKind, mimeType: string | null): boolean {
  if (media !== 'voice' && media !== 'audio' && media !== 'video') return true;
  if (!mimeType) return true;
  const el = document.createElement(media === 'video' ? 'video' : 'audio');
  return el.canPlayType(mimeType) !== '';
}

/**
 * A file the customer sent. It is fetched through the app's own login into an
 * object URL (an <img> or <audio> can't send the login header) that is revoked
 * when the bubble goes away. Photos load once they are near the screen, in a
 * box of fixed height so the page doesn't jump; sounds and video load on a tap.
 */
export function ChatMedia({ chatId, message, content, now }: { chatId: number; message: ChatMessageView; content: MediaContent; now: Date }) {
  const { apiBlob, apiFetch } = useApi();
  const t = useT();
  const toast = useToast();
  const [fetchState, setFetchState] = useState<MediaFetch>({ state: 'idle' });
  const [url, setUrl] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [canPlay, setCanPlay] = useState(true);
  const urlRef = useRef<string | null>(null);
  const started = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    };
  }, []);
  useEffect(() => setCanPlay(browserCanPlay(content.media, content.mimeType)), [content.media, content.mimeType]);

  // The file reference is saved a moment after the message: when a later poll brings it
  // (or the file's state changes), a failed fetch is forgotten so the file gets another try.
  const infoKey = `${message.hasFile}:${content.file}`;
  const prevInfo = useRef(infoKey);
  useEffect(() => {
    if (prevInfo.current === infoKey) return;
    prevInfo.current = infoKey;
    if (fetchState.state === 'error') {
      started.current = false;
      setFetchState(clearedFetch(fetchState, true));
    }
  }, [infoKey, fetchState]);

  const load = useCallback(async () => {
    if (started.current) return;
    started.current = true;
    setFetchState({ state: 'loading' });
    try {
      const blob = await apiBlob(`/chats/${chatId}/media/${message.id}`);
      if (!alive.current) return;
      const next = URL.createObjectURL(blob);
      urlRef.current = next;
      setUrl(next);
      setFetchState({ state: 'ready' });
    } catch (err) {
      console.error('[wa-chats] media load failed:', err);
      if (!alive.current) return;
      started.current = false;
      setFetchState({ state: 'error', status: (err as { status?: number }).status });
    }
    // apiBlob changes every render; its inputs do not change for this bubble.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, message.id]);

  const state = mediaView({
    media: content.media,
    file: content.file,
    hasFile: message.hasFile,
    ageMs: now.getTime() - new Date(message.createdAt).getTime(),
    canPlay,
    fetch: fetchState,
  });

  // Photos and stickers start loading when the bubble comes near the screen.
  const autoLoad = content.media === 'image' || content.media === 'sticker';
  useEffect(() => {
    if (!autoLoad || state !== 'idle' || !box.current) return;
    const el = box.current;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          void load();
        }
      },
      { rootMargin: '400px 0px' }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [autoLoad, state, load]);

  async function download() {
    setDownloading(true);
    try {
      downloadFromLink(await apiFetch<{ url: string; fileName: string }>(`/chats/${chatId}/media/${message.id}/token`));
    } catch (err) {
      console.error('[wa-chats] media download failed:', err);
      toast.error(friendlyError(err, t('chats.media_download_failed')));
    } finally {
      setDownloading(false);
    }
  }

  return (
    <ChatMediaView
      media={content.media}
      state={state}
      url={url}
      fileName={content.filename}
      boxRef={box}
      onLoad={() => void load()}
      onDownload={DOWNLOADABLE.includes(content.media) ? download : null}
      downloading={downloading}
    />
  );
}

const quiet = 'flex items-center gap-1.5 text-xs text-muted-foreground';

/** The file's looks for the state it is in. */
export function ChatMediaView({
  media,
  state,
  url,
  fileName,
  boxRef,
  onLoad,
  onDownload,
  downloading = false,
}: {
  media: MediaKind;
  state: MediaViewState;
  url: string | null;
  fileName: string | null;
  boxRef?: React.Ref<HTMLDivElement>;
  onLoad: () => void;
  onDownload: (() => void) | null;
  downloading?: boolean;
}) {
  const t = useT();
  const download = onDownload && (
    <button
      type="button"
      onClick={onDownload}
      disabled={downloading}
      className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-primary active:bg-primary/10 disabled:opacity-50"
    >
      {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
      {t('chats.media_download')}
    </button>
  );

  if (state === 'too_big') {
    return <p className={quiet}><ImageOff className="h-4 w-4 shrink-0" />{t('chats.file_too_big')}</p>;
  }
  if (state === 'unavailable') {
    return <p className={quiet}><ImageOff className="h-4 w-4 shrink-0" />{t('chats.media_unavailable')}</p>;
  }
  if (state === 'waiting') {
    return <p className={quiet}>{t('chats.media_pending')}</p>;
  }
  if (state === 'retry') {
    return (
      <button type="button" onClick={onLoad} className="flex min-h-[44px] items-center gap-1.5 text-start text-xs text-destructive">
        <CircleAlert className="h-4 w-4 shrink-0" />
        {t('chats.media_retry')}
      </button>
    );
  }

  if (media === 'document') {
    // The name without its extension (it reads scrambled in right-to-left text); the type is its own label.
    const label = fileLabel(fileName);
    return (
      <div className="flex items-center gap-2">
        <FileText className="h-6 w-6 shrink-0 text-muted-foreground" />
        <span dir="auto" className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{label.name}</span>
        {label.type && <span dir="ltr" className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-muted-foreground">{label.type}</span>}
        {download}
      </div>
    );
  }

  if (media === 'image' || media === 'sticker') {
    const sticker = media === 'sticker';
    return (
      <div>
        <div
          ref={boxRef}
          className={
            sticker
              ? 'flex h-28 w-28 items-center justify-center'
              : 'flex h-48 w-56 max-w-full items-center justify-center overflow-hidden rounded-md bg-muted'
          }
        >
          {state === 'ready' && url ? (
            // eslint-disable-next-line @next/next/no-img-element -- an object URL, not an optimisable asset
            <img src={url} alt={t(sticker ? 'chats.media_sticker' : 'chats.media_image')} className="h-full w-full object-contain" />
          ) : (
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground/60" aria-label={t('chats.media_loading')} />
          )}
        </div>
        {!sticker && download}
      </div>
    );
  }

  if (media === 'video') {
    return (
      <div className="flex h-44 w-56 max-w-full items-center justify-center overflow-hidden rounded-md bg-muted">
        {state === 'ready' && url ? (
          <video src={url} controls playsInline preload="metadata" className="h-full w-full bg-black object-contain" />
        ) : state === 'loading' ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground/60" aria-label={t('chats.media_loading')} />
        ) : state === 'download_only' ? (
          <p className={quiet + ' px-3'}>{t('chats.media_cannot_play')}</p>
        ) : (
          <button type="button" onClick={onLoad} aria-label={t('chats.media_show')} className="flex h-12 w-12 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Play className="h-5 w-5" />
          </button>
        )}
      </div>
    );
  }

  // voice and audio
  return (
    <div className="space-y-1">
      <div className="flex min-h-[44px] items-center gap-2">
        {state === 'ready' && url ? (
          <audio src={url} controls preload="metadata" className="h-10 w-56 max-w-full" />
        ) : state === 'loading' ? (
          <span className={quiet}><Loader2 className="h-4 w-4 animate-spin" />{t('chats.media_loading')}</span>
        ) : state === 'download_only' ? (
          <p className={quiet}>{t('chats.media_cannot_play')}</p>
        ) : (
          <button type="button" onClick={onLoad} className="flex min-h-[44px] items-center gap-2 text-sm font-medium">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-primary text-primary-foreground"><Play className="h-4 w-4" /></span>
            {t(media === 'voice' ? 'chats.media_voice' : 'chats.media_audio')}
          </button>
        )}
      </div>
      {download}
    </div>
  );
}
