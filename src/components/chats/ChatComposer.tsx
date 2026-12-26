'use client';

import { useLayoutEffect, useRef } from 'react';
import { Loader2, Send } from 'lucide-react';
import { useT } from '@/hooks/useLang';
import { CHAT_TEXT_MAX } from '@/lib/wa-chat-types';

/** Show the character count from here on. */
const COUNTER_FROM = 3500;

/**
 * The reply box: grows with its text up to a few lines, 16 px (iOS doesn't zoom
 * into it). Enter is a new line (phones); the button sends. `until` says when
 * free text stops being possible, `error` why the last send didn't go out.
 */
export function ChatComposer({
  text,
  onText,
  onSend,
  sending,
  until,
  error,
}: {
  text: string;
  onText: (v: string) => void;
  onSend: () => void;
  sending: boolean;
  until: string | null;
  error: string | null;
}) {
  const t = useT();
  const ta = useRef<HTMLTextAreaElement>(null);
  // Fit the height to the text (at most about five lines, then it scrolls inside).
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [text]);
  const tooLong = text.length > CHAT_TEXT_MAX;
  const canSend = text.trim() !== '' && !sending && !tooLong;
  return (
    <div className="space-y-1.5">
      <div className="flex items-end gap-2">
        <textarea
          ref={ta}
          rows={1}
          value={text}
          maxLength={CHAT_TEXT_MAX}
          onChange={(e) => onText(e.target.value)}
          aria-label={t('chats.composer_label')}
          placeholder={t('chats.composer_placeholder')}
          dir="auto"
          className="max-h-32 min-h-[44px] w-full flex-1 resize-none rounded-lg border border-input bg-card px-3 py-2.5 text-base leading-snug outline-none placeholder:text-muted-foreground/50 focus:border-ring focus:ring-2 focus:ring-ring/20"
        />
        <button
          type="button"
          onClick={onSend}
          disabled={!canSend}
          aria-label={t('chats.send')}
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-sm transition-opacity active:scale-[0.98] disabled:opacity-40"
        >
          {sending ? <Loader2 className="h-5 w-5 animate-spin" /> : <Send className="h-5 w-5 -scale-x-100" />}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{until}</span>
        {text.length >= COUNTER_FROM && (
          <span dir="ltr" className={tooLong ? 'text-destructive' : undefined}>
            {text.length}/{CHAT_TEXT_MAX}
          </span>
        )}
      </div>
    </div>
  );
}
