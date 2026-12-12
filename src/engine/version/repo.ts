import type { Markup } from "../scene/markup";
import { canonicalJson, hashCanonical, sha256Hex } from "./canonical";
import { INITIAL_VERSION, compareVersions, latestVersion, nextVersion, type VersionBump } from "./scheme";

/**
 * The local `.amed` commit store — commit / checkout / diff / tag.
 * (`spec_hard.md` §H2.3–§H2.6.)
 *
 * **Content-addressed, not snapshot-per-commit.** `spec.md` §25 stored every
 * markup's full JSON on every commit; §H2.3 replaces that because on a 21-sheet
 * set with a few thousand markups it is megabytes per commit for a change of
 * one arrow. Here an unchanged markup costs **zero bytes**: its blob is already
 * in the store, and the commit only records that its id points at that hash.
 *
 * Everything below is pure over a {@link VersionStore}. The SQLite lives behind
 * that interface, so the whole model is testable without Tauri, and the SQL has
 * exactly one job: persist what it is given, transactionally.
 *
 * ## Scope — read `spec_hard.md` §H2.1 before extending this
 *
 * This is **local visual version control**: one `.amed`, one user, linear
 * history, offline. It is not the project-revision model in
 * `amalgative_servers` (P6, multi-user, check-out/check-in) — different
 * product, different repo. They share the canonical-JSON + SHA-256 object model
 * *precisely so* a local commit can later publish as a diff-upload rather than a
 * re-upload, and for no other reason. **Local commits are never pushed.**
 *
 * ⚠ No branching, no merge (§H2.7). Linear history plus named tags. Merging
 * divergent markup histories is a CRDT problem and `plan.md` §3.6 says CRDT
 * (P6) supersedes this layer — a merge here would be building the wrong thing
 * twice.
 */

/** The markup-model schema a blob was written under. */
export type SchemaVersion = number;

/**
 * The markup schema this build writes.
 *
 * ⚠ It matches the `schemaVersion: 1` that `App.tsx` stamps on every opened
 * document. It is NOT the `SCHEMA_VERSION` in
 * `amalgative_servers/packages/protocol/src/markup.ts` — that one
 * versions the *wire* schema for the vendored validator (`CLAUDE.md`'s
 * schema-vendoring coupling), and the two move for different reasons. Bumping
 * one does not imply bumping the other, but a change to an invariant markup
 * field means bumping *both*, in two commits in two repos.
 */
export const CURRENT_SCHEMA_VERSION: SchemaVersion = 1;

/** A row in `commits`. Field names are camelCase here, snake_case in SQL. */
export interface Commit {
  /** SHA-256 of the canonical commit body — see {@link commitHash}. */
  hash: string;
  /** The commit this one follows, or `null` for the first. */
  parentHash: string | null;
  /** `vX.YY.ZZZ` — see `./scheme`. */
  version: string;
  message: string;
  author: string;
  /** Epoch ms. Supplied by the caller, never read from the clock in here. */
  timestamp: number;
  /** Content hash of the base PDF at commit time — see {@link checkout}. */
  pdfHash: string;
  /** Markup schema the blobs were written under. */
  schemaVersion: SchemaVersion;
}

/** One markup's place in a commit: which blob its id resolved to. */
export interface CommitEntry {
  markupId: string;
  blobHash: string;
}

/** A content-addressed markup. `hash` is SHA-256 of `json`. */
export interface Blob {
  hash: string;
  json: string;
}

/**
 * Everything the persistence layer must provide. `src-tauri/src/db/version.rs`
 * implements this over SQLite; `MemoryVersionStore` implements it for tests.
 *
 * ⚠ `putCommit` takes the commit, its entries and its new blobs in ONE call
 * on purpose: it is the transaction boundary. Split across three calls, a
 * failure between them leaves `commit_entries` rows pointing at blobs that
 * were never written — a history that looks intact and cannot be checked out.
 */
export interface VersionStore {
  listCommits(): Promise<Commit[]>;
  getCommit(hash: string): Promise<Commit | null>;
  /** Insert a commit, its entries and any blobs not already present — atomically. */
  putCommit(commit: Commit, entries: CommitEntry[], newBlobs: Blob[]): Promise<void>;
  getEntries(commitHash: string): Promise<CommitEntry[]>;
  /** Of `hashes`, the ones already stored. Drives the "costs zero bytes" claim. */
  existingBlobHashes(hashes: string[]): Promise<string[]>;
  getBlobs(hashes: string[]): Promise<Map<string, string>>;
  listTags(): Promise<{ name: string; commitHash: string }[]>;
  putTag(name: string, commitHash: string): Promise<void>;
}

