import { CheckCheck, EyeOff } from 'lucide-react';
import { useT } from '@/hooks/useLang';
import type { ComposerMode } from '@/lib/wa-chat-view';
import type { ReactNode } from 'react';

/**
 * The strip pinned under the messages: the answer box, the invitations, or the
 * note that this number can't be answered. While the chat waits for an answer a
 * small "אין צורך במענה" sits above it. Position and keyboard lift come from
 * .sticky-save-bar (globals.css), the same as the app's save bars.
 */
export function ChatBottom({
  mode,
  waiting,
  onNoAnswer,
  noAnswerBusy,
  locked,
  barRef,
  children,
}: {
  mode: ComposerMode;
  waiting: boolean;
  onNoAnswer: () => void;
  noAnswerBusy: boolean;
  /** The login ran out: "no answer needed" is off. */
  locked?: boolean;
  /** For the page to watch the bar's height. */
  barRef?: React.Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <div ref={barRef} className="sticky-save-bar sticky z-30 border-t border-border bg-card/95 px-4 py-3 backdrop-blur-md">
      {waiting && (
        <button
          type="button"
          onClick={onNoAnswer}
          disabled={noAnswerBusy || locked}
          className="mb-2 inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-border px-3 text-sm text-muted-foreground active:bg-muted disabled:opacity-50"
        >
          <CheckCheck className="h-4 w-4" />
          {t('chats.no_answer')}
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
