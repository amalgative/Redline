//! The envelope, and the coordinate flip that decides whether a signature block
//! lands on the sheet — `spec_hard.md` §H6b.4.
//!
//! ## ⚠⚠⚠ TWO COORDINATE SYSTEMS, AND ONLY ONE OF THEM IS OURS
//!
//! | | origin | Y |
//! |---|---|---|
//! | **Redline canonical** | the page's **CropBox** corner | **up** |
//! | **DocuSign tab** | the page's **top-left** | **down** |
//!
//! So every tab needs `y' = height - y`, and ⚠⚠ **against the CropBox height,
//! not the MediaBox**. An architectural sheet routinely has them differing —
//! a D-size drawing with a trimmed border is the normal case, not the exotic one
//! — and using the wrong height puts the signature block in the margin, off the
//! plotted area, or off the sheet entirely.
//!
//! ⚠ This is the same class of defect as `pdf/sign.rs`'s `/ByteRange` bracket
//! bug: an off-by-a-transform that every local check accepts and the far end
//! renders wrongly. Nothing we can run locally will notice, because our own
//! renderer never sees the tab.
//!
//! ## ⚠ ONE-BASED PAGES
//!
//! DocuSign numbers document pages from **1**. Redline indexes from **0**
//! everywhere else. The conversion happens here, once, at the boundary — not at
//! each call site, which is how a set ends up with every tab one sheet early.

use super::{DsError, Result};

/// A page's box, in PDF points.
///
/// ⚠ Carries the CropBox ORIGIN as well as its size. A CropBox that does not
/// start at (0,0) — common on a trimmed sheet — shifts every tab, and a struct
/// holding only width and height cannot express that.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PageBox {
    pub x0: f64,
    pub y0: f64,
    pub width: f64,
    pub height: f64,
}

/// Where a signature goes, in Redline's canonical space.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TabAt {
    /// 0-based, as everywhere else in this app.
    pub page_index: usize,
    /// Canonical points, Y-**up**, origin at the CropBox corner.
    pub x: f64,
    pub y: f64,
}

/// A tab as DocuSign wants it: 1-based page, Y-**down** from the top-left.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct SignHereTab {
    #[serde(rename = "documentId")]
    pub document_id: String,
    #[serde(rename = "pageNumber")]
    pub page_number: String,
    #[serde(rename = "xPosition")]
    pub x_position: String,
    #[serde(rename = "yPosition")]
    pub y_position: String,
}

