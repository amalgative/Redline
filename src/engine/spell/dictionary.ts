import { AEC_TERMS } from "./aecTerms";

/**
 * The bundled dictionary — Feature_list.md §358.
 *
 * ⚠⚠ **The word list is loaded by DYNAMIC import and cached.** `generated/
 * wordlist.ts` is ~1 MB; a static import would put it in the main chunk and
 * make every user of the app download a dictionary whether or not they ever
 * run a spell check. `licensing/redlineHost.ts` does the same thing with the
 * ~600 KB notices module and says so in as many words.
 *
 * ⚠ Case is folded on the way IN, once, rather than at every lookup: the list
 * is 107k entries and the check runs over every markup on a sheet.
 */
let cache: Set<string> | null = null;
let loading: Promise<Set<string>> | null = null;

/** Words accepted in addition to the bundled list — the user's own additions. */
let extra: Set<string> = new Set();

export function setUserWords(words: Iterable<string>): void {
  extra = new Set([...words].map((w) => w.toLowerCase()));
}

export async function loadDictionary(): Promise<Set<string>> {
  if (cache) return cache;
  if (!loading) {
    loading = (async () => {
      const { WORDS } = await import("../../generated/wordlist");
      const set = new Set<string>();
      for (const w of WORDS.split("\n")) {
        if (w && !w.startsWith("//")) set.add(w.toLowerCase());
      }
      for (const w of AEC_TERMS) set.add(w);
      cache = set;
      return set;
    })();
  }
  return loading;
}

/**
 * Is this token spelled correctly?
 *
 * ⚠⚠ **A possessive is checked as its stem.** `wall's` is not in any word list,
 * and neither is any other noun's possessive — enumerating them would double
 * the dictionary and still miss one. Without this every possessive on a sheet
 * is a false positive, which is the failure mode that gets the feature turned
 * off. ⚠ The Unicode apostrophe is handled too; see `tokenize.ts`.
 */
export function isWord(token: string, dict: Set<string>): boolean {
  /**
   * ⚠⚠ **The apostrophe is NORMALISED to ASCII before lookup, and it has to
   * be.** `tokenize.ts` deliberately keeps U+2019 so `don’t` survives as one
   * token — but the bundled list spells its contractions with the ASCII
   * quote, so `don’t` missed and **every contraction typed in a real editor
   * was flagged.** The tokenizer was right and the lookup was wrong; the two
   * halves have to agree on the character, and the dictionary decides which.
   */
  const w = token.toLowerCase().replace(/’/g, "'");
  const known = (x: string) => dict.has(x) || extra.has(x);
  if (known(w)) return true;
  const stem = w.replace(/'s$/, "");
  if (stem !== w && known(stem)) return true;
  // A trailing bare apostrophe is the plural possessive — `drawings'`.
  const bare = w.replace(/'$/, "");
  return bare !== w && known(bare);
}
