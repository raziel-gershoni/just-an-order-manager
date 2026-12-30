import { CheckCheck, EyeOff, MessageCircleWarning } from 'lucide-react';
import { useT } from '@/hooks/useLang';
import type { ComposerMode } from '@/lib/wa-chat-view';
import type { ReactNode } from 'react';

/**
 * The strip pinned under the messages: the answer box, the invitations, or the
 * note that this number can't be answered. Above it a small button sets the
 * chat's mark by hand: "אין צורך במענה" while it waits for an answer, "נדרש מענה"
 * (with the sign the list shows) while it doesn't. Position and keyboard lift come from
 * .sticky-save-bar (globals.css), the same as the app's save bars.
 */
export function ChatBottom({
  mode,
  waiting,
  customerWrote,
  onNoAnswer,
  onNeedsAnswer,
  markBusy,
  locked,
  barRef,
  children,
}: {
  mode: ComposerMode;
  waiting: boolean;
  /** There is something to answer; without it a chat can't be marked as needing one. */
  customerWrote: boolean;
  onNoAnswer: () => void;
  onNeedsAnswer: () => void;
  markBusy: boolean;
  /** The login ran out: the mark can't be changed. */
  locked?: boolean;
  /** For the page to watch the bar's height. */
  barRef?: React.Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <div ref={barRef} className="sticky-save-bar sticky z-30 border-t border-border bg-card/95 px-4 py-3 backdrop-blur-md">
      {(waiting || customerWrote) && (
        <button
          type="button"
          onClick={waiting ? onNoAnswer : onNeedsAnswer}
          disabled={markBusy || locked}
          className="mb-2 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border px-3 text-sm text-muted-foreground active:bg-muted disabled:opacity-50"
        >
          {waiting ? <CheckCheck className="h-4 w-4" /> : <MessageCircleWarning className="h-4 w-4" />}
          {t(waiting ? 'chats.no_answer' : 'chats.needs_answer')}
        </button>
      )}
      {mode === 'hidden' ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <EyeOff className="h-4 w-4 shrink-0" />
          {t('chats.err_hidden_number')}
        </p>
      ) : (
        children
      )}
    </div>
  );
}