/** What {@link commitMarkups} did. `blobsWritten` is what §H2.6's gate measures. */
export interface CommitResult {
  commit: Commit;
  /** New blob rows actually stored — 1 per changed markup, NOT the markup count. */
  blobsWritten: number;
  /** Markups in the commit (its `commit_entries` row count). */
  entryCount: number;
}

/** §H2.4. `modified` is a `blobHash` inequality, never a geometry comparison. */
export interface VisualDiff {
  added: Markup[];
  deleted: Markup[];
  modified: { before: Markup; after: Markup }[];
}

/** Thrown when a checkout's sheet does not match the live document. */
export class PdfMismatchError extends Error {
  constructor(
    message: string,
    readonly expectedPdfHash: string,
    readonly actualPdfHash: string,
    readonly expectedAt: string,
  ) {
    super(message);
    this.name = "PdfMismatchError";
  }
}

/** Thrown when a blob cannot be read under the running build's schema. */
export class SchemaVersionError extends Error {
  constructor(message: string, readonly blobSchema: SchemaVersion, readonly buildSchema: SchemaVersion) {
    super(message);
    this.name = "SchemaVersionError";
  }
}

/**
 * The canonical body a commit's hash is taken over.
 *
 * ⚠ **The entries are IN the body, and must stay in it.** Hash only the
 * metadata and two commits with the same message, author, version and timestamp
 * collide — so the second `putCommit` hits the `hash` PRIMARY KEY and either
 * fails or is silently swallowed, and the history loses a revision. Including
 * the id→blob map means the hash covers what the commit actually *contains*,
 * which is the property "content-addressed" is supposed to mean.
 */
function commitBody(
  meta: Omit<Commit, "hash">,
  entries: readonly CommitEntry[],
): Record<string, unknown> {
  return {
    ...meta,
    // Sorted so that the same content in a different iteration order is the
    // same commit. `canonicalJson` sorts object keys but never array order.
    entries: [...entries]
      .sort((a, b) => (a.markupId < b.markupId ? -1 : a.markupId > b.markupId ? 1 : 0))
      .map((e) => ({ markupId: e.markupId, blobHash: e.blobHash })),
  };
}

/** SHA-256 of a commit's canonical body. */
export async function commitHash(
  meta: Omit<Commit, "hash">,
  entries: readonly CommitEntry[],
): Promise<string> {
  return hashCanonical(commitBody(meta, entries));
}

/** One logical page's identity, for {@link sheetHash}. */
export interface SheetPage {
  source: string;
  sourceIndex: number;
  rotate: number;
  blank?: { width: number; height: number };
}

/** The content hash of the base PDF bytes alone. */
export async function hashPdf(bytes: Uint8Array): Promise<string> {
  return sha256Hex(bytes);
}

/**
 * The identity of the SHEET the markups were drawn on — what
 * `Commit.pdfHash` stores.
 *
 * ⚠⚠ **This covers the PAGE MODEL as well as the bytes, and it has to.** The
 * first version hashed only `rt.pdfBytes`, which is exactly the guard §H2.3
 * asks for and is BLIND to the one in-app operation that actually puts markups
 * over a different drawing: `ReplacePagesCommand` swaps which source fills a
 * logical page **in the page model** and never touches `rt.pdfBytes`. So
 * Replace Pages left the hash identical, `checkout` saw a match, restored
 * happily, and put every markup over the new content — the precise failure the
 * refusal exists to prevent, through the door it did not watch. Found by
 * reading `pageCommands.ts` while wiring §H2.5's commit offer.
 *
 * ⚠ The FIELD is still called `pdfHash` / `pdf_hash` because that is what
 * `spec_hard.md` §H2.3 names it. The name is now narrower than the value:
 * read it as "the sheet", not "the file".
 *
 * ⚠ Page ORDER is part of the identity, and page `id`s deliberately are not.
 * Reordering pages moves markups onto different drawings just as surely as
 * replacing them; but an id is reassigned by operations that change nothing a
 * markup sits on, and including it would refuse checkouts for no reason.
 */
