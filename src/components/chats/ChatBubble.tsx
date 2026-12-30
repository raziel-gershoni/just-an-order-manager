import type { ReactNode } from 'react';
import { CircleAlert, MapPin } from 'lucide-react';
import { cn } from '@/lib/utils';
import { t } from '@/lib/i18n';
import { openExternal } from '@/lib/phone-links';
import type { ChatContent, ChatMessageView } from '@/lib/wa-chat-types';
import { clockTime, failureParts, isNumericParam, locationUrl, missedDeviceText, signature, templateLabel } from '@/lib/wa-chat-view';
import { MessageTicks } from './MessageTicks';

type MediaContent = Extract<ChatContent, { kind: 'media' }>;

const TEXT = 'whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[15px] leading-relaxed';

function Body({ m, renderMedia }: { m: ChatMessageView; renderMedia: (m: ChatMessageView, c: MediaContent) => ReactNode }) {
  const c = m.content;
  switch (c.kind) {
    case 'text':
      return <p dir="auto" className={TEXT}>{c.text}</p>;
    case 'template':
      return (
        <div>
          <p className="text-sm font-semibold">{templateLabel(c.template)}</p>
          {c.params.length > 0 && (
            <div className="mt-0.5 space-y-px text-xs text-muted-foreground">
              {c.params.map((p, i) => (
                // A number or a price is set left to right, but the line itself stays on the bubble's side.
                <span key={i} dir={isNumericParam(p) ? undefined : 'auto'} className="block whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {isNumericParam(p) ? <span dir="ltr">{p}</span> : p}
                </span>
              ))}
            </div>
          )}
        </div>
      );
    case 'media':
      return (
        <div className="space-y-1.5">
          {renderMedia(m, c)}
          {c.caption && <p dir="auto" className={TEXT}>{c.caption}</p>}
        </div>
      );
    case 'location': {
      const href = locationUrl(c.latitude, c.longitude);
      return (
        <a
          href={href}
          onClick={(e) => {
            e.preventDefault();
            openExternal(href);
          }}
          className="flex min-h-[44px] items-center gap-2 text-primary"
        >
          <MapPin className="h-5 w-5 shrink-0" />
          <span className="min-w-0 text-sm">
            {(c.name || c.address) && (
              <span dir="auto" className="block font-medium [overflow-wrap:anywhere]">{c.name ?? c.address}</span>
            )}
            <span className="block underline underline-offset-2">{t('chats.location_open')}</span>
          </span>
        </a>
      );
    }
    case 'contacts':
      return (
        <ul className="space-y-1.5">
          {c.lines.map((l, i) => (
            <li key={i} className="text-sm">
              <span dir="auto" className="block font-medium [overflow-wrap:anywhere]">{l.name}</span>
              {l.phones.map((p, j) => (
                <span key={j} className="block text-xs tabular-nums text-muted-foreground"><span dir="ltr">{p}</span></span>
              ))}
            </li>
          ))}
        </ul>
      );
    case 'reaction':
      return (
        <p className="text-sm text-muted-foreground">
          {c.emoji ? t('chats.reaction').replace('{emoji}', c.emoji) : t('chats.reaction_removed')}
        </p>
      );
    case 'no_answer_needed':
    case 'answer_needed':
      return null;
    default:
      return <p className="text-sm text-muted-foreground">{t('chats.preview_other')}</p>;
  }
}

/**
 * One message. The customer's sit on the right, the bakery's on the left (as in
 * Hebrew WhatsApp: the page is right-to-left, so "start" is the right). Its
 * automatic messages are dashed, like a docket stub, and say what the customer
 * received; staff answers are tinted with the app's violet. Only digits are
 * set left to right; every text block works out its own direction.
 */
export function ChatBubble({
  message: m,
  renderMedia,
  seen,
}: {
  message: ChatMessageView;
  renderMedia: (m: ChatMessageView, c: MediaContent) => ReactNode;
  /** The "seen by" line, under the customer's last message. */
  seen?: string | null;
}) {
  if (m.direction === 'note') {
    const name = m.sentByName;
    const needed = m.content.kind === 'answer_needed';
    return (
      <p className="py-1 text-center text-xs text-muted-foreground">
        {name
          ? t(needed ? 'chats.note_needs_answer' : 'chats.note_no_answer').replace('{name}', () => name)
          : t(needed ? 'chats.needs_answer' : 'chats.note_no_answer_plain')}
      </p>
    );
  }
  const mine = m.direction === 'out';
  const auto = m.source === 'auto';
  const failure = failureParts(m);
  const failed = failure !== null;
  const missedDevice = missedDeviceText(m);
  const sig = signature(m);
  const reaction = m.content.kind === 'reaction';
  return (
    <div className={cn('flex flex-col', mine ? 'items-end' : 'items-start')}>
      <div
        className={cn(
          'max-w-[85%] min-w-0 rounded-xl px-3 py-2',
          reaction
            ? 'px-1 py-0.5'
            : auto
              ? 'border border-dashed border-border bg-transparent'
              : mine
                ? 'border border-primary/20 bg-primary/10'
                : 'border border-border bg-card',
          failed && !reaction && 'border-destructive/50'
        )}
      >
        <Body m={m} renderMedia={renderMedia} />
        <div className="mt-1 flex items-center gap-1.5 text-[11px] leading-none text-muted-foreground">
          {sig && <span dir="auto" className="min-w-0 truncate">{sig}</span>}
          <span dir="ltr" className="tabular-nums">{clockTime(m.createdAt)}</span>
          {/* A failed one is said in words by the line under the bubble, so its icon stays silent here. */}
          {mine && <MessageTicks status={m.status} />}
        </div>
      </div>
      {failure && (
        // The mark for someone who just opened the chat: what happened in the first words, then why.
        // Under the bubble, on its side: the icon at the bubble's edge, the words next to it. Not an alert: a chat
        // with several failed messages must not announce them all when it opens.
        <p role="note" className="mt-1 flex max-w-[85%] flex-row-reverse items-start gap-1.5 text-end text-[13px] leading-snug text-destructive-text">
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            <span className="font-semibold">{failure.head}</span>
            {failure.reason && <>{': '}{failure.reason}</>}
          </span>
        </p>
      )}
      {missedDevice && <p className="mt-1 text-[11px] text-muted-foreground">{missedDevice}</p>}
      {seen && <p className="mt-1 text-[11px] text-muted-foreground">{seen}</p>}
    </div>
  );
}
