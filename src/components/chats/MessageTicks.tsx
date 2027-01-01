import { Check, CheckCheck, CircleAlert, Clock } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { ChatStatus } from '@/lib/wa-chat-types';
import { tickLabel } from '@/lib/wa-chat-view';

/**
 * WhatsApp's ticks for one bakery message, the same in a chat and in the chat
 * list. Nothing for a customer's message or a note, which have no status.
 * Read is WhatsApp's own blue and a heavier line: in the app's violet it was
 * too close to the grey of delivered at this size.
 * `failure` says in words what the red icon means, for a place that has no
 * line of its own about it; without it the icon is silent to a screen reader.
 */
export function MessageTicks({ status, failure = null }: { status: ChatStatus | null; failure?: string | null }) {
  if (!status) return null;
  const cls = 'h-4 w-4 shrink-0';
  if (status === 'failed' || status === 'refused') {
    const icon = <CircleAlert className={cn(cls, 'text-destructive')} />;
    return failure
      ? <span role="img" aria-label={failure} className="inline-flex shrink-0">{icon}</span>
      : <span aria-hidden="true" className="inline-flex shrink-0">{icon}</span>;
  }
  const icon =
    status === 'sending' ? <Clock className={cls} />
      : status === 'sent' ? <Check className={cls} />
      : status === 'delivered' ? <CheckCheck className={cls} />
      : <CheckCheck strokeWidth={2.75} className={cn(cls, 'text-read')} />;
  return <span role="img" aria-label={tickLabel(status)} className="inline-flex shrink-0">{icon}</span>;
}
