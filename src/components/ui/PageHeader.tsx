'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useBackButton, useGoBack } from '@/hooks/useBackButton';
import { useLang } from '@/hooks/useLang';

/** The bar at the top of a page that isn't a tab. Its arrow gives way to Telegram's own back button. */
export function PageHeader({ title, back = true }: { title: string; back?: boolean }) {
  const goBack = useGoBack();
  const nativeBack = useBackButton(goBack, back);
  const lang = useLang();
  const BackIcon = lang === 'he' ? ChevronRight : ChevronLeft;

  return (
    <div data-sticky-header className="flex items-center gap-2 px-4 py-3 border-b border-border bg-card/50 backdrop-blur-sm sticky top-[var(--safe-top)] z-30">
      {back && !nativeBack && (
        <button
          onClick={goBack}
          className="w-11 h-11 -ms-1.5 flex items-center justify-center rounded-lg hover:bg-muted transition-colors"
          aria-label="חזרה"
        >
          <BackIcon className="h-5 w-5 text-muted-foreground" />
        </button>
      )}
      <h1 className="text-lg font-bold tracking-tight">{title}</h1>
    </div>
  );
}
