use super::incremental::NewObject;
use super::sign::SignOptions;
use super::{PdfError, Result};

/// A raster graphic (wet-ink signature, stamp, or seal) embedded inside a
/// visible signature appearance stream (`/AP /N`).
#[derive(Debug, Clone)]
pub struct AppearanceGraphic {
    pub width: u32,
    pub height: u32,
    /// Raw 8-bit sRGB pixels (`width * height * 3` bytes, top-to-bottom).
    pub rgb: Vec<u8>,
    /// Optional 8-bit alpha mask (`width * height` bytes) for transparent backgrounds.
    pub alpha: Option<Vec<u8>>,
}

/// Visual layout for a visible digital signature widget (`/AP /N`).
#[derive(Debug, Clone)]
pub struct SignAppearance {
    /// Zero-based page index where a new visible signature is placed.
    pub page: usize,
    /// Rectangle in PDF user-space points `[x0, y0, x1, y1]` (Y-up).
    pub rect: [f32; 4],
    pub show_name: bool,
    pub show_date: bool,
    pub show_reason: bool,
    pub show_location: bool,
    pub show_labels: bool,
    pub show_border: bool,
    pub graphic: Option<AppearanceGraphic>,
    /// `"left"` | `"top"` | `"background"` | `"only"`
    pub graphic_layout: String,
}

impl SignAppearance {
    /// Default visible layout used when signing into an existing visible field
    /// without custom appearance settings.
    pub fn default_visible(page: usize, rect: [f32; 4]) -> Self {
        Self {
            page,
            rect,
            show_name: true,
            show_date: true,
            show_reason: true,
            show_location: true,
            show_labels: true,
            show_border: true,
            graphic: None,
            graphic_layout: "left".to_string(),
        }
    }
}

fn format_display_date(pdf_date: &str) -> String {
    let s = pdf_date.strip_prefix("D:").unwrap_or(pdf_date);
    if s.len() >= 14 {
        let yyyy = &s[0..4];
        let mm = &s[4..6];
        let dd = &s[6..8];
        let hh = &s[8..10];
        let min = &s[10..12];
        let sec = &s[12..14];
        return format!("{yyyy}-{mm}-{dd} {hh}:{min}:{sec} UTC");
    }
    pdf_date.to_string()
}

fn fit_rect(src_w: f32, src_h: f32, bx: f32, by: f32, bw: f32, bh: f32) -> (f32, f32, f32, f32) {
    if src_w <= 0.0 || src_h <= 0.0 || bw <= 0.0 || bh <= 0.0 {
        return (bx, by, 0.0, 0.0);
    }
    let scale = (bw / src_w).min(bh / src_h);
    let fw = src_w * scale;
    let fh = src_h * scale;
    (bx + (bw - fw) * 0.5, by + (bh - fh) * 0.5, fw, fh)
}

fn write_winansi_literal(text: &str, out: &mut Vec<u8>) {
    out.push(b'(');
    for ch in text.chars() {
        let byte = if (ch as u32) <= 0xFF { ch as u8 } else { b'?' };
        match byte {
            b'\\' | b'(' | b')' => {
                out.push(b'\\');
                out.push(byte);
            }
            b'\r' | b'\n' => out.push(b' '),
            b => out.push(b),
        }
    }
    out.push(b')');
}

/// Estimate rendered width in PDF points for Helvetica / Helvetica-Bold WinAnsi text.
/// Used identically for font-size fitting and overflow truncation so lines that
/// fit the box are never unnecessarily clipped.
fn text_width_em(text: &str, bold: bool) -> f32 {
    let mut w = 0.0f32;
    for ch in text.chars() {
        w += match ch {
            ' ' | '!' | '\'' | ',' | '.' | ':' | ';' | 'I' | 'i' | 'j' | 'l' | '|' => 0.28,
            '(' | ')' | '[' | ']' | 'f' | 'r' | 't' | '-' | '/' => 0.34,
            '1' | 'J' | 'c' | 'k' | 's' | 'v' | 'x' | 'y' | 'z' => 0.50,
            'M' | 'W' | 'm' | 'w' => 0.83,
            '@' | '%' => 0.92,
            'A'..='Z' => 0.69,
            _ => 0.56,
        };
    }
    if bold { w * 1.07 } else { w }.max(0.5)
}

