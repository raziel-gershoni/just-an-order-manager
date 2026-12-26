// Whether this tab has changed pages inside the mini-app since it loaded. A module
// variable lives through client-side navigations and is gone on a full load, which is
// exactly the difference between "came from another screen" and "opened directly"
// (a Telegram button): window.history.length cannot tell them apart in an in-app browser.
let navigated = false;

/** Called by the mini-app layout when the page changed. */
export function markNavigated(): void {
  navigated = true;
}

export function hasNavigated(): boolean {
  return navigated;
}
