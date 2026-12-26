//! Native Rust OCR preprocessing engine (§H4a: skew detection, deskew, despeckle).
//!
//! Mirrors `src/engine/ocr/deskew.ts` and `src/engine/ocr/despeckle.ts` with
//! zero new Cargo dependencies. Web builds (`redline.amalgative.com`) and
//! oversized >16 MP scans stay on the pure-TS Web Worker seamlessly.

use tauri::ipc::{Request, Response};
use crate::raw_ipc;

const MAX_SKEW_DEG: f64 = 15.0;
const SKEW_STEP_DEG: f64 = 0.1;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DespeckleOutput {
    pub data: Vec<u8>,
    pub removed: usize,
    pub pixels_erased: usize,
}

#[inline]
fn lum(d: &[u8], off: usize) -> f64 {
    0.299 * (d[off] as f64) + 0.587 * (d[off + 1] as f64) + 0.114 * (d[off + 2] as f64)
}

pub fn sobel_edges(rgba: &[u8], w: usize, h: usize, relative_threshold: f64) -> Vec<u8> {
    let mut out = vec![0_u8; w * h];
    if w < 3 || h < 3 || rgba.len() < w * h * 4 {
        return out;
    }
    let mut luma = vec![0.0_f64; w * h];
    for i in 0..(w * h) {
        luma[i] = lum(rgba, i * 4);
    }
    let mut mag = vec![0.0_f32; w * h];
    let mut max_mag = 0.0_f32;
    for y in 1..(h - 1) {
        let rm = (y - 1) * w;
        let rc = y * w;
        let rp = (y + 1) * w;
        for x in 1..(w - 1) {
            let gx = -luma[rm + x - 1] - 2.0 * luma[rc + x - 1] - luma[rp + x - 1]
                + luma[rm + x + 1] + 2.0 * luma[rc + x + 1] + luma[rp + x + 1];
            let gy = -luma[rm + x - 1] - 2.0 * luma[rm + x] - luma[rm + x + 1]
                + luma[rp + x - 1] + 2.0 * luma[rp + x] + luma[rp + x + 1];
            let m = gx.hypot(gy) as f32;
            mag[rc + x] = m;
            if m > max_mag {
                max_mag = m;
            }
        }
    }
    if max_mag <= 0.0 {
        return out;
    }
    let cut = (max_mag as f64) * relative_threshold;
    for i in 0..out.len() {
        out[i] = if (mag[i] as f64) >= cut { 1 } else { 0 };
    }
    out
}

pub fn calculate_skew_angle(rgba: &[u8], w: usize, h: usize) -> f64 {
    if w < 8 || h < 8 || rgba.len() < w * h * 4 {
        return 0.0;
    }
    let edges = sobel_edges(rgba, w, h, 0.35);
    let edge_count: usize = edges.iter().map(|&v| v as usize).sum();
    if edge_count == 0 {
        return 0.0;
    }

    let steps = ((2.0 * MAX_SKEW_DEG) / SKEW_STEP_DEG).round() as usize + 1;
    let mut sin_tbl = vec![0.0_f64; steps];
    let mut cos_tbl = vec![0.0_f64; steps];
    for t in 0..steps {
        let deg = 90.0 - MAX_SKEW_DEG + (t as f64) * SKEW_STEP_DEG;
        let rad = deg * std::f64::consts::PI / 180.0;
        sin_tbl[t] = rad.sin();
        cos_tbl[t] = rad.cos();
    }

    let diag = (w as f64).hypot(h as f64).ceil() as isize;
    let rho_offset = diag;
    let rho_count = (2 * diag + 1) as usize;

    let stride = (edge_count / 60_000).max(1);
    let mut pts = Vec::<(f64, f64)>::with_capacity((edge_count / stride) + 1);
    let mut seen = 0_usize;
    for y in 0..h {
        let row = y * w;
        let yf = y as f64;
        for x in 0..w {
            if edges[row + x] == 0 {
                continue;
            }
            if seen % stride == 0 {
                pts.push((x as f64, yf));
            }
            seen += 1;
        }
    }

    let n_threads = if pts.len() >= 1_000 { raw_ipc::thread_count(steps, 32) } else { 1 };
    let score_range = |t_start: usize, t_end: usize| -> (Option<usize>, i64) {
        let mut bins = vec![0_i32; rho_count];
        let mut best_t: Option<usize> = None;
        let mut best_score = -1_i64;
        for t in t_start..t_end {
            bins.fill(0);
            let ct = cos_tbl[t];
            let st = sin_tbl[t];
            for &(xf, yf) in &pts {
                let rho = (xf * ct + yf * st).round() as isize + rho_offset;
                if rho >= 0 && (rho as usize) < rho_count {
                    bins[rho as usize] += 1;
                }
            }
            let mut score = 0_i64;
            for &v in &bins {
                let vi = v as i64;
                score += vi * vi;
            }
            if score > best_score {
                best_score = score;
                best_t = Some(t);
            }
        }
        (best_t, best_score)
    };

    let (best_t, _) = if n_threads <= 1 {
        score_range(0, steps)
    } else {
        let chunk = (steps + n_threads - 1) / n_threads;
        std::thread::scope(|s| {
            let handles: Vec<_> = (0..n_threads)
                .filter_map(|i| {
                    let t0 = i * chunk;
                    if t0 >= steps { return None; }
                    let t1 = (t0 + chunk).min(steps);
                    Some(s.spawn(move || score_range(t0, t1)))
                })
                .collect();
            let mut best: (Option<usize>, i64) = (None, -1);
            for hndl in handles {
                let (cand_t, cand_s) = hndl.join().unwrap_or((None, -1));
                if cand_s > best.1 || (cand_s == best.1 && cand_t.is_some() && best.0.map_or(true, |bt| cand_t.unwrap() < bt)) {
                    best = (cand_t, cand_s);
                }
            }
            best
        })
    };

    match best_t {
        Some(t) => ((-MAX_SKEW_DEG + (t as f64) * SKEW_STEP_DEG) * 10_000.0).round() / 10_000.0,
        None => 0.0,
    }
}

