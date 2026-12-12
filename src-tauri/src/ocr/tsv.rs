//! Tesseract's TSV, parsed into `spec_hard.md` H4b's `OcrPage`.
//!
//! ## THE PROCESS BOUNDARY COSTS NO FIDELITY, AND THAT IS WHY IT IS HERE
//!
//! `docs/OCR_SIDECAR.md` records the decision to ship Tesseract as a sidecar
//! rather than link it. The reason it costs nothing is this file: the CLI's
//! `tsv` output is literally H4c's `OcrWord` columns.
//!
//! ```text
//! level page_num block_num par_num line_num word_num left top width height conf text
//! 5     1        2         1       2        2        93   259 54    13     96.39 revision
//! ```
//!
//! It was the LIBRARY route that would have needed the iterator API.
//!
//! ## THREE THINGS THE PARSE HAS TO GET RIGHT
//!
//! 1. **Only `level 5` is a word.** Levels 1-4 are the page, blocks,
//!    paragraphs and lines, and they carry `conf = -1` and empty text. A parser
//!    that took every row would offer a caller a word with no characters at the
//!    size of the whole sheet.
//! 2. **A line is `(block, par, line)`, not `line_num` alone.** `line_num`
//!    restarts inside every paragraph, so keying on it welds the first line of
//!    every paragraph on the page into one.
//! 3. **`text` is the LAST column and may contain anything**, including
//!    whitespace Tesseract did not strip. Split with a limit, never by
//!    collecting every tab-separated field.
//!
//! Nothing is dropped here. A blank word and a 7%-confidence comma are both
//! returned, because the policy that discards them belongs to the layer that
//! knows what it is for - `src/engine/ocr/textLayer.ts` counts each reason
//! separately, and a parser that had already thrown them away would make those
//! counts a fiction.

use serde::Serialize;

/// A rectangle in IMAGE PIXELS, y-down from the top-left.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct OcrRect {
    pub left: i64,
    pub top: i64,
    pub width: i64,
    pub height: i64,
}

