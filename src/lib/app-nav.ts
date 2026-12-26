// The page the mini-app was opened on. A module variable is set once per full load
// and lives through client-side navigations, so it is exactly the page with nothing
// behind it (window.history.length cannot tell that in an in-app browser).
let entryPath: string | null = null;

/** Called by the mini-app layout with the first page's path; later calls are ignored. */
export function setEntryPath(path: string): void {
  if (entryPath === null) entryPath = path;
}

export function getEntryPath(): string | null {
  return entryPath;
}