pub fn rotate_bilinear(rgba: &[u8], w: usize, h: usize, deg: f64) -> Vec<u8> {
    if w == 0 || h == 0 || rgba.len() < w * h * 4 {
        return Vec::new();
    }
    let mut out = vec![0_u8; w * h * 4];
    let rad = deg * std::f64::consts::PI / 180.0;
    let (c, s) = (rad.cos(), rad.sin());
    let cx = (w as f64 - 1.0) / 2.0;
    let cy = (h as f64 - 1.0) / 2.0;
    let wm1 = (w - 1) as f64;
    let hm1 = (h - 1) as f64;

    let n_threads = if w * h >= 262_144 { raw_ipc::thread_count(h, 32) } else { 1 };
    let row_bytes = w * 4;
    let render_strip = |y_start: usize, dst: &mut [u8]| {
        let rows = dst.len() / row_bytes;
        for ly in 0..rows {
            let y = y_start + ly;
            let dy = y as f64 - cy;
            for x in 0..w {
                let dx = x as f64 - cx;
                let sx = c * dx + s * dy + cx;
                let sy = -s * dx + c * dy + cy;
                let o = (ly * w + x) * 4;
                if sx < 0.0 || sy < 0.0 || sx > wm1 || sy > hm1 {
                    dst[o] = 255;
                    dst[o + 1] = 255;
                    dst[o + 2] = 255;
                    dst[o + 3] = 255;
                    continue;
                }
                let x0 = sx.floor() as usize;
                let y0 = sy.floor() as usize;
                let x1 = (x0 + 1).min(w - 1);
                let y1 = (y0 + 1).min(h - 1);
                let fx = sx - x0 as f64;
                let fy = sy - y0 as f64;
                let i00 = (y0 * w + x0) * 4;
                let i10 = (y0 * w + x1) * 4;
                let i01 = (y1 * w + x0) * 4;
                let i11 = (y1 * w + x1) * 4;
                for ch in 0..4 {
                    let p00 = rgba[i00 + ch] as f64;
                    let p10 = rgba[i10 + ch] as f64;
                    let p01 = rgba[i01 + ch] as f64;
                    let p11 = rgba[i11 + ch] as f64;
                    let top = p00 + (p10 - p00) * fx;
                    let bot = p01 + (p11 - p01) * fx;
                    let v = (top + (bot - top) * fy).round().clamp(0.0, 255.0);
                    dst[o + ch] = v as u8;
                }
            }
        }
    };

    if n_threads <= 1 {
        render_strip(0, &mut out);
    } else {
        let strip_rows = (h + n_threads - 1) / n_threads;
        std::thread::scope(|s| {
            for (i, chunk) in out.chunks_mut(strip_rows * row_bytes).enumerate() {
                let y0 = i * strip_rows;
                s.spawn(move || render_strip(y0, chunk));
            }
        });
    }
    out
}

pub fn remove_speckles(
    rgba: &[u8],
    w: usize,
    h: usize,
    max_size: usize,
    dark_threshold: f64,
) -> DespeckleOutput {
    let total = w * h;
    if total == 0 || rgba.len() < total * 4 {
        return DespeckleOutput { data: rgba.to_vec(), removed: 0, pixels_erased: 0 };
    }
    let mut out = rgba[..(total * 4)].to_vec();
    let mut labels = vec![-1_i32; total];
    let mut stack = Vec::<usize>::new();
    let mut member = Vec::<usize>::new();
    let mut removed = 0_usize;
    let mut pixels_erased = 0_usize;

    for p in 0..total {
        if labels[p] != -1 || lum(rgba, p * 4) >= dark_threshold {
            continue;
        }
        stack.clear();
        member.clear();
        stack.push(p);
        labels[p] = p as i32;
        let mut size = 0_usize;
        while let Some(q) = stack.pop() {
            size += 1;
            if size <= max_size {
                member.push(q);
            }
            let qx = q % w;
            let qy = q / w;
            let y0 = qy.saturating_sub(1);
            let y1 = (qy + 1).min(h - 1);
            let x0 = qx.saturating_sub(1);
            let x1 = (qx + 1).min(w - 1);
            for ny in y0..=y1 {
                for nx in x0..=x1 {
                    if nx == qx && ny == qy {
                        continue;
                    }
                    let n = ny * w + nx;
                    if labels[n] != -1 || lum(rgba, n * 4) >= dark_threshold {
                        continue;
                    }
                    labels[n] = p as i32;
                    stack.push(n);
                }
            }
        }
        if size > max_size {
            continue;
        }
        for &q in &member {
            let o = q * 4;
            out[o] = 255;
            out[o + 1] = 255;
            out[o + 2] = 255;
            out[o + 3] = 255;
            pixels_erased += 1;
        }
        removed += 1;
    }

    DespeckleOutput { data: out, removed, pixels_erased }
}

