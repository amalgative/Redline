import { test } from "node:test";
import assert from "node:assert/strict";
import { entryScriptOf, makeUpdateCheck, newerVersionAvailable } from "./webUpdate.ts";

/* The shape Vite writes, copied from the live redline.amalgative.com index on 2026-09-14. */
const LIVE = `<!doctype html><html lang="en"><head>
    <link rel="icon" type="image/svg+xml" href="/redline.svg" />
    <script type="module" crossorigin src="/assets/index-zHY7UJCv.js"></script>
    <link rel="stylesheet" crossorigin href="/assets/index-_wnm6xOV.css">
  </head><body><div id="root"></div></body></html>`;
const withEntry = (name: string) => LIVE.replace("index-zHY7UJCv.js", name);

test("⚠⚠ the entry script is read from a real built index.html", () => {
  assert.equal(entryScriptOf(LIVE), "/assets/index-zHY7UJCv.js");
});

test("⚠ the dev server's index is NOT a version — its entry is source, not a hashed asset", () => {
  assert.equal(entryScriptOf(`<script type="module" src="/src/main.tsx"></script>`), null);
  assert.equal(entryScriptOf(`<script type="module">import "/@vite/client"</script>`), null);
  assert.equal(entryScriptOf("<html>Not Found</html>"), null);
});

test("⚠⚠⚠ unknown on either side is NO NEWS, never a new version", () => {
  assert.equal(newerVersionAvailable("/assets/index-a.js", "/assets/index-b.js"), true);
  assert.equal(newerVersionAvailable("/assets/index-a.js", "/assets/index-a.js"), false);
  assert.equal(newerVersionAvailable(null, "/assets/index-b.js"), false);
  assert.equal(newerVersionAvailable("/assets/index-a.js", null), false);
});

test("⚠⚠ a deploy is announced; not while showing; not once dismissed; a later deploy is; a failed read announces nothing", async () => {
  let served: string | null = LIVE;
  let showing = false;
  let announced = 0;
  const check = makeUpdateCheck({
    running: "/assets/index-zHY7UJCv.js",
    fetchIndex: async () => {
      if (served === "THROW") throw new Error("offline");
      return served;
    },
    showing: () => showing,
    announce: () => {
      announced++;
      showing = true;
    },
  });
  assert.equal(await check(), null, "same version");
  served = withEntry("index-NEWNEW01.js");
  assert.equal(await check(), "/assets/index-NEWNEW01.js");
  assert.equal(await check(), null, "not re-announced while it is showing");
  showing = false; // ⚠ pushed aside by another notice — NOT dismissed
  assert.equal(await check(), "/assets/index-NEWNEW01.js", "offered again after being pushed aside");
  check.dismiss();
  showing = false;
  assert.equal(await check(), null, "a dismissed version is not offered again");
  served = "THROW";
  assert.equal(await check(), null, "offline is no news");
  served = null;
  assert.equal(await check(), null, "an unreadable index is no news");
  served = withEntry("index-NEWNEW02.js");
  assert.equal(await check(), "/assets/index-NEWNEW02.js", "a later deploy");
  assert.equal(announced, 3);
});
