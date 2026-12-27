// How many of the app's own pages are behind the one on screen. Counted here, because
// nothing in an in-app browser tells it: history.length also counts what came before
// the app, and the address says nothing (the same page can be opened twice). A reload
// starts the count again, so back then goes to the page above instead of nowhere.
let shownPath: string | null = null;
let pagesBehind = 0;
let returnedTo: string | null = null;
let leavingUntil = 0;

/** Called by the mini-app layout for every page shown. A page reached by going back isn't a new one. */
export function pageShown(path: string): void {
  if (path === shownPath) return;
  if (shownPath !== null && path !== returnedTo) pagesBehind++;
  returnedTo = null;
  shownPath = path;
  leavingUntil = 0;
}

/** Follows every step back (ours, Telegram's, the browser's). */
export function followHistory(): () => void {
  const onPop = () => {
    pagesBehind = Math.max(0, pagesBehind - 1);
    returnedTo = window.location.pathname;
  };
  window.addEventListener('popstate', onPop);
  return () => window.removeEventListener('popstate', onPop);
}

/** The page above this one: an order's list, the costs' catalogue, the home page for the rest. */
export function parentPath(path: string): string {
  const up = path.replace(/\/+$/, '').split('/').slice(0, -1).join('/');
  return up.startsWith('/miniapp') ? up : '/miniapp';
}

/** Whether there is a page to go back to; the page the app was opened on has none (a Telegram button opens a customer or a chat first). */
export function hasPageBehind(): boolean {
  return pagesBehind > 0;
}

/**
 * True once per page being left: a second quick press lands while the first is still
 * on its way and would leave two pages. It counts again after a second, in case
 * nothing came of the first.
 */
export function startLeaving(now: number = Date.now()): boolean {
  if (now < leavingUntil) return false;
  leavingUntil = now + 1000;
  return true;
}

// Everything on screen that back can close or leave, oldest first. The newest one
// answers, so an open sheet closes before the page under it is left.
interface BackEntry {
  run: () => void;
}
const backStack: BackEntry[] = [];
let onStackChange: (() => void) | null = null;

/** Adds what back should do now; the returned function takes it off again. */
export function addBackHandler(run: () => void): () => void {
  const entry: BackEntry = { run };
  backStack.push(entry);
  onStackChange?.();
  return () => {
    const i = backStack.indexOf(entry);
    if (i !== -1) backStack.splice(i, 1);
    onStackChange?.();
  };
}

/**
 * Keeps Telegram's back button in step with the stack: shown while something can be
 * closed or left, hidden otherwise (Telegram then shows its own Close). The change is
 * applied after the current render, so moving from one page to the next doesn't blink it.
 */
export function bindBackButton(button: {
  show: () => void;
  hide: () => void;
  onClick: (handler: () => void) => void;
  offClick: (handler: () => void) => void;
}): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const press = () => backStack[backStack.length - 1]?.run();
  const sync = () => {
    clearTimeout(timer);
    timer = setTimeout(() => (backStack.length > 0 ? button.show() : button.hide()), 0);
  };
  button.onClick(press);
  onStackChange = sync;
  sync();
  return () => {
    clearTimeout(timer);
    onStackChange = null;
    button.offClick(press);
    button.hide();
  };
}