export async function sheetHash(bytes: Uint8Array, pages: readonly SheetPage[]): Promise<string> {
  return hashCanonical({
    pdf: await hashPdf(bytes),
    pages: pages.map((p) => ({
      source: p.source,
      sourceIndex: p.sourceIndex,
      rotate: p.rotate,
      ...(p.blank ? { blank: { width: p.blank.width, height: p.blank.height } } : {}),
    })),
  });
}

/** The tip of the (linear) history: the commit with the highest version. */
export async function headCommit(store: VersionStore): Promise<Commit | null> {
  const commits = await store.listCommits();
  if (commits.length === 0) return null;
  const tipVersion = latestVersion(commits.map((c) => c.version));
  return commits.find((c) => c.version === tipVersion) ?? null;
}

/** Commits oldest → newest, ordered by version. */
export async function listCommits(store: VersionStore): Promise<Commit[]> {
  const commits = await store.listCommits();
  // ⚠ Sorted HERE, in TypeScript, not with `ORDER BY version` in SQL. SQLite
  // would compare the version strings lexically and put v0.9.001 after
  // v0.10.001 — the string-compare bug from §H2.2, in the one place the type
  // system cannot see it. See `latestVersion`'s comment.
  return [...commits].sort((a, b) => compareVersions(a.version, b.version));
}

export interface CommitOptions {
  markups: readonly Markup[];
  /** Hash of the base PDF right now — {@link hashPdf}. */
  pdfHash: string;
  message: string;
  author: string;
  /** Epoch ms. Injected so a commit is reproducible and testable. */
  timestamp: number;
  /** Defaults to `iteration` (§H2.6). */
  bump?: VersionBump;
  schemaVersion?: SchemaVersion;
}

/**
 * Write a commit. Unchanged markups cost zero bytes.
 *
 * §H2.5: **commits are explicit.** Autosave writes markup deltas continuously
 * and is *not* a commit — auto-committing every autosave tick produces
 * thousands of meaningless `v0.00.NNN` entries that bury the four revisions
 * anyone cares about. Nothing in here is called on a timer; `app.autoCommit`
 * is opt-in and defaults off.
 */
export async function commitMarkups(store: VersionStore, opts: CommitOptions): Promise<CommitResult> {
  const schemaVersion = opts.schemaVersion ?? CURRENT_SCHEMA_VERSION;

  // 1. Content-address every markup.
  const entries: CommitEntry[] = [];
  const byHash = new Map<string, string>(); // hash → canonical json
  for (const m of opts.markups) {
    const json = canonicalJson(m);
    const hash = await sha256Hex(json);
    entries.push({ markupId: m.id, blobHash: hash });
    byHash.set(hash, json);
  }

  // ⚠ Two markups sharing an id would silently collapse to one entry —
  // `commit_entries` is keyed (commit_hash, markup_id) — and the checkout would
  // then restore fewer markups than were committed, with nothing reporting it.
  const ids = new Set(entries.map((e) => e.markupId));
  if (ids.size !== entries.length) {
    const dupes = [...new Set(entries.map((e) => e.markupId).filter((id, i, a) => a.indexOf(id) !== i))];
    throw new Error(
      `Cannot commit: ${dupes.length} markup id(s) appear more than once (${dupes.slice(0, 5).join(", ")}). ` +
        `commit_entries is keyed by (commit, markup id), so the duplicates would be dropped silently.`,
    );
  }

  // 2. Only the blobs the store does not already hold. This is the whole point.
  const present = new Set(await store.existingBlobHashes([...byHash.keys()]));
  const newBlobs: Blob[] = [...byHash.entries()]
    .filter(([hash]) => !present.has(hash))
    .map(([hash, json]) => ({ hash, json }));

  // 3. Version and parent come from the tip.
  const parent = await headCommit(store);
  const version = nextVersion(parent?.version ?? INITIAL_VERSION, opts.bump ?? "iteration");

  const meta: Omit<Commit, "hash"> = {
    parentHash: parent?.hash ?? null,
    version,
    message: opts.message,
    author: opts.author,
    timestamp: opts.timestamp,
    pdfHash: opts.pdfHash,
    schemaVersion,
  };
  const commit: Commit = { ...meta, hash: await commitHash(meta, entries) };

  await store.putCommit(commit, entries, newBlobs);
  return { commit, blobsWritten: newBlobs.length, entryCount: entries.length };
}

export interface CheckoutOptions {
  /** Hash of the base PDF the document is showing NOW. */
  currentPdfHash: string;
  /**
   * Restore anyway despite a sheet mismatch. ⚠ Off by default and it must stay
   * that way — see {@link checkout}.
   */
  force?: boolean;
}

