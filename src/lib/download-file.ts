/**
 * Hands a file the server minted a short-lived link for to the user: `url` is
 * the app-relative link, `fileName` the name to save it as (both from a
 * `/…/token` route). Client only.
 *
 * Inside Telegram an in-page download gets "opened", not saved; the native
 * dialog (downloadFile) is the only way to hand over a file. A browser follows
 * a link; the file route answers with Content-Disposition: attachment, so the
 * page stays where it is.
 */
export function downloadFromLink({ url, fileName }: { url: string; fileName: string }): void {
  const absolute = `${window.location.origin}${url}`;
  const tg = (
    window as unknown as {
      Telegram?: { WebApp?: { downloadFile?: (p: { url: string; file_name: string }) => void } };
    }
  ).Telegram?.WebApp;
  if (typeof tg?.downloadFile === 'function') {
    tg.downloadFile({ url: absolute, file_name: fileName });
    return;
  }
  const a = document.createElement('a');
  a.href = absolute;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}
