// The parts of Telegram's WebApp object the app shell uses. A plain browser loads the
// same script but has no Telegram around it: it reports version 6.0 and platform
// "unknown", so every check below answers no there and the app keeps its own controls.
export interface TelegramWebApp {
  platform: string;
  isFullscreen?: boolean;
  initData?: string;
  initDataUnsafe?: { user?: { id: number; first_name: string; last_name?: string; username?: string } };
  ready: () => void;
  expand: () => void;
  isVersionAtLeast: (version: string) => boolean;
  requestFullscreen?: () => void;
  setHeaderColor: (color: string) => void;
  onEvent: (event: string, handler: (payload?: { error?: string }) => void) => void;
  offEvent: (event: string, handler: (payload?: { error?: string }) => void) => void;
  BackButton: {
    show: () => void;
    hide: () => void;
    onClick: (handler: () => void) => void;
    offClick: (handler: () => void) => void;
  };
}

export function telegramWebApp(): TelegramWebApp | null {
  return (window as unknown as { Telegram?: { WebApp?: TelegramWebApp } }).Telegram?.WebApp ?? null;
}

const PHONES = ['ios', 'android', 'android_x'];

/** Phones only: on a computer Telegram's fullscreen takes over the whole monitor. */
export function canGoFullscreen(app: Pick<TelegramWebApp, 'platform' | 'isVersionAtLeast'>): boolean {
  return PHONES.includes(app.platform) && app.isVersionAtLeast('8.0');
}

/** Whether Telegram draws a back button for us (6.1 on); without it the app shows its own arrow. */
export function hasNativeBack(app: Pick<TelegramWebApp, 'isVersionAtLeast'>): boolean {
  return app.isVersionAtLeast('6.1');
}
