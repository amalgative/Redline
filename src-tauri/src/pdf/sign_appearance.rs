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
    pub show_dn: bool,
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
            show_dn: true,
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
        let tz_raw = &s[14..];
        let tz = if tz_raw.is_empty() || tz_raw.starts_with('Z') || tz_raw.starts_with("+00'00") || tz_raw.starts_with("-00'00") {
            "+00'00'".to_string()
        } else {
            let cleaned: String = tz_raw.chars().filter(|c| *c != '\'').collect();
            if cleaned.len() >= 5 && (cleaned.starts_with('+') || cleaned.starts_with('-')) {
                format!("{}'{}'", &cleaned[0..3], &cleaned[3..5])
            } else {
                "+00'00'".to_string()
            }
        };
        return format!("{yyyy}.{mm}.{dd} {hh}:{min}:{sec}{tz}");
    }
    pdf_date.to_string()
}

fn split_display_name_lines(name: &str) -> Vec<String> {
    let trimmed = name.trim();
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    if words.len() <= 1 || trimmed.len() <= 16 {
        return vec![trimmed.to_string()];
    }
    let mut best_idx = 1;
    let mut best_diff = usize::MAX;
    for i in 1..words.len() {
        let a_len: usize = words[..i].iter().map(|w| w.len()).sum::<usize>() + i.saturating_sub(1);
        let b_len: usize = words[i..].iter().map(|w| w.len()).sum::<usize>() + (words.len() - i).saturating_sub(1);
        let diff = a_len.abs_diff(b_len);
        if diff < best_diff {
            best_diff = diff;
            best_idx = i;
        }
    }
    vec![words[..best_idx].join(" "), words[best_idx..].join(" ")]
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

fn wrap_text_to_width(text: &str, max_width: f32, font_size: f32, bold: bool) -> Vec<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if text_width_em(trimmed, bold) * font_size <= max_width {
        return vec![trimmed.to_string()];
    }
    let mut out = Vec::new();
    let mut cur = String::new();
    for word in trimmed.split_whitespace() {
        if cur.is_empty() {
            if text_width_em(word, bold) * font_size <= max_width {
                cur.push_str(word);
            } else {
                let mut chunk = String::new();
                for ch in word.chars() {
                    let test = format!("{chunk}{ch}");
                    if !chunk.is_empty() && text_width_em(&test, bold) * font_size > max_width {
                        out.push(chunk);
                        chunk = ch.to_string();
                    } else {
                        chunk.push(ch);
                    }
                }
                cur = chunk;
            }
            continue;
        }
        let candidate = format!("{cur} {word}");
        if text_width_em(&candidate, bold) * font_size <= max_width {
            cur = candidate;
        } else {
            out.push(cur);
            if text_width_em(word, bold) * font_size <= max_width {
                cur = word.to_string();
            } else {
                let mut chunk = String::new();
                for ch in word.chars() {
                    let test = format!("{chunk}{ch}");
                    if !chunk.is_empty() && text_width_em(&test, bold) * font_size > max_width {
                        out.push(chunk);
                        chunk = ch.to_string();
                    } else {
                        chunk.push(ch);
                    }
                }
                cur = chunk;
            }
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn fit_wrapped_lines(
    lines: &[(bool, String)],
    box_w: f32,
    box_h: f32,
) -> (f32, f32, Vec<(bool, String)>) {
    let max_fs = 11.5f32;
    let min_fs = 4.5f32;
    if lines.is_empty() || box_w <= 2.0 || box_h <= 2.0 {
        return (min_fs, min_fs * 1.24, Vec::new());
    }
    let single_line_floor = min_fs.max(5.5);
    let mut fs = max_fs;
    while fs >= single_line_floor - 0.001 {
        let actual_fs = fs.max(single_line_floor);
        let mut wrapped = Vec::new();
        let mut broke_short_line = false;
        for (is_bold, line) in lines {
            let line_fs = if *is_bold { (actual_fs * 1.08).min(13.0) } else { actual_fs };
            let parts = wrap_text_to_width(line, box_w, line_fs, *is_bold);
            if parts.len() > 1 && !line.starts_with("DN: ") {
                broke_short_line = true;
                break;
            }
            for part in parts {
                wrapped.push((*is_bold, part));
            }
        }
        let line_h = actual_fs * 1.24;
        if !broke_short_line && (wrapped.len() as f32) * line_h <= box_h + 0.5 {
            return (actual_fs, line_h, wrapped);
        }
        fs -= 0.5;
    }

    let mut fs = max_fs;
    while fs >= min_fs - 0.001 {
        let actual_fs = fs.max(min_fs);
        let mut wrapped = Vec::new();
        for (is_bold, line) in lines {
            let line_fs = if *is_bold { (actual_fs * 1.08).min(13.0) } else { actual_fs };
            for part in wrap_text_to_width(line, box_w, line_fs, *is_bold) {
                wrapped.push((*is_bold, part));
            }
        }
        let line_h = actual_fs * 1.24;
        if (wrapped.len() as f32) * line_h <= box_h + 0.5 {
            return (actual_fs, line_h, wrapped);
        }
        fs -= 0.5;
    }

    let line_h = min_fs * 1.24;
    let mut wrapped = Vec::new();
    for (is_bold, line) in lines {
        let line_fs = if *is_bold { (min_fs * 1.08).min(13.0) } else { min_fs };
        for part in wrap_text_to_width(line, box_w, line_fs, *is_bold) {
            wrapped.push((*is_bold, part));
        }
    }
    let max_rows = ((box_h / line_h).floor() as usize).max(1);
    if wrapped.len() <= max_rows {
        return (min_fs, line_h, wrapped);
    }
    wrapped.truncate(max_rows);
    if let Some((is_bold, last)) = wrapped.last_mut() {
        let last_fs = if *is_bold { (min_fs * 1.08).min(13.0) } else { min_fs };
        let with_dots = format!("{}...", last.trim_end_matches('.'));
        *last = truncate_to_width(&with_dots, box_w, last_fs, *is_bold);
    }
    (min_fs, line_h, wrapped)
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

    let mut detail_lines: Vec<(bool, String)> = Vec::new();
    if app.show_dn && !opts.distinguished_name.trim().is_empty() {
        let dn = opts.distinguished_name.trim();
        detail_lines.push((false, if app.show_labels { format!("DN: {dn}") } else { dn.to_string() }));
    }
    if app.show_date && !opts.signed_at.trim().is_empty() {
        let d = format_display_date(opts.signed_at.trim());
        detail_lines.push((false, if app.show_labels { format!("Date: {d}") } else { d }));
    }
    if app.show_reason && !opts.reason.trim().is_empty() {
        let r = opts.reason.trim();
        detail_lines.push((false, if app.show_labels { format!("Reason: {r}") } else { r.to_string() }));
    }
    if app.show_location && !opts.location.trim().is_empty() {
        let l = opts.location.trim();
        detail_lines.push((false, if app.show_labels { format!("Location: {l}") } else { l.to_string() }));
    }

    let signer_name = opts.name.trim();
    let pad = (vis_w.min(vis_h) * 0.06).clamp(2.5, 8.0);
    let ix = pad;
    let iy = pad;
    let iw = (vis_w - 2.0 * pad).max(4.0);
    let ih = (vis_h - 2.0 * pad).max(4.0);

    let has_img = img_id.is_some();
    let is_watermark = has_img && app.graphic_layout == "background";
    let two_col = !has_img && app.show_name && !signer_name.is_empty() && !detail_lines.is_empty() && vis_w >= 90.0;

    let mut lines: Vec<(bool, String)> = Vec::new();
    let (left_name_box, divider_x, img_box, text_box) = if two_col {
        let gap = (iw * 0.045).max(4.0);
        let left_w = (iw * 0.41).max(16.0);
        let right_w = (iw - left_w - gap).max(20.0);
        if app.show_labels {
            lines.push((false, format!("Digitally signed by {signer_name}")));
        }
        lines.extend(detail_lines);
        (
            Some((ix, iy, left_w, ih)),
            Some(ix + left_w + gap * 0.5),
            None,
            Some((ix + left_w + gap, iy, right_w, ih)),
        )
    } else {
        if app.show_name && !signer_name.is_empty() {
            lines.push((true, signer_name.to_string()));
        }
        lines.extend(detail_lines);
        let show_text = !(app.graphic_layout == "only" && has_img) && !lines.is_empty();
        let (ib, tb) = match (has_img, show_text, app.graphic_layout.as_str()) {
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
        (None, None, ib, tb)
    };

    let mut content: Vec<u8> = Vec::with_capacity(768);
    content.extend_from_slice(b"q\n");

    // Subtle Amalgative Redline vector AR emblem watermark unless user chose a background graphic
    if !is_watermark {
        let wm_size = (vis_w * 0.85).min(vis_h * 0.85);
        let s = wm_size / 100.0;
        let tx = (vis_w - wm_size) * 0.5;
        let ty = (vis_h - wm_size) * 0.5;
        content.extend_from_slice(
            format!(
                "q /GSWm gs {s:.4} 0 0 {s:.4} {:.3} {ty:.3} cm 0.937 0.267 0.267 rg 54 23.5 m 66 23.5 l 66 76.5 l 54 76.5 l h 66 76.5 m 78 76.5 l 87 76.5 94.25 69.2 94.25 60.25 c 94.25 51.3 87 44 78 44 c 66 44 l h 66 64.5 m 78 64.5 l 80.3 64.5 82.25 62.6 82.25 60.25 c 82.25 57.9 80.3 56 78 56 c 66 56 l h f* 65.32 48 m 77.32 48 l 94 23.5 l 82 23.5 l h f Q\n",
                tx - 6.0 * s
            )
            .as_bytes(),
        );
        content.extend_from_slice(
            format!(
                "q /GSWm gs {s:.4} 0 0 {s:.4} {:.3} {ty:.3} cm 0.278 0.333 0.412 rg 6 23.5 m 54 76.5 l 54 23.5 l 42 23.5 l 42 45.4 l 22.2 23.5 l h f Q\n",
                tx + 6.0 * s
            )
            .as_bytes(),
        );
    }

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

    if let Some((lx, ly, lw, lh)) = left_name_box {
        let name_lines = split_display_name_lines(signer_name);
        let n_lines = name_lines.len() as f32;
        let max_em = name_lines
            .iter()
            .map(|s| text_width_em(s, true))
            .fold(1.0f32, f32::max);
        let fs = (lh / (n_lines * 1.35)).min((lw * 0.96) / max_em).clamp(7.0, 16.0);
        let line_h = fs * 1.22;
        let total_h = line_h * n_lines;
        let start_y = ly + ((lh - total_h).max(0.0) * 0.5) + total_h - fs;
        content.extend_from_slice(b"BT\n0.07 0.09 0.15 rg\n");
        for (idx, line) in name_lines.iter().enumerate() {
            let y = (start_y - (idx as f32) * line_h).max(ly + 1.0);
            let shown = truncate_to_width(line, lw, fs, true);
            content.extend_from_slice(format!("/F2 {fs:.2} Tf 1 0 0 1 {lx:.2} {y:.2} Tm ").as_bytes());
            write_winansi_literal(&shown, &mut content);
            content.extend_from_slice(b" Tj\n");
        }
        content.extend_from_slice(b"ET\n");
    }

    if let (Some(dx), Some((_, ty, _, th))) = (divider_x, text_box) {
        content.extend_from_slice(
            format!("q 0.80 0.84 0.88 RG 0.6 w {dx:.2} {:.2} m {dx:.2} {:.2} l S Q\n", ty + 2.0, ty + th - 2.0)
                .as_bytes(),
        );
    }

    if let Some((tx, ty, tw, th)) = text_box {
        let (base_fs, line_h, fitted_lines) = fit_wrapped_lines(&lines, tw * 0.96, th);
        let n_lines = fitted_lines.len().max(1) as f32;
        let total_h = line_h * n_lines;
        let start_y = ty + ((th - total_h).max(0.0) * 0.5) + total_h - base_fs;

        content.extend_from_slice(b"BT\n0.10 0.14 0.20 rg\n");
        for (idx, (is_bold, line)) in fitted_lines.iter().enumerate() {
            let fs = if *is_bold { (base_fs * 1.08).min(13.0) } else { base_fs };
            let font = if *is_bold { "F2" } else { "F1" };
            let y = (start_y - (idx as f32) * line_h).max(ty + 1.0);
            content.extend_from_slice(format!("/{font} {fs:.2} Tf 1 0 0 1 {tx:.2} {y:.2} Tm ").as_bytes());
            write_winansi_literal(line, &mut content);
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
        " /ExtGState << /GSWm << /Type /ExtGState /ca 0.14 /CA 0.14 >> >>"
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
