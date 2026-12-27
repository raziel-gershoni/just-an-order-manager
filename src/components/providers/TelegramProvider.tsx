'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { canGoFullscreen, hasNativeBack, telegramWebApp, type TelegramWebApp } from '@/lib/telegram-app';
import { bindBackButton } from '@/lib/app-nav';

interface TelegramContext {
  initDataRaw: string | null;
  user: {
    id: number;
    firstName: string;
    lastName?: string;
    username?: string;
  } | null;
  ready: boolean;
  /** Telegram draws the back button (useBackButton); false in a plain browser, where the app shows its own arrow. */
  nativeBack: boolean;
  /** The app fills the whole screen, with Telegram's own buttons floating over its top. */
  fullscreen: boolean;
}

const OUTSIDE: TelegramContext = { initDataRaw: null, user: null, ready: false, nativeBack: false, fullscreen: false };

const TelegramCtx = createContext<TelegramContext>(OUTSIDE);

export function useTelegram() {
  return useContext(TelegramCtx);
}

function initTelegram(webApp: TelegramWebApp): TelegramContext {
  webApp.ready();
  webApp.expand();
  if (canGoFullscreen(webApp) && !webApp.isFullscreen) webApp.requestFullscreen?.();

  const initDataRaw = webApp.initData || null;
  const tgUser = webApp.initDataUnsafe?.user;

  return {
    initDataRaw,
    user: tgUser
      ? {
          id: tgUser.id,
          firstName: tgUser.first_name,
          lastName: tgUser.last_name,
          username: tgUser.username,
        }
      : null,
    ready: true,
    nativeBack: hasNativeBack(webApp),
    fullscreen: !!webApp.isFullscreen,
  };
}

/** Follows Telegram in and out of fullscreen; the mark on <html> turns the safe-area space on (globals.css). */
function followFullscreen(webApp: TelegramWebApp, onChange: (fullscreen: boolean) => void): () => void {
  const apply = () => {
    document.documentElement.toggleAttribute('data-tg-fullscreen', !!webApp.isFullscreen);
    onChange(!!webApp.isFullscreen);
  };
  const failed = (payload?: { error?: string }) => {
    // After a reload Telegram may still be fullscreen: it answers ALREADY_FULLSCREEN and sends no change event.
    if (payload?.error !== 'ALREADY_FULLSCREEN') console.warn('[telegram] fullscreen refused:', payload?.error);
    apply();
  };
  webApp.onEvent('fullscreenChanged', apply);
  webApp.onEvent('fullscreenFailed', failed);
  apply();
  return () => {
    webApp.offEvent('fullscreenChanged', apply);
    webApp.offEvent('fullscreenFailed', failed);
    document.documentElement.removeAttribute('data-tg-fullscreen');
  };
}

export function TelegramProvider({ children }: { children: ReactNode }) {
  const [ctx, setCtx] = useState<TelegramContext>(OUTSIDE);

  useEffect(() => {
    const cleanups: (() => void)[] = [];
    const start = (): boolean => {
      const webApp = telegramWebApp();
      if (!webApp) return false;
      setCtx(initTelegram(webApp));
      cleanups.push(followFullscreen(webApp, (fullscreen) => setCtx((c) => (c.fullscreen === fullscreen ? c : { ...c, fullscreen }))));
      if (hasNativeBack(webApp)) cleanups.push(bindBackButton(webApp.BackButton));
      return true;
    };

    // Try immediately (script may already be loaded)
    if (!start()) {
      // Script not loaded yet — poll briefly for it
      let attempts = 0;
      const interval = setInterval(() => {
        attempts++;
        if (start()) {
          clearInterval(interval);
        } else if (attempts >= 20) {
          // After 2 seconds, give up — not inside Telegram
          clearInterval(interval);
          setCtx({ ...OUTSIDE, ready: true });
        }
      }, 100);
      cleanups.push(() => clearInterval(interval));
    }

    return () => cleanups.forEach((stop) => stop());
  }, []);

  return <TelegramCtx.Provider value={ctx}>{children}</TelegramCtx.Provider>;
}