impl OcrRect {
    /// The smallest rectangle containing both.
    fn union(self, o: OcrRect) -> OcrRect {
        let l = self.left.min(o.left);
        let t = self.top.min(o.top);
        let r = (self.left + self.width).max(o.left + o.width);
        let b = (self.top + self.height).max(o.top + o.height);
        OcrRect { left: l, top: t, width: r - l, height: b - t }
    }
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrWord {
    pub text: String,
    /// 0..100 as Tesseract reports it. Structural rows carry -1 and are not words.
    pub confidence: f32,
    pub bounds: OcrRect,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrLine {
    pub words: Vec<OcrWord>,
    /// The union of the line's words, NOT the level-4 row.
    ///
    /// Only level-5 rows are kept, so a bound read from a level-4 row would
    /// describe a set of words this struct does not contain - and on a line
    /// where Tesseract dropped a word, the two disagree.
    pub bounds: OcrRect,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ImageDimensions {
    pub width: i64,
    pub height: i64,
}

/// One page's recognition result - H4b's shape, field for field.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct OcrPage {
    pub lines: Vec<OcrLine>,
    pub language: String,
    pub image_dimensions: ImageDimensions,
    /// Render DPI - the px-to-pt divisor on the TypeScript side. 300 default.
    pub dpi: u32,
    pub page_rotation: u16,
}

/// Tesseract 5's TSV header, in full and in order.
const COLUMNS: [&str; 12] = [
    "level", "page_num", "block_num", "par_num", "line_num", "word_num",
    "left", "top", "width", "height", "conf", "text",
];

/// The level Tesseract uses for a word. Everything else is structure.
const WORD_LEVEL: &str = "5";

/// The level Tesseract uses for the page as a whole - it carries the image size.
const PAGE_LEVEL: &str = "1";

/// Parse `tesseract <img> - tsv` into a page.
///
/// `language` and `dpi` are carried through rather than inferred: the CLI does
/// not report either in the TSV, and guessing a DPI is how a layer ends up at
/// twice its distance from the origin on a 150-DPI scan.
pub fn parse_tsv(tsv: &str, language: &str, dpi: u32, page_rotation: u16) -> Result<OcrPage, String> {
    let mut rows = tsv.lines();
    let header = rows.next().ok_or_else(|| "the TSV is empty".to_string())?;
    // The header is a fixed contract, and checking it is what separates
    // "Tesseract changed its columns" from "every word had a confidence of
    // zero". Without it a reordered column set parses silently into nonsense -
    // every confidence a coordinate, every coordinate a confidence.
    //
    // MATCHED IN FULL, AND THE FIRST VERSION WAS NOT. It checked that the
    // header started with `level page_num block_num` and ended with `text`,
    // which the swapped header in this module's own test does TOO - so the
    // guard passed the one input it exists for. Caught by that test failing.
    //
    // Exact, so an APPENDED column is refused as well as a reordered one:
    // the parse indexes by position with a limit of 12, so a thirteenth column
    // would be swallowed into `text` silently. Refusing loudly is the correct
    // answer to a Tesseract that changed its output.
    if header.split('\t').collect::<Vec<_>>() != COLUMNS {
        return Err(format!(
            "this is not Tesseract TSV - the header reads {:?}",
            header.chars().take(90).collect::<String>()
        ));
    }

    let mut image = ImageDimensions { width: 0, height: 0 };
    // Grouped by (block, par, line) IN ORDER OF FIRST APPEARANCE. A map would
    // return the lines of a sheet in an order nobody can predict, and a caller
    // rendering them for review reads them top to bottom.
    let mut keys: Vec<(u32, u32, u32)> = Vec::new();
    let mut grouped: Vec<Vec<OcrWord>> = Vec::new();

    for row in rows {
        if row.trim().is_empty() {
            continue;
        }
        // 12 columns, and the twelfth is the rest of the line. `text` may hold
        // a tab of its own; splitting without a limit would make it two.
        let f: Vec<&str> = row.splitn(12, '\t').collect();
        if f.len() < 12 {
            continue;
        }
        let rect = || OcrRect {
            left: f[6].parse().unwrap_or(0),
            top: f[7].parse().unwrap_or(0),
            width: f[8].parse().unwrap_or(0),
            height: f[9].parse().unwrap_or(0),
        };
        if f[0] == PAGE_LEVEL {
            let r = rect();
            image = ImageDimensions { width: r.width, height: r.height };
            continue;
        }
        if f[0] != WORD_LEVEL {
            continue;
        }
        let key = (
            f[2].parse::<u32>().unwrap_or(0),
            f[3].parse::<u32>().unwrap_or(0),
            f[4].parse::<u32>().unwrap_or(0),
        );
        let word = OcrWord {
            text: f[11].to_string(),
            confidence: f[10].parse().unwrap_or(-1.0),
            bounds: rect(),
        };
        match keys.iter().position(|k| *k == key) {
            Some(i) => grouped[i].push(word),
            None => {
                keys.push(key);
                grouped.push(vec![word]);
            }
        }
    }

    let lines = grouped
        .into_iter()
        .map(|words| {
            let bounds = words
                .iter()
                .map(|w| w.bounds)
                .reduce(OcrRect::union)
                .unwrap_or_default();
            OcrLine { words, bounds }
        })
        .collect();

    Ok(OcrPage {
        lines,
        language: language.to_string(),
        image_dimensions: image,
        dpi,
        page_rotation,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const HEADER: &str = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext";

    /// Real output from the staged sidecar on `fixtures/BB_TEST_P1.png`,
    /// 2026-09-09, so the parser is pinned to bytes nobody paraphrased.
    const REAL: &str = concat!(
        "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n",
        "1\t1\t0\t0\t0\t0\t0\t0\t833\t1078\t-1\t\n",
        "2\t1\t2\t0\t0\t0\t61\t205\t600\t70\t-1\t\n",
        "5\t1\t2\t1\t1\t1\t652\t205\t6\t14\t7.679691\t,\n",
        "5\t1\t2\t1\t2\t1\t61\t260\t26\t12\t96.897888\ttest\n",
        "5\t1\t2\t1\t2\t2\t93\t259\t54\t13\t96.389771\trevision\n",
        "5\t1\t2\t1\t2\t3\t153\t261\t66\t11\t96.687271\tcomment\n",
        "5\t1\t3\t1\t1\t1\t603\t253\t10\t15\t36.123558\t4)\n",
        "5\t1\t3\t1\t1\t2\t633\t255\t43\t15\t88.768669\tA101\n",
    );

    #[test]
    fn a_real_page_parses_into_lines_of_words() {
        let p = parse_tsv(REAL, "eng", 300, 0).expect("real TSV must parse");
        assert_eq!(p.image_dimensions, ImageDimensions { width: 833, height: 1078 });
        assert_eq!(p.dpi, 300);
        assert_eq!(p.language, "eng");
        // Three lines: (2,1,1), (2,1,2) and (3,1,1).
        assert_eq!(p.lines.len(), 3, "{:?}", p.lines);
        assert_eq!(p.lines[1].words.iter().map(|w| w.text.as_str()).collect::<Vec<_>>(), ["test", "revision", "comment"]);
        assert_eq!(p.lines[2].words[1].text, "A101");
        assert!((p.lines[2].words[1].confidence - 88.768_67).abs() < 0.01);
    }

    /// **`line_num` RESTARTS INSIDE EVERY PARAGRAPH.** Both `(2,1,1)` and
    /// `(3,1,1)` are line 1; keying on `line_num` alone welds them into one and
    /// the layer draws a line of words that were never on the same row.
    #[test]
    fn a_line_is_block_paragraph_and_line_not_line_alone() {
        let p = parse_tsv(REAL, "eng", 300, 0).unwrap();
        let first = &p.lines[0];
        let last = &p.lines[2];
        assert_eq!(first.words.len(), 1, "block 2 line 1 holds only the comma");
        assert_eq!(last.words.len(), 2, "block 3 line 1 is its own line: {:?}", last.words);
        assert!(last.bounds.top > first.bounds.top, "and it is lower on the page");
    }

    /// Levels 1-4 are structure. A parser that took every row would hand the
    /// caller a word with no characters at the size of the whole sheet.
    #[test]
    fn structural_rows_are_not_words() {
        let p = parse_tsv(REAL, "eng", 300, 0).unwrap();
        let words: usize = p.lines.iter().map(|l| l.words.len()).sum();
        assert_eq!(words, 6, "only the six level-5 rows");
        for l in &p.lines {
            for w in &l.words {
                assert!(w.confidence >= 0.0, "a -1 confidence is a structural row: {w:?}");
                assert!(w.bounds.width < 800, "no word is the width of the sheet: {w:?}");
            }
        }
    }

    /// **NOTHING IS DROPPED HERE.** The 7%-confidence comma is returned,
    /// because the policy that discards it lives in `textLayer.ts` and counts
    /// its reason. A parser that had already thrown it away would make that
    /// count a fiction.
    #[test]
    fn a_low_confidence_word_still_arrives() {
        let p = parse_tsv(REAL, "eng", 300, 0).unwrap();
        assert_eq!(p.lines[0].words[0].text, ",");
        assert!(p.lines[0].words[0].confidence < 10.0);
    }

    /// The line's box is the UNION OF ITS WORDS, not the level-4 row. The
    /// fixture's level-2 row claims 600x70 at x=61; the words it covers do not
    /// span that, and a caller drawing the line's box would draw the wrong one.
    #[test]
    fn a_lines_box_is_the_union_of_the_words_it_actually_holds() {
        let p = parse_tsv(REAL, "eng", 300, 0).unwrap();
        let l = &p.lines[1];
        assert_eq!(l.bounds.left, 61);
        assert_eq!(l.bounds.left + l.bounds.width, 219, "153 + 66");
        assert_ne!(l.bounds.width, 600, "not the structural row's width");
    }

    /// **`text` IS THE LAST COLUMN AND MAY CONTAIN A TAB.** Splitting without a
    /// limit turns one word into two fields and drops the second silently.
    #[test]
    fn a_tab_inside_the_text_column_does_not_become_a_new_field() {
        let tsv = format!("{HEADER}\n5\t1\t1\t1\t1\t1\t10\t20\t30\t40\t90\tA\tB\n");
        let p = parse_tsv(&tsv, "eng", 300, 0).unwrap();
        assert_eq!(p.lines[0].words[0].text, "A\tB");
    }

    /// Something that is not Tesseract TSV is REFUSED, not parsed into an
    /// empty page. An empty page and a wrong tool look identical to a caller.
    #[test]
    fn output_that_is_not_tesseract_tsv_is_refused() {
        assert!(parse_tsv("", "eng", 300, 0).is_err());
        assert!(parse_tsv("hello world\n", "eng", 300, 0).is_err());
        // Plain text, which is what a missing `configs/tsv` produces AT EXIT 0.
        assert!(parse_tsv("test revision comment\n4) A101\n", "eng", 300, 0).is_err());
    }

    /// A header whose columns MOVED is refused too, and this test is the
    /// reason the check is an exact match.
    ///
    /// The first version checked `starts_with("level\tpage_num\tblock_num")`
    /// and `ends_with("\ttext")` - both of which this swapped header satisfies,
    /// so the guard passed the single input it exists for. It read as a
    /// reasonable check and could not fail.
    #[test]
    fn a_reordered_header_is_refused_rather_than_misread() {
        let swapped = "level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tconf\tleft\ttop\twidth\theight\ttext";
        assert!(parse_tsv(&format!("{swapped}\n"), "eng", 300, 0).is_err(), "a reorder must be refused");
        // And an APPENDED column: the parse indexes by position, so a
        // thirteenth field would ride into `text` unnoticed.
        let extra = format!("{HEADER}\tconf2");
        assert!(parse_tsv(&format!("{extra}\n"), "eng", 300, 0).is_err(), "an extra column must be refused");
        // THE CONTROL: the real header still passes, or this test would be
        // satisfied by a parser that refuses everything.
        assert!(parse_tsv(&format!("{HEADER}\n"), "eng", 300, 0).is_ok());
    }

    #[test]
    fn a_page_with_no_words_is_an_empty_page_not_an_error() {
        let tsv = format!("{HEADER}\n1\t1\t0\t0\t0\t0\t0\t0\t800\t600\t-1\t\n");
        let p = parse_tsv(&tsv, "eng", 300, 0).unwrap();
        assert!(p.lines.is_empty());
        assert_eq!(p.image_dimensions, ImageDimensions { width: 800, height: 600 });
    }

    /// The rotation and the DPI are CARRIED, never inferred. The CLI reports
    /// neither, and a guessed DPI puts every word at twice its distance from
    /// the origin on a 150-DPI scan.
    #[test]
    fn the_dpi_and_rotation_are_carried_through_untouched() {
        let p = parse_tsv(REAL, "deu", 150, 270).unwrap();
        assert_eq!(p.dpi, 150);
        assert_eq!(p.page_rotation, 270);
        assert_eq!(p.language, "deu");
    }

    /// Lines come back in the order they were read. A HashMap would return a
    /// sheet's lines in an order nobody can predict.
    #[test]
    fn lines_keep_the_order_they_appeared_in() {
        let p = parse_tsv(REAL, "eng", 300, 0).unwrap();
        let tops: Vec<i64> = p.lines.iter().map(|l| l.bounds.top).collect();
        assert_eq!(tops, vec![205, 259, 253]);
    }
}