/// Convert one tab into DocuSign's frame.
///
/// ⚠⚠ `page` MUST be that page's CropBox. Passing the MediaBox compiles, runs,
/// produces a plausible number, and puts the block in the wrong place — which is
/// precisely why this takes a `PageBox` rather than a bare height.
pub fn to_docusign(at: TabAt, page: PageBox, document_id: &str) -> Result<SignHereTab> {
    if !(page.width > 0.0 && page.height > 0.0) {
        return Err(DsError::Malformed(format!(
            "page {} has no usable box ({}×{})",
            at.page_index + 1,
            page.width,
            page.height
        )));
    }
    // ⚠ Relative to the CropBox corner FIRST, then flipped. Doing it the other
    // way round loses the offset on a trimmed sheet.
    let rel_x = at.x - page.x0;
    let rel_y = at.y - page.y0;
    let flipped = page.height - rel_y;

    /*
     * ⚠⚠ REFUSED rather than clamped. A tab off the sheet is a placement the
     * user did not intend, and clamping it to the edge produces a signature
     * block in the corner of a drawing with nothing to say it moved. §H6b.1's
     * rule — a send is irreversible — makes a quiet correction worse than a
     * refusal.
     */
    if rel_x < 0.0 || rel_y < 0.0 || rel_x > page.width || rel_y > page.height {
        return Err(DsError::Malformed(format!(
            "a signature tab on page {} is outside the sheet ({rel_x:.1}, {rel_y:.1} in a {:.1}×{:.1} page)",
            at.page_index + 1,
            page.width,
            page.height
        )));
    }

    Ok(SignHereTab {
        document_id: document_id.to_string(),
        // ⚠ 1-based, converted once, here.
        page_number: (at.page_index + 1).to_string(),
        // ⚠ Strings. DocuSign's API takes these as strings, and sending numbers
        // is accepted by some endpoints and rejected by others.
        x_position: format!("{:.0}", rel_x),
        y_position: format!("{:.0}", flipped),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// US Letter, untrimmed.
    const LETTER: PageBox = PageBox { x0: 0.0, y0: 0.0, width: 612.0, height: 792.0 };

    #[test]
    fn the_y_axis_is_flipped_and_the_page_is_one_based() {
        let t = to_docusign(TabAt { page_index: 0, x: 100.0, y: 700.0 }, LETTER, "1").unwrap();
        assert_eq!(t.page_number, "1", "DocuSign counts pages from 1");
        assert_eq!(t.x_position, "100", "X is not flipped");
        assert_eq!(t.y_position, "92", "792 - 700");
    }

    #[test]
    fn the_second_page_is_page_two_not_page_one() {
        // ⚠ Off-by-one here puts every tab in a set one sheet early, and every
        // sheet still has a signature block, so it looks fine at a glance.
        let t = to_docusign(TabAt { page_index: 1, x: 0.0, y: 792.0 }, LETTER, "1").unwrap();
        assert_eq!(t.page_number, "2");
    }

    /**
     * ⚠⚠⚠ **THE ONE THAT MATTERS: A TRIMMED SHEET.** An architectural drawing
     * routinely has a CropBox that does not start at the MediaBox origin, and
     * this is the case a synthetic Letter page cannot catch.
     *
     * CropBox origin (36, 36), 720×1008. A tab the user placed at canonical
     * (36, 1044) is the CropBox's TOP-LEFT corner — so it must come out at
     * (0, 0) in DocuSign's frame. Using the MediaBox height, or forgetting the
     * origin, gives a number that is the right shape and the wrong place.
     */
    #[test]
    fn a_cropbox_that_does_not_start_at_the_origin_is_honoured() {
        let trimmed = PageBox { x0: 36.0, y0: 36.0, width: 720.0, height: 1008.0 };
        let top_left = to_docusign(TabAt { page_index: 0, x: 36.0, y: 1044.0 }, trimmed, "1").unwrap();
        assert_eq!((top_left.x_position.as_str(), top_left.y_position.as_str()), ("0", "0"));

        let bottom_left = to_docusign(TabAt { page_index: 0, x: 36.0, y: 36.0 }, trimmed, "1").unwrap();
        assert_eq!((bottom_left.x_position.as_str(), bottom_left.y_position.as_str()), ("0", "1008"));
    }

    /// ⚠ The failure the test above is guarding against, written out so the two
    /// are visibly different numbers rather than a claim that they are.
    #[test]
    fn ignoring_the_cropbox_origin_would_give_a_different_answer() {
        let trimmed = PageBox { x0: 36.0, y0: 36.0, width: 720.0, height: 1008.0 };
        let right = to_docusign(TabAt { page_index: 0, x: 36.0, y: 1044.0 }, trimmed, "1").unwrap();
        let naive_y = format!("{:.0}", trimmed.height - 1044.0); // origin ignored
        assert_ne!(right.y_position, naive_y, "the origin has to move the tab, or this test proves nothing");
    }

    /**
     * ⚠⚠ REFUSED, NOT CLAMPED. A tab off the sheet is a placement nobody
     * intended; clamping puts a signature block in the corner of a drawing with
     * nothing saying it moved, and §H6b.1's rule is that a send cannot be taken
     * back.
     */
    #[test]
    fn a_tab_off_the_sheet_is_refused_and_says_where() {
        for bad in [
            TabAt { page_index: 0, x: -1.0, y: 100.0 },
            TabAt { page_index: 0, x: 100.0, y: -1.0 },
            TabAt { page_index: 0, x: 613.0, y: 100.0 },
            TabAt { page_index: 2, x: 100.0, y: 793.0 },
        ] {
            match to_docusign(bad, LETTER, "1") {
                Err(DsError::Malformed(why)) => {
                    assert!(why.contains("outside the sheet"), "{why}");
                    // ⚠ Names the PAGE, 1-based, so the user can go and look.
                    assert!(why.contains(&format!("page {}", bad.page_index + 1)), "{why}");
                }
                other => panic!("{bad:?} gave {other:?}"),
            }
        }
    }

    #[test]
    fn a_page_with_no_box_is_refused_rather_than_dividing_by_nothing() {
        let empty = PageBox { x0: 0.0, y0: 0.0, width: 0.0, height: 0.0 };
        assert!(matches!(to_docusign(TabAt { page_index: 0, x: 0.0, y: 0.0 }, empty, "1"), Err(DsError::Malformed(_))));
    }

    /// ⚠ Positions serialise as STRINGS. DocuSign accepts numbers on some
    /// endpoints and rejects them on others, and the rejection names the tab
    /// rather than the type.
    #[test]
    fn the_wire_shape_uses_strings_and_docusigns_own_field_names() {
        let t = to_docusign(TabAt { page_index: 0, x: 10.0, y: 20.0 }, LETTER, "7").unwrap();
        let j = serde_json::to_string(&t).unwrap();
        assert!(j.contains(r#""documentId":"7""#), "{j}");
        assert!(j.contains(r#""pageNumber":"1""#), "{j}");
        assert!(j.contains(r#""xPosition":"10""#), "{j}");
        assert!(j.contains(r#""yPosition":"772""#), "{j}");
    }
}
