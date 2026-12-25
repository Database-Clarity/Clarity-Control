/* global document, location, addEventListener, removeEventListener, window */
// Runs in the page before the app (vite.config.ts writes it into both index.html files), so that a
// file that fails to load never leaves an empty page. The first failure loads the page again, once
// until a start has worked. The second one shows a sentence and a Reload button. Errors only:
// a slow start is never cut off.
{
  const key = 'clarity-start-reloaded';
  let leaving = false;
  // Leaving the page stops its files too, and some browsers then report them as failed.
  let left = false;
  const leave = () => (left = true);
  addEventListener('beforeunload', leave);
  // `reload` looks through the files the page asked for; browsers list only the first 250.
  performance.setResourceTimingBufferSize?.(3000);

  /**
   * Hosts let the browser keep an answer for a year, also a "missing" one, and a reload would only
   * read it again. So the files with a bad answer are asked for once more, past the browser's
   * cache. That gets three seconds.
   */
  const reload = () => {
    leaving = true;
    const urls = [...document.querySelectorAll('link')]
      .map((link) => link.href)
      .concat(performance.getEntriesByType('resource').map((entry) => entry.name))
      .filter((url) => url.startsWith(location.origin) && /\/assets\/[^?]+\.(js|css)$/.test(url));
    const asked = [...new Set(urls)].map((url) =>
      fetch(url)
        .then((kept) => kept.ok || fetch(url, { cache: 'reload' }).then((file) => file.blob()))
        .catch(() => {}),
    );
    const limit = new Promise((done) => setTimeout(done, 3000));
    return Promise.race([Promise.all(asked), limit]).then(() => location.reload());
  };

  /** Once until a start has worked; never when that could not be remembered: it would go on for ever. */
  const reloadOnce = () => {
    try {
      if (left || sessionStorage.getItem(key)) return false;
      sessionStorage.setItem(key, '1');
    } catch {
      return false;
    }
    void reload();
    return true;
  };

  const failed = () => {
    const root = document.getElementById('root');
    if (leaving || root.firstChild || reloadOnce()) return;
    // The colours of ui/tokens.scss, which may not have loaded.
    root.innerHTML = `<style>
.start-failed{position:fixed;inset:0;display:grid;place-content:center;justify-items:center;gap:12px;padding:16px;font:16px Arial,Helvetica,sans-serif;text-align:center;color:#e6edf3;color:light-dark(#0f151b,#e6edf3);background:#16181c;background:light-dark(#d7e1ea,#16181c)}
.start-failed p{margin:0}
.start-failed button{min-height:44px;padding:0 16px;font:inherit;color:inherit;background:#2b2f35;background:light-dark(#f6f9fc,#2b2f35);border:1px solid #6c7480;border-color:light-dark(#4a6379,#6c7480);border-radius:4px;cursor:pointer}
</style><div class="start-failed"><p role="alert">The site could not be loaded.</p><button type="button">Reload</button></div>`;
    root.querySelector('button').onclick = reload;
  };

  /** Forgets the reload, but only when the page's own styles have loaded or failed too. */
  const worked = () => {
    removeEventListener('beforeunload', leave);
    if (document.readyState !== 'complete') return addEventListener('load', worked);
    if (leaving) return;
    try {
      sessionStorage.removeItem(key);
    } catch {
      /* Then nothing was remembered. */
    }
  };

  // The files that index.html itself names. bootstrap.ts reports the ones it imports.
  addEventListener(
    'error',
    ({ target }) => {
      if (target.type === 'module') failed();
      // Vite adds the styles of later pages with their whole address. Without its styles a page
      // still works, so there is no message.
      else if (
        target.rel === 'stylesheet' &&
        target.getAttribute('href').startsWith('./') &&
        !leaving
      )
        reloadOnce();
    },
    true,
  );
  window.clarityStart = { failed, worked, reload };
}
