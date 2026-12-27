'use client';

import { useState, useEffect, useCallback, useRef, type ReactNode } from 'react';
import Script from 'next/script';
import { Toaster, toast as sonnerToast } from 'sonner';
import { TelegramProvider, useTelegram } from '@/components/providers/TelegramProvider';
import { GroupCtx, type GroupRole } from '@/hooks/useGroup';
import { ToastCtx, type Toast } from '@/hooks/useToast';
import { BottomNav } from '@/components/ui/BottomNav';
import { LoadingSplash } from '@/components/ui/LoadingSplash';
import { LoadError } from '@/components/ui/LoadError';
import { LangCtx } from '@/hooks/useLang';
import { useKeyboardTracking } from '@/hooks/useKeyboardTracking';
import { t, type Lang } from '@/lib/i18n';
import { usePathname } from 'next/navigation';
import { followHistory, pageShown } from '@/lib/app-nav';
import { telegramWebApp } from '@/lib/telegram-app';
import { cn } from '@/lib/utils';

function AppProviders({ children }: { children: ReactNode }) {
  const [activeGroupId, setActiveGroupId] = useState<number | null>(null);
  const [activeGroupRole, setActiveGroupRole] = useState<GroupRole | null>(null);
  const [canCreateGroup, setCanCreateGroup] = useState(false);
  const [lang, setLang] = useState<Lang>('he');
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [authResolved, setAuthResolved] = useState(false);
  const [authFailed, setAuthFailed] = useState(false);
  const [authAttempt, setAuthAttempt] = useState(0);
  const { initDataRaw, ready, fullscreen } = useTelegram();
  useKeyboardTracking();

  const showToast = useCallback(
    (message: string, type: 'success' | 'error' = 'success') => {
      const id = Date.now().toString();
      setToasts((prev) => [...prev, { id, message, type }]);
      // Also fire Sonner toast
      if (type === 'success') {
        sonnerToast.success(message);
      } else {
        sonnerToast.error(message);
      }
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  useEffect(() => {
    if (!ready) return;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (initDataRaw) {
      headers['Authorization'] = `tma ${initDataRaw}`;
    }

    fetch('/api/auth/me', { headers })
      .then((r) => {
        if (!r.ok) throw new Error(`/api/auth/me answered ${r.status}`);
        return r.json();
      })
      .then((data) => {
        if (data.user?.language) {
          setLang(data.user.language);
        }
        if (data.groups?.length > 0) {
          setActiveGroupId(data.groups[0].id);
          setActiveGroupRole(data.groups[0].role ?? null);
        }
        setCanCreateGroup(data.canCreateGroup === true);
      })
      .catch((err) => {
        console.error('[auth] /api/auth/me failed on app start:', err);
        setAuthFailed(true);
      })
      .finally(() => setAuthResolved(true));
  }, [ready, initDataRaw, authAttempt]);

  const dir = 'rtl';
  // Dark "back-office" theme: owner/manager in the settings/catalog area. Bakers stay light.
  const pathname = usePathname();
  // What back has behind it (src/lib/app-nav.ts).
  useEffect(() => followHistory(), []);
  useEffect(() => {
    if (pathname) pageShown(pathname);
  }, [pathname]);
  const isBackOffice = pathname?.startsWith('/miniapp/settings') ?? false;
  const dark = isBackOffice && (activeGroupRole === 'owner' || activeGroupRole === 'manager');

  // In fullscreen the clock and Telegram's buttons sit on the app's own background, so
  // Telegram has to know its colour to draw them light or dark.
  const shell = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!fullscreen || !shell.current) return;
    telegramWebApp()?.setHeaderColor(getComputedStyle(shell.current).getPropertyValue('--background').trim());
  }, [fullscreen, dark]);

  return (
    <LangCtx.Provider value={lang}>
      <ToastCtx.Provider value={{ toasts, showToast, dismissToast }}>
        <GroupCtx.Provider
          value={{ activeGroupId, activeGroupRole, canCreateGroup, setActiveGroupId, setActiveGroupRole }}
        >
          <div
            ref={shell}
            dir={dir}
            className={cn('app-shell min-h-screen bg-background text-foreground', dark && 'theme-dark')}
          >
            {/* Behind the clock and Telegram's buttons in fullscreen, so the page doesn't scroll under them. */}
            <div data-sticky-header className="safe-top-strip fixed inset-x-0 top-0 z-[45] bg-background" aria-hidden />
            {/* Telegram Mini App SDK — only loaded inside the gated app, not on
                the public site. The provider polls for window.Telegram (~2s). */}
            <Script
              src="https://telegram.org/js/telegram-web-app.js"
              strategy="afterInteractive"
            />
            <Toaster
              position="top-center"
              offset={{ top: 'calc(var(--safe-top) + 24px)' }}
              mobileOffset={{ top: 'calc(var(--safe-top) + 16px)' }}
              toastOptions={{
                className: 'font-sans',
                style: {
                  borderRadius: '0.75rem',
                },
              }}
            />
            {!authResolved ? (
              <LoadingSplash />
            ) : authFailed ? (
              <LoadError
                onRetry={() => {
                  setAuthFailed(false);
                  setAuthResolved(false);
                  setAuthAttempt((n) => n + 1);
                }}
              />
            ) : (
              <>
                <div className="pb-[calc(5rem+var(--safe-bottom))] animate-fade-in">
                  {children}
                  <div className="kb-spacer" aria-hidden />
                </div>
                <BottomNav
                  labels={{
                    home: t('nav.home', lang),
                    orders: t('nav.orders', lang),
                    customers: t('nav.customers', lang),
                    settings: t('nav.settings', lang),
                    deliveries: t('nav.deliveries', lang),
                    chats: t('nav.chats', lang),
                  }}
                />
              </>
            )}
          </div>
        </GroupCtx.Provider>
      </ToastCtx.Provider>
    </LangCtx.Provider>
  );
}

export default function MiniAppLayout({ children }: { children: ReactNode }) {
  return (
    <TelegramProvider>
      <AppProviders>{children}</AppProviders>
    </TelegramProvider>
  );
}
