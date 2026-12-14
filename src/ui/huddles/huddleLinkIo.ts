/**
 * Reading and writing a copy's Huddle links (`engine/huddle/huddleLinks.ts`) in its
 * `.amed` sidecar — the carry-back base (§63.10, H1.8).
 *
 * ⚠ Writes to one sidecar are SERIALISED: a carry-back's do and a quick ⌘Z each write
 * the key, and two read-modify-writes racing would let the older one land last.
 * ⚠ A failed write is REPORTED to the caller, never thrown past it: the markups are
 * already in the scene by then, and the honest consequence of a lost base is only that
 * the next carry-back lists more.
 */

import { amedLoadHuddle, amedSaveHuddle } from "../../ipc/commands";
import { readEmbeddedFiles } from "../../engine/documents/nameTree";
import { MARKUPS_ATTACHMENT, parseMarkupsPayload } from "../../engine/export/pdf/payloadData";
import type { CarryBackSide } from "../../engine/huddle/carryBack";
import { findHuddleLink, parseHuddleLinks, serializeHuddleLinks, withHuddleLink, type HuddleLink } from "../../engine/huddle/huddleLinks";

const chains = new Map<string, Promise<unknown>>();
function serial<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const next = (chains.get(path) ?? Promise.resolve()).catch(() => {}).then(fn);
  chains.set(path, next);
  return next;
}

export async function readHuddleLink(amedPath: string, huddleId: string, docId: string): Promise<HuddleLink | null> {
  return findHuddleLink(parseHuddleLinks(await amedLoadHuddle(amedPath).catch(() => null)), huddleId, docId);
}

/**
 * Set (or, with `null`, remove) the link for one (Huddle, document). Resolves to the link
 * it replaced — what an undo writes back — or rejects with the write's error.
 */
export function writeHuddleLink(amedPath: string, key: { huddleId: string; docId: string }, link: HuddleLink | null): Promise<HuddleLink | null> {
  return serial(amedPath, async () => {
    const links = parseHuddleLinks(await amedLoadHuddle(amedPath).catch(() => null));
    const before = findHuddleLink(links, key.huddleId, key.docId);
    await amedSaveHuddle(amedPath, serializeHuddleLinks(withHuddleLink(links, key, link)));
    return before;
  });
}

/**
 * The markups a PDF CARRIES — what everyone who opens the uploaded bytes starts with, so
 * the agreed state at upload. No payload → an empty side. ⚠ `null` when it cannot be told
 * (encrypted, unreadable): the caller then records NO base, which lists every difference
 * later rather than guessing an empty one that would hide a Huddle deletion.
 */
export async function embeddedSide(bytes: Uint8Array): Promise<CarryBackSide | null> {
  try {
    const files = await readEmbeddedFiles(bytes);
    if (!files) return null;
    const content = files.get(MARKUPS_ATTACHMENT);
    if (!content) return { markups: [], layers: [] };
    const payload = parseMarkupsPayload(JSON.parse(new TextDecoder().decode(content)));
    return payload ? { markups: payload.markups, layers: payload.layers } : null;
  } catch {
    return null;
  }
}
