# Icon sources

Redline's two brand marks, the input to `node tools/generate-icons.mjs`.

| file | sha256 |
|---|---|
| `amalgative-redline.svg` | `2ce1f207772e801d94e54316ee85b5bae197b6d68b86a3bc88fa7041a93a580a` |
| `amalgative-redline-small.svg` | `7c5efda68deac64b6137ac9a9b68cd180d715735d99e262b03061edbe98952af` |

**Copied 2026-10-01 from `amalgative-support` `brand/` at `4d7f62e`**, the repository the
published brand assets come from (`amalgative.com/brand/`). Byte-identical to that commit at
the time of copying.

⚠ **These are a COPY, and a copy can fall behind.** If the brand changes in
`amalgative-support`, nothing here will notice — re-copy, update the hashes above, and re-run
the generator. Kept in this repository anyway so that regenerating Redline's icons does not
depend on a sibling checkout being present.

⛔⛔ **The full mark is used at EVERY size, and `public/redline.svg` (the web favicon) is the
full mark, byte-identical to `amalgative-redline.svg`** — decided 2026-10-01: the monogram at every size, reversing the 2026-09-23 rule that gave 32 px and below the small "A". The small mark
stays here because the generator still reads both; nothing ships it. Shown the regenerated
16/24/32 px frames beside the old ones the same day, the owner accepted them.

⚠ Before this, `public/redline.svg` was an EARLIER revision of the full mark — from before
`amalgative-support@2da07da` (2026-08-26) joined the R's leg to its bowl. Re-copying it closed
that gap as well.
