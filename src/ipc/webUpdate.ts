/**
 * ## A newer web version is on the server — tell the open tab
 *
 * ⚠⚠ The owner, 2026-09-14: browsers kept loading the older version after a new one was uploaded — could they be told? The server already sends
 * `Cache-Control: no-cache` for index.html (`deploy/web/htaccess`), so a NEW
 * navigation revalidates — but a tab that is already open keeps running the code
 * it loaded, for as long as it stays open, and a restored tab can come back from
 * memory. Nothing told it a deploy had happened.
 *
 * What it does: the page asks the server for index.html (never from cache) when
 * the tab comes back into view and every few minutes, reads which hashed entry
 * script it names, and compares that with the one this page is running. Different
 * → a notice with a Reload button that stays up until acted on or dismissed.
 *
 * ⚠ It never reloads by itself: a reload in the middle of drawing is a lost
 * gesture, and the user is the one who knows when their work is saved.
 * ⚠ A DISMISSED version is not offered again; a later deploy is. A version that was
 *   merely pushed aside — another notice took the menu bar's one slot, a save
 *   saying "Saved as a download", say — IS offered again at the next check.
 * ⚠ Desktop never runs this — its code arrives with an installer, not a deploy —
 * and neither does the dev server, whose entry is `src/main.tsx`, not a hash.
 */

/** The hashed entry script an index.html names (`/assets/index-<hash>.js`), or null. */
export function entryScriptOf(html: string): string | null {
  for (const m of html.matchAll(/<script\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\btype=["']module["']/i.test(tag)) continue;
    const src = /\bsrc=["']([^"']+)["']/i.exec(tag)?.[1];
    if (src && /\/assets\/[^/]+\.js$/.test(src)) return src;
  }
  return null;
}

/**
 * Is the served version different from the running one? ⚠ Both must be KNOWN:
 * a failed fetch, an error page or a dev build is "no news", never "new version".
 */
export function newerVersionAvailable(running: string | null, served: string | null): boolean {
  return running !== null && served !== null && running !== served;
}

export const UPDATE_NOTICE = "A new version of Amalgative Redline is available.";

export interface UpdateWatchDeps {
  /** The entry script this page is running. */
  running: string | null;
  /** index.html as the server has it now, or null when it could not be read. */
  fetchIndex: () => Promise<string | null>;
  /** Is the notice showing right now? (Then there is nothing to do.) */
  showing: () => boolean;
  /** Show the notice (with its Reload action). */
  announce: () => void;
}

export interface UpdateCheck {
  /** One check. Returns the served entry when it announced, else null. */
  (): Promise<string | null>;
  /** The user dismissed the notice: do not offer THIS version again. */
  dismiss: () => void;
}

export function makeUpdateCheck(deps: UpdateWatchDeps): UpdateCheck {
  let latest: string | null = null;
  let dismissed: string | null = null;
  const check = (async () => {
    const html = await deps.fetchIndex().catch(() => null);
    const served = html === null ? null : entryScriptOf(html);
    if (!newerVersionAvailable(deps.running, served)) return null;
    latest = served;
    if (served === dismissed || deps.showing()) return null;
    deps.announce();
    return served;
  }) as UpdateCheck;
  check.dismiss = () => {
    dismissed = latest;
  };
  return check;
}

let active: UpdateCheck | null = null;

/** Called when the user dismisses the update notice. */
export function dismissWebUpdate(): void {
  active?.dismiss();
}

const EVERY_MS = 5 * 60 * 1000;

/** Start watching, in a browser tab running a built page. Returns a stop function. */
export function startWebUpdateWatch(showing: () => boolean, announce: () => void): () => void {
  const script = document.querySelector<HTMLScriptElement>('script[type="module"][src]');
  const running = script ? entryScriptOf(script.outerHTML) : null;
  if (running === null) return () => {};
  const check = makeUpdateCheck({
    running,
    fetchIndex: async () => {
      const r = await fetch(new URL("/", window.location.href), { cache: "no-store" });
      return r.ok ? r.text() : null;
    },
    showing,
    announce,
  });
  active = check;
  const onVisible = () => {
    if (document.visibilityState === "visible") void check();
  };
  document.addEventListener("visibilitychange", onVisible);
  window.addEventListener("focus", onVisible);
  const timer = window.setInterval(onVisible, EVERY_MS);
  return () => {
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("focus", onVisible);
    window.clearInterval(timer);
  };
}