fn truncate_to_width(text: &str, max_width: f32, font_size: f32, bold: bool) -> String {
    if text_width_em(text, bold) * font_size <= max_width {
        return text.to_string();
    }
    let ellipsis = "...";
    let ell_w = text_width_em(ellipsis, bold) * font_size;
    if max_width <= ell_w {
        return text.chars().take(1).collect();
    }
    let mut out = String::new();
    for ch in text.chars() {
        let next_w = (text_width_em(&out, bold) + text_width_em(&ch.to_string(), bold)) * font_size + ell_w;
        if next_w > max_width {
            break;
        }
        out.push(ch);
    }
    if out.is_empty() {
        return text.chars().take(1).collect();
    }
    out.push_str(ellipsis);
    out
}

pub(super) fn build_appearance_objects<F: FnMut() -> u32>(
    w: f32,
    h: f32,
    page_rot: i64,
    opts: &SignOptions,
    app: &SignAppearance,
    alloc: &mut F,
) -> Result<(u32, Vec<NewObject>)> {
    let rot = ((page_rot % 360) + 360) % 360;
    let ((vis_w, vis_h), matrix_entry) = match rot {
        90 => ((h, w), format!(" /Matrix [0 1 -1 0 {w:.3} 0]")),
        180 => ((w, h), format!(" /Matrix [-1 0 0 -1 {w:.3} {h:.3}]")),
        270 => ((h, w), format!(" /Matrix [0 -1 1 0 0 {h:.3}]")),
        _ => ((w, h), String::new()),
    };

    let mut objs = Vec::new();
    let mut img_id: Option<u32> = None;

    if let Some(ref g) = app.graphic {
        if g.width > 0 && g.height > 0 {
            let px_count = (g.width as usize) * (g.height as usize);
            if g.rgb.len() != px_count * 3 {
                return Err(PdfError::Malformed(format!(
                    "appearance graphic RGB buffer length {} does not match {}x{}x3",
                    g.rgb.len(),
                    g.width,
                    g.height
                )));
            }
            let smask_id = if let Some(ref alpha) = g.alpha {
                if alpha.len() != px_count {
                    return Err(PdfError::Malformed(format!(
                        "appearance graphic alpha buffer length {} does not match {}x{}",
                        alpha.len(),
                        g.width,
                        g.height
                    )));
                }
                let sid = alloc();
                let mut sb = Vec::with_capacity(alpha.len() + 160);
                sb.extend_from_slice(
                    format!(
                        "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length {} >>\nstream\n",
                        g.width,
                        g.height,
                        alpha.len()
                    )
                    .as_bytes(),
                );
                sb.extend_from_slice(alpha);
                sb.extend_from_slice(b"\nendstream");
                objs.push(NewObject { id: sid, gen: 0, body: sb });
                Some(sid)
            } else {
                None
            };

            let iid = alloc();
            let smask_entry = smask_id
                .map(|sid| format!(" /SMask {sid} 0 R"))
                .unwrap_or_default();
            let mut ib = Vec::with_capacity(g.rgb.len() + 200);
            ib.extend_from_slice(
                format!(
                    "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8{smask_entry} /Length {} >>\nstream\n",
                    g.width,
                    g.height,
                    g.rgb.len()
                )
                .as_bytes(),
            );
            ib.extend_from_slice(&g.rgb);
            ib.extend_from_slice(b"\nendstream");
            objs.push(NewObject { id: iid, gen: 0, body: ib });
            img_id = Some(iid);
        }
    }

    let mut lines: Vec<(bool, String)> = Vec::new();
    if app.show_name && !opts.name.trim().is_empty() {
        lines.push((true, opts.name.trim().to_string()));
    }
    if app.show_date && !opts.signed_at.trim().is_empty() {
        let d = format_display_date(opts.signed_at.trim());
        lines.push((false, if app.show_labels { format!("Date: {d}") } else { d }));
    }
    if app.show_reason && !opts.reason.trim().is_empty() {
        let r = opts.reason.trim();
        lines.push((false, if app.show_labels { format!("Reason: {r}") } else { r.to_string() }));
    }
    if app.show_location && !opts.location.trim().is_empty() {
        let l = opts.location.trim();
        lines.push((false, if app.show_labels { format!("Location: {l}") } else { l.to_string() }));
    }

    let pad = (vis_w.min(vis_h) * 0.06).clamp(2.5, 8.0);
    let ix = pad;
    let iy = pad;
    let iw = (vis_w - 2.0 * pad).max(4.0);
    let ih = (vis_h - 2.0 * pad).max(4.0);

    let has_img = img_id.is_some();
    let is_watermark = has_img && app.graphic_layout == "background";
    let show_text = !(app.graphic_layout == "only" && has_img) && !lines.is_empty();
    let (img_box, text_box) = match (has_img, show_text, app.graphic_layout.as_str()) {
        (true, false, _) => (Some((ix, iy, iw, ih)), None),
        (true, true, "only") => (Some((ix, iy, iw, ih)), None),
        (true, true, "background") => (Some((ix, iy, iw, ih)), Some((ix, iy, iw, ih))),
        (true, true, "top") => {
            let gh = ih * 0.50;
            let gap = (ih * 0.06).max(2.0);
            let th = (ih - gh - gap).max(4.0);
            (Some((ix, iy + th + gap, iw, gh)), Some((ix, iy, iw, th)))
        }
        (true, true, _) => {
            let gw = iw * 0.42;
            let gap = (iw * 0.04).max(3.0);
            let tw = (iw - gw - gap).max(10.0);
            (Some((ix, iy, gw, ih)), Some((ix + gw + gap, iy, tw, ih)))
        }
        (false, true, _) => (None, Some((ix, iy, iw, ih))),
        (false, false, _) => (None, None),
    };

    let mut content: Vec<u8> = Vec::with_capacity(512);
    content.extend_from_slice(b"q\n");

    if app.show_border {
        let bw = (vis_w - 0.75).max(1.0);
        let bh = (vis_h - 0.75).max(1.0);
        content.extend_from_slice(
            format!("0.22 0.34 0.50 RG 0.75 w 0.375 0.375 {bw:.3} {bh:.3} re S\n").as_bytes(),
        );
    }

    if let (Some((gx, gy, gw, gh)), Some(g)) = (img_box, app.graphic.as_ref()) {
        let (dx, dy, dw, dh) = fit_rect(g.width as f32, g.height as f32, gx, gy, gw, gh);
        if dw > 0.5 && dh > 0.5 {
            let gs_op = if is_watermark { "/GS1 gs " } else { "" };
            content.extend_from_slice(
                format!("q {gs_op}{dw:.3} 0 0 {dh:.3} {dx:.3} {dy:.3} cm /Im1 Do Q\n").as_bytes(),
            );
        }
    }

    if let Some((tx, ty, tw, th)) = text_box {
        let n_lines = lines.len() as f32;
        let max_em = lines
            .iter()
            .map(|(is_bold, s)| {
                let scale = if *is_bold { 1.12 } else { 1.0 };
                text_width_em(s, *is_bold) * scale
            })
            .fold(1.0f32, f32::max);
        let by_h = th / (n_lines * 1.28);
        let by_w = (tw * 0.96) / max_em;
        let base_fs = by_h.min(by_w).clamp(5.0, 11.5);
        let line_h = base_fs * 1.24;
        let total_h = line_h * n_lines;
        let start_y = ty + ((th - total_h).max(0.0) * 0.5) + total_h - base_fs;

        content.extend_from_slice(b"BT\n0.10 0.14 0.20 rg\n");
        for (idx, (is_bold, line)) in lines.iter().enumerate() {
            let fs = if *is_bold { (base_fs * 1.12).min(13.0) } else { base_fs };
            let font = if *is_bold { "F2" } else { "F1" };
            let y = (start_y - (idx as f32) * line_h).max(ty + 1.0);
            let shown = truncate_to_width(line, tw, fs, *is_bold);
            content.extend_from_slice(format!("/{font} {fs:.2} Tf 1 0 0 1 {tx:.2} {y:.2} Tm ").as_bytes());
            write_winansi_literal(&shown, &mut content);
            content.extend_from_slice(b" Tj\n");
        }
        content.extend_from_slice(b"ET\n");
    }

    content.extend_from_slice(b"Q\n");

    let xobj_res = match img_id {
        Some(iid) => format!(" /XObject << /Im1 {iid} 0 R >>"),
        None => String::new(),
    };
    let gs_res = if is_watermark {
        " /ExtGState << /GS1 << /Type /ExtGState /ca 0.25 /CA 0.25 >> >>"
    } else {
        ""
    };
    let ap_id = alloc();
    let mut ap_body = Vec::with_capacity(content.len() + 420);
    ap_body.extend_from_slice(
        format!(
            "<< /Type /XObject /Subtype /Form /FormType 1 /BBox [0 0 {vis_w:.3} {vis_h:.3}]{matrix_entry} /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >> /F2 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >> >>{xobj_res}{gs_res} >> /Length {} >>\nstream\n",
            content.len()
        )
        .as_bytes(),
    );
    ap_body.extend_from_slice(&content);
    ap_body.extend_from_slice(b"\nendstream");
    objs.push(NewObject { id: ap_id, gen: 0, body: ap_body });

    Ok((ap_id, objs))
}