/**
 * The markups recorded in `commitHash`, ready to replace the live scene.
 *
 * ⚠⚠ **`pdfHash` is checked first, and the refusal is the feature.** A slip
 * sheet replaces the base PDF *under* the markups (§378 does exactly this).
 * Restoring a commit's markups onto a different sheet places every one of them
 * over the wrong drawing — geometry that is silently, confidently wrong, which
 * on a construction set is worse than an error. So a mismatch refuses by
 * default and names the sheet it expected. `force` exists because the user may
 * genuinely want the old markups on the new sheet; it must be their decision.
 *
 * ⚠ Schema: a blob from a NEWER build is refused rather than parsed, because
 * parsing it drops the fields this build does not know and the drop is silent
 * — the `markupPatch` failure, persisted.
 */
export async function checkout(
  store: VersionStore,
  commitHashToRestore: string,
  opts: CheckoutOptions,
): Promise<Markup[]> {
  const commit = await store.getCommit(commitHashToRestore);
  if (!commit) throw new Error(`No commit ${commitHashToRestore} in this document's history.`);

  if (commit.pdfHash !== opts.currentPdfHash && !opts.force) {
    // Name where the live sheet DOES belong, when we can — far more use than
    // "they differ", which the user can already see.
    const all = await listCommits(store);
    const matching = all.filter((c) => c.pdfHash === opts.currentPdfHash);
    const here = matching.length
      ? ` The sheet open now matches ${matching[matching.length - 1].version}` +
        (matching.length > 1 ? ` (and ${matching.length - 1} earlier commit(s))` : "") + "."
      : " No commit in this history was made against the sheet open now.";
    throw new PdfMismatchError(
      `Commit ${commit.version} was made against a different base PDF than the one open now, ` +
        `so restoring it would place its markups over the wrong drawing.${here} ` +
        `Re-open the sheet it expects, or restore anyway with force.`,
      commit.pdfHash,
      opts.currentPdfHash,
      commit.version,
    );
  }

  assertReadableSchema(commit.schemaVersion, commit.version);

  const entries = await store.getEntries(commitHashToRestore);
  const blobs = await store.getBlobs(entries.map((e) => e.blobHash));

  const out: Markup[] = [];
  for (const e of entries) {
    const json = blobs.get(e.blobHash);
    // ⚠ Reported, never skipped. A missing blob means the store lost an object
    // the history still references; silently returning fewer markups would look
    // exactly like a commit that genuinely had fewer.
    if (json === undefined) {
      throw new Error(
        `Commit ${commit.version} references blob ${e.blobHash} for markup ${e.markupId}, ` +
          `and it is not in the store. The history is incomplete; nothing was restored.`,
      );
    }
    out.push(JSON.parse(json) as Markup);
  }
  return out;
}

/**
 * Refuse a blob this build cannot read faithfully.
 *
 * ⚠⚠ **There is no migration chain in this tree, and §H2.3's "runs it through
 * the migration chain" describes something that does not exist yet.** Measured,
 * not assumed: nothing in `src/` migrates a markup between schema versions, and
 * only version 1 has ever been written (`App.tsx` stamps `schemaVersion: 1`).
 * So the honest implementation of a chain with zero links is to refuse, by
 * name, in both directions — an older blob this build has no migration FOR is
 * as unreadable as a newer one, and pretending otherwise means loading markups
 * that parse cleanly and mean something slightly different. When the first
 * migration is written, it goes here, and the older-than branch stops refusing.
 */
function assertReadableSchema(blobSchema: SchemaVersion, at: string): void {
  if (blobSchema === CURRENT_SCHEMA_VERSION) return;
  if (blobSchema > CURRENT_SCHEMA_VERSION) {
    throw new SchemaVersionError(
      `Commit ${at} was written under markup schema ${blobSchema}, and this build reads ` +
        `schema ${CURRENT_SCHEMA_VERSION}. Restoring it would silently drop every field this ` +
        `build does not know about. Update the app to open it.`,
      blobSchema,
      CURRENT_SCHEMA_VERSION,
    );
  }
  throw new SchemaVersionError(
    `Commit ${at} was written under markup schema ${blobSchema}, and no migration to schema ` +
      `${CURRENT_SCHEMA_VERSION} exists. Restoring it without one would load markups that parse ` +
      `cleanly and mean something different.`,
    blobSchema,
    CURRENT_SCHEMA_VERSION,
  );
}

