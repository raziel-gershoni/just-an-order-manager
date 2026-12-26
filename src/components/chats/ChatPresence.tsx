import { cn } from '@/lib/utils';

/**
 * Who else has the chat open, or is writing, under the name. The line keeps its
 * height when nobody is there, so the header doesn't jump as people come and go.
 */
export function ChatPresence({ line, typing }: { line: string | null; typing: boolean }) {
  return (
    <p className="flex h-4 items-center gap-1.5 text-xs leading-none text-muted-foreground" aria-live="polite">
      {line && (
        <>
          <span aria-hidden className={cn('h-1.5 w-1.5 shrink-0 rounded-full bg-success', typing && 'animate-pulse')} />
          <span className="truncate">{line}</span>
        </>
      )}
    </p>
  );
}