fn check_rgba(raw: &[u8], w: usize, h: usize) -> Result<&[u8], String> {
    let expected = w.checked_mul(h).and_then(|n| n.checked_mul(4)).ok_or("dimensions overflow")?;
    if raw.len() != expected {
        return Err(format!("rgba byte length mismatch: got {}, expected {expected}", raw.len()));
    }
    Ok(raw)
}

#[tauri::command]
pub fn ocr_detect_skew(req: Request<'_>) -> Result<f64, String> {
    let width = raw_ipc::header_usize(&req, "x-width")?;
    let height = raw_ipc::header_usize(&req, "x-height")?;
    let rgba = check_rgba(raw_ipc::raw_body(&req)?, width, height)?;
    Ok(calculate_skew_angle(rgba, width, height))
}

#[tauri::command]
pub fn ocr_deskew(req: Request<'_>) -> Result<Response, String> {
    let width = raw_ipc::header_usize(&req, "x-width")?;
    let height = raw_ipc::header_usize(&req, "x-height")?;
    let angle = raw_ipc::header_f64(&req, "x-angle")?;
    let rgba = check_rgba(raw_ipc::raw_body(&req)?, width, height)?;
    Ok(Response::new(rotate_bilinear(rgba, width, height, angle)))
}

/// Returns raw binary response: `[removed u32 LE][pixels_erased u32 LE][rgba bytes]`.
#[tauri::command]
pub fn ocr_despeckle(req: Request<'_>) -> Result<Response, String> {
    let width = raw_ipc::header_usize(&req, "x-width")?;
    let height = raw_ipc::header_usize(&req, "x-height")?;
    let max_size = req
        .headers()
        .get("x-max-size")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(1);
    let dark_threshold = req
        .headers()
        .get("x-dark-threshold")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(128.0);
    let rgba = check_rgba(raw_ipc::raw_body(&req)?, width, height)?;
    let res = remove_speckles(rgba, width, height, max_size, dark_threshold);
    let mut out = Vec::with_capacity(8 + res.data.len());
    out.extend_from_slice(&(res.removed as u32).to_le_bytes());
    out.extend_from_slice(&(res.pixels_erased as u32).to_le_bytes());
    out.extend_from_slice(&res.data);
    Ok(Response::new(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draw_line(rgba: &mut [u8], w: usize, h: usize, y_mid: usize, deg: f64) {
        let slope = (deg * std::f64::consts::PI / 180.0).tan();
        for x in 10..(w - 10) {
            let y = ((y_mid as f64) + (x as f64 - w as f64 / 2.0) * slope).round() as isize;
            if y >= 0 && (y as usize) < h {
                let o = ((y as usize) * w + x) * 4;
                rgba[o] = 0;
                rgba[o + 1] = 0;
                rgba[o + 2] = 0;
                rgba[o + 3] = 255;
            }
        }
    }

    #[test]
    fn detect_skew_finds_horizontal_tilt() {
        let (w, h) = (160, 120);
        let mut rgba = vec![255_u8; w * h * 4];
        draw_line(&mut rgba, w, h, 35, 4.0);
        draw_line(&mut rgba, w, h, 60, 4.0);
        draw_line(&mut rgba, w, h, 85, 4.0);
        let angle = calculate_skew_angle(&rgba, w, h);
        assert!((angle - 4.0).abs() <= 0.3, "expected ~4.0 deg, got {angle}");
    }

    #[test]
    fn remove_speckles_erases_isolated_pixel_and_preserves_diagonal_pair() {
        let (w, h) = (16, 16);
        let mut rgba = vec![255_u8; w * h * 4];
        let set_black = |buf: &mut [u8], x: usize, y: usize| {
            let o = (y * w + x) * 4;
            buf[o] = 0;
            buf[o + 1] = 0;
            buf[o + 2] = 0;
        };
        // Isolated single pixel
        set_black(&mut rgba, 3, 3);
        // 8-connected diagonal pair (must survive at max_size=1)
        set_black(&mut rgba, 10, 10);
        set_black(&mut rgba, 11, 11);

        let res = remove_speckles(&rgba, w, h, 1, 128.0);
        assert_eq!(res.removed, 1);
        assert_eq!(res.pixels_erased, 1);
        assert_eq!(res.data[(3 * w + 3) * 4], 255);
        assert_eq!(res.data[(10 * w + 10) * 4], 0);
        assert_eq!(res.data[(11 * w + 11) * 4], 0);
    }
}