/**
 * §H2.4 — the diff, free by construction.
 *
 * "Modified" is a `blobHash` inequality: same id, different content address. No
 * field-by-field geometry comparison, and therefore no float-tolerance question
 * to get wrong — {@link canonicalJson}'s precision rule already answered it,
 * once, for everything.
 */
export async function diffCommits(store: VersionStore, hashA: string, hashB: string): Promise<VisualDiff> {
  for (const h of [hashA, hashB]) {
    if (!(await store.getCommit(h))) throw new Error(`No commit ${h} in this document's history.`);
  }
  const a = new Map((await store.getEntries(hashA)).map((e) => [e.markupId, e.blobHash]));
  const b = new Map((await store.getEntries(hashB)).map((e) => [e.markupId, e.blobHash]));

  const wanted = new Set<string>();
  for (const [id, hash] of a) if (!b.has(id) || b.get(id) !== hash) wanted.add(hash);
  for (const [id, hash] of b) if (!a.has(id) || a.get(id) !== hash) wanted.add(hash);
  const blobs = await store.getBlobs([...wanted]);

  const read = (blobHash: string, id: string): Markup => {
    const json = blobs.get(blobHash);
    if (json === undefined) {
      throw new Error(`Blob ${blobHash} for markup ${id} is missing from the store; the diff is incomplete.`);
    }
    return JSON.parse(json) as Markup;
  };

  const diff: VisualDiff = { added: [], deleted: [], modified: [] };
  for (const [id, hash] of a) {
    const other = b.get(id);
    if (other === undefined) diff.deleted.push(read(hash, id));
    else if (other !== hash) diff.modified.push({ before: read(hash, id), after: read(other, id) });
  }
  for (const [id, hash] of b) if (!a.has(id)) diff.added.push(read(hash, id));
  return diff;
}

/** Name a commit. Tags are the only naming this layer has — there are no branches. */
export async function tagCommit(store: VersionStore, name: string, commitHashToTag: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) throw new Error("A tag needs a name.");
  if (!(await store.getCommit(commitHashToTag))) {
    throw new Error(`No commit ${commitHashToTag} in this document's history.`);
  }
  await store.putTag(trimmed, commitHashToTag);
}

/**
 * An in-memory {@link VersionStore}.
 *
 * Ships in `src/` rather than in a test file because the conductor actions and
 * any headless probe need a store that does not require Tauri, and because a
 * second copy in a test would drift from the interface the SQL implements.
 */
export class MemoryVersionStore implements VersionStore {
  private commits = new Map<string, Commit>();
  private entries = new Map<string, CommitEntry[]>();
  private blobs = new Map<string, string>();
  private tags = new Map<string, string>();

  async listCommits(): Promise<Commit[]> {
    return [...this.commits.values()];
  }
  async getCommit(hash: string): Promise<Commit | null> {
    return this.commits.get(hash) ?? null;
  }
  async putCommit(commit: Commit, entries: CommitEntry[], newBlobs: Blob[]): Promise<void> {
    if (this.commits.has(commit.hash)) {
      throw new Error(`Commit ${commit.hash} already exists (${commit.version}).`);
    }
    // Written blobs first, exactly as the SQL transaction must: an entry may
    // never reference a blob that is not there.
    for (const b of newBlobs) this.blobs.set(b.hash, b.json);
    this.entries.set(commit.hash, [...entries]);
    this.commits.set(commit.hash, commit);
  }
  async getEntries(commitHash: string): Promise<CommitEntry[]> {
    return [...(this.entries.get(commitHash) ?? [])];
  }
  async existingBlobHashes(hashes: string[]): Promise<string[]> {
    return hashes.filter((h) => this.blobs.has(h));
  }
  async getBlobs(hashes: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const h of hashes) {
      const json = this.blobs.get(h);
      if (json !== undefined) out.set(h, json);
    }
    return out;
  }
  async listTags(): Promise<{ name: string; commitHash: string }[]> {
    return [...this.tags.entries()].map(([name, commitHash]) => ({ name, commitHash }));
  }
  async putTag(name: string, commitHash: string): Promise<void> {
    this.tags.set(name, commitHash);
  }

  /** Test/diagnostic helper: how many blob objects the store holds. */
  get blobCount(): number {
    return this.blobs.size;
  }
}
