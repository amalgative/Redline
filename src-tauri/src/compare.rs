//! Native Rust sheet-compare pixel-difference engine.
//!
//! Mirrors `src/engine/compare/pixelDiff.ts` algorithmically (`inkMask`,
//! separable O(n) Chebyshev `dilate`, downsampled `estimateOffset`, affine
//! `resampleInto`, cell-grid 8-connected `cluster`, reading-order sort, and
//! `maxRegions` cap) for fast native desktop comparison without adding any
//! Cargo dependencies. Huge rasters (>16 MP) stay on the zero-copy transferable
//! Web Worker; web builds (`redline.amalgative.com`) keep the identical pure-TS
//! implementation.

use serde::{Deserialize, Serialize};
use tauri::ipc::Request;
use crate::raw_ipc;
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Affine {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub e: f64,
    pub f: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffOptions {
    pub ink_threshold: u8,
    pub tolerance: i32,
    pub cell: i32,
    pub gap: i32,
    pub min_pixels: i32,
    pub max_shift: i32,
    pub align: Option<Affine>,
    pub max_regions: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffOffset {
    pub dx: i32,
    pub dy: i32,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffRegion {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
    pub added: i32,
    pub removed: i32,
    pub kind: &'static str,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DiffResult {
    pub regions: Vec<DiffRegion>,
    pub offset: DiffOffset,
    pub added_pixels: i32,
    pub removed_pixels: i32,
    pub truncated: bool,
    pub dropped_regions: usize,
}

#[inline]
fn ink_mask(data: &[u8], width: usize, height: usize, threshold: u8) -> Vec<u8> {
    let n = width.saturating_mul(height).min(data.len());
    let mut out = vec![0_u8; width.saturating_mul(height)];
    for i in 0..n {
        if data[i] < threshold {
            out[i] = 1;
        }
    }
    out
}

/// Separable O(n) Chebyshev (square) dilation by `r`.
pub fn dilate(mask: &[u8], width: usize, height: usize, r: i32) -> Vec<u8> {
    if r <= 0 {
        return mask.to_vec();
    }
    let len = width.saturating_mul(height);
    let mut horiz = vec![0_u8; len];
    let neg_inf: i32 = -1_000_000_000;
    let pos_inf: i32 = 1_000_000_000;

    let h_sweep = |src: &[u8], dst: &mut [u8]| {
        let rows = dst.len() / width;
        for ly in 0..rows {
            let row = ly * width;
            let mut last = neg_inf;
            for x in 0..width {
                let xi = x as i32;
                if src[row + x] != 0 {
                    last = xi;
                }
                if xi - last <= r {
                    dst[row + x] = 1;
                }
            }
            let mut next = pos_inf;
            for x in (0..width).rev() {
                let xi = x as i32;
                if src[row + x] != 0 {
                    next = xi;
                }
                if next - xi <= r {
                    dst[row + x] = 1;
                }
            }
        }
    };

    let n_threads = if len >= 262_144 && width > 0 { raw_ipc::thread_count(height, 32) } else { 1 };
    if n_threads <= 1 {
        h_sweep(mask, &mut horiz);
    } else {
        let strip_bytes = ((height + n_threads - 1) / n_threads) * width;
        std::thread::scope(|s| {
            for (src_c, dst_c) in mask.chunks(strip_bytes).zip(horiz.chunks_mut(strip_bytes)) {
                s.spawn(move || h_sweep(src_c, dst_c));
            }
        });
    }

    let mut out = vec![0_u8; len];
    let v_sweep = |y0: usize, dst: &mut [u8]| {
        let rows = dst.len() / width;
        let y1 = y0 + rows;
        let pad = r as usize;
        let top = y0.saturating_sub(pad);
        let bot = (y1 + pad).min(height);
        let mut last_row = vec![neg_inf; width];
        for y in top..y1 {
            let hrow = y * width;
            let yi = y as i32;
            for x in 0..width {
                if horiz[hrow + x] != 0 {
                    last_row[x] = yi;
                }
                if y >= y0 && yi - last_row[x] <= r {
                    dst[(y - y0) * width + x] = 1;
                }
            }
        }
        let mut next_row = vec![pos_inf; width];
        for y in (y0..bot).rev() {
            let hrow = y * width;
            let yi = y as i32;
            for x in 0..width {
                if horiz[hrow + x] != 0 {
                    next_row[x] = yi;
                }
                if y < y1 && next_row[x] - yi <= r {
                    dst[(y - y0) * width + x] = 1;
                }
            }
        }
    };

    if n_threads <= 1 {
        v_sweep(0, &mut out);
    } else {
        let strip_rows = (height + n_threads - 1) / n_threads;
        std::thread::scope(|s| {
            for (i, dst_c) in out.chunks_mut(strip_rows * width).enumerate() {
                let y0 = i * strip_rows;
                s.spawn(move || v_sweep(y0, dst_c));
            }
        });
    }
    out
}

fn shrink(mask: &[u8], width: usize, height: usize, f: usize, sw: usize, sh: usize) -> Vec<u8> {
    let mut out = vec![0_u8; sw.saturating_mul(sh)];
    for y in 0..sh {
        for x in 0..sw {
            let mut hit = 0_u8;
            'outer: for dy in 0..f {
                let sy = y * f + dy;
                if sy >= height {
                    break;
                }
                for dx in 0..f {
                    let sx = x * f + dx;
                    if sx >= width {
                        break;
                    }
                    if mask[sy * width + sx] != 0 {
                        hit = 1;
                        break 'outer;
                    }
                }
            }
            out[y * sw + x] = hit;
        }
    }
    out
}

pub fn estimate_offset(
    a: &[u8],
    b: &[u8],
    width: usize,
    height: usize,
    max_shift: i32,
    step: i32,
) -> DiffOffset {
    if max_shift <= 0 || width == 0 || height == 0 {
        return DiffOffset { dx: 0, dy: 0 };
    }
    let f = step.max(1) as usize;
    let sw = (width / f).max(1);
    let sh = (height / f).max(1);
    let ad = shrink(&dilate(a, width, height, (f - 1) as i32), width, height, f, sw, sh);
    let bd = shrink(&dilate(b, width, height, (f - 1) as i32), width, height, f, sw, sh);
    let range = ((max_shift as f64) / (f as f64)).round().max(1.0) as i32;

    let mut best_x = 0_i32;
    let mut best_y = 0_i32;
    let mut best_score = -1_i64;
    let swi = sw as i32;
    let shi = sh as i32;

    for sy in -range..=range {
        for sx in -range..=range {
            let mut score = 0_i64;
            for y in 0..sh {
                let ty = (y as i32) + sy;
                if ty < 0 || ty >= shi {
                    continue;
                }
                let arow = y * sw;
                let brow = (ty as usize) * sw;
                for x in 0..sw {
                    let tx = (x as i32) + sx;
                    if tx < 0 || tx >= swi {
                        continue;
                    }
                    if ad[arow + x] != 0 && bd[brow + (tx as usize)] != 0 {
                        score += 1;
                    }
                }
            }
            let closer = sx.abs() + sy.abs() < best_x.abs() + best_y.abs();
            if score > best_score || (score == best_score && closer) {
                best_score = score;
                best_x = sx;
                best_y = sy;
            }
        }
    }

    if best_score <= 0 {
        DiffOffset { dx: 0, dy: 0 }
    } else {
        let fi = f as i32;
        DiffOffset { dx: best_x * fi, dy: best_y * fi }
    }
}

#[inline]
fn at_mask(mask: &[u8], width: usize, height: usize, x: i32, y: i32) -> u8 {
    if x < 0 || y < 0 || x >= width as i32 || y >= height as i32 {
        0
    } else {
        mask[(y as usize) * width + (x as usize)]
    }
}

fn resample_into(
    src: &[u8],
    sw: usize,
    sh: usize,
    dw: usize,
    dh: usize,
    dx: i32,
    dy: i32,
    align: Option<Affine>,
) -> Vec<u8> {
    let mut out = vec![0_u8; dw.saturating_mul(dh)];
    if let Some(m) = align {
        for y in 0..dh {
            let yf = y as f64;
            for x in 0..dw {
                let xf = x as f64;
                let sx = (m.a * xf + m.c * yf + m.e).round() as i32;
                let sy = (m.b * xf + m.d * yf + m.f).round() as i32;
                out[y * dw + x] = at_mask(src, sw, sh, sx, sy);
            }
        }
        return out;
    }
    for y in 0..dh {
        let yi = y as i32;
        for x in 0..dw {
            out[y * dw + x] = at_mask(src, sw, sh, (x as i32) + dx, yi + dy);
        }
    }
    out
}

fn cluster_regions(
    added: &[u8],
    removed: &[u8],
    width: usize,
    height: usize,
    opt: &DiffOptions,
) -> Vec<DiffRegion> {
    let cell = opt.cell.max(1) as usize;
    let cw = (width + cell - 1) / cell;
    let ch = (height + cell - 1) / cell;
    let clen = cw.saturating_mul(ch);
    let mut hot = vec![0_u8; clen];
    let mut cell_added = vec![0_i32; clen];
    let mut cell_removed = vec![0_i32; clen];

    for y in 0..height {
        let cy = y / cell;
        for x in 0..width {
            let i = y * width + x;
            if added[i] == 0 && removed[i] == 0 {
                continue;
            }
            let c = cy * cw + (x / cell);
            if added[i] != 0 {
                cell_added[c] += 1;
            }
            if removed[i] != 0 {
                cell_removed[c] += 1;
            }
            hot[c] = 1;
        }
    }

    let gap_r = ((opt.gap as f64) / ((2 * cell) as f64)).round().max(0.0) as i32;
    let grown = dilate(&hot, cw, ch, gap_r);
    let mut visited = vec![0_u8; clen];
    let mut stack = Vec::<usize>::new();
    let mut regions = Vec::<DiffRegion>::new();

    for start in 0..clen {
        if grown[start] == 0 || visited[start] != 0 {
            continue;
        }
        visited[start] = 1;
        stack.clear();
        stack.push(start);
        let mut min_x = usize::MAX;
        let mut min_y = usize::MAX;
        let mut max_x = 0_usize;
        let mut max_y = 0_usize;
        let mut a = 0_i32;
        let mut r = 0_i32;

        while let Some(c) = stack.pop() {
            let cx = c % cw;
            let cy = c / cw;
            if hot[c] != 0 {
                min_x = min_x.min(cx);
                min_y = min_y.min(cy);
                max_x = max_x.max(cx);
                max_y = max_y.max(cy);
                a += cell_added[c];
                r += cell_removed[c];
            }
            let y0 = cy.saturating_sub(1);
            let y1 = (cy + 1).min(ch.saturating_sub(1));
            let x0 = cx.saturating_sub(1);
            let x1 = (cx + 1).min(cw.saturating_sub(1));
            for ny in y0..=y1 {
                for nx in x0..=x1 {
                    let n = ny * cw + nx;
                    if grown[n] != 0 && visited[n] == 0 {
                        visited[n] = 1;
                        stack.push(n);
                    }
                }
            }
        }

        if a + r < opt.min_pixels || min_x == usize::MAX {
            continue;
        }
        let kind = if a > 0 && r > 0 {
            "changed"
        } else if a > 0 {
            "added"
        } else {
            "removed"
        };
        regions.push(DiffRegion {
            x: min_x * cell,
            y: min_y * cell,
            width: ((max_x + 1) * cell).min(width) - min_x * cell,
            height: ((max_y + 1) * cell).min(height) - min_y * cell,
            added: a,
            removed: r,
            kind,
        });
    }
    regions
}

pub fn diff_rasters(
    a_data: &[u8],
    a_w: usize,
    a_h: usize,
    b_data: &[u8],
    b_w: usize,
    b_h: usize,
    opt: &DiffOptions,
) -> DiffResult {
    if a_w == 0 || a_h == 0 {
        return DiffResult {
            regions: Vec::new(),
            offset: DiffOffset { dx: 0, dy: 0 },
            added_pixels: 0,
            removed_pixels: 0,
            truncated: false,
            dropped_regions: 0,
        };
    }
    let ink_a = ink_mask(a_data, a_w, a_h, opt.ink_threshold);
    let ink_b_raw = ink_mask(b_data, b_w, b_h, opt.ink_threshold);
    let same_dims = b_w == a_w && b_h == a_h;

    let offset = if opt.align.is_some() {
        DiffOffset { dx: 0, dy: 0 }
    } else if same_dims {
        estimate_offset(&ink_a, &ink_b_raw, a_w, a_h, opt.max_shift, 4)
    } else {
        let resampled = resample_into(&ink_b_raw, b_w, b_h, a_w, a_h, 0, 0, None);
        estimate_offset(&ink_a, &resampled, a_w, a_h, opt.max_shift, 4)
    };

    let ink_b = if opt.align.is_none() && same_dims && offset.dx == 0 && offset.dy == 0 {
        ink_b_raw
    } else {
        resample_into(&ink_b_raw, b_w, b_h, a_w, a_h, offset.dx, offset.dy, opt.align)
    };

    let dil_a = dilate(&ink_a, a_w, a_h, opt.tolerance);
    let dil_b = dilate(&ink_b, a_w, a_h, opt.tolerance);

    let len = a_w * a_h;
    let mut removed = vec![0_u8; len];
    let mut added = vec![0_u8; len];
    let mut removed_pixels = 0_i32;
    let mut added_pixels = 0_i32;

    for i in 0..len {
        if ink_a[i] != 0 && dil_b[i] == 0 {
            removed[i] = 1;
            removed_pixels += 1;
        }
        if ink_b[i] != 0 && dil_a[i] == 0 {
            added[i] = 1;
            added_pixels += 1;
        }
    }

    let mut regions = cluster_regions(&added, &removed, a_w, a_h, opt);
    regions.sort_by(|p, q| p.y.cmp(&q.y).then_with(|| p.x.cmp(&q.x)));

    let mut truncated = false;
    let mut dropped_regions = 0_usize;
    if regions.len() > opt.max_regions {
        let total = regions.len();
        let mut idx: Vec<usize> = (0..total).collect();
        idx.sort_by(|&p, &q| (regions[q].added + regions[q].removed).cmp(&(regions[p].added + regions[p].removed)));
        let keep: HashSet<usize> = idx.into_iter().take(opt.max_regions).collect();
        regions = regions
            .into_iter()
            .enumerate()
            .filter_map(|(i, r)| if keep.contains(&i) { Some(r) } else { None })
            .collect();
        truncated = true;
        dropped_regions = total - regions.len();
    }

    DiffResult {
        regions,
        offset,
        added_pixels,
        removed_pixels,
        truncated,
        dropped_regions,
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompareHeader {
    a_width: usize,
    a_height: usize,
    b_width: usize,
    b_height: usize,
    a_len: usize,
    options: DiffOptions,
}

#[tauri::command]
pub fn compare_diff_rasters(req: Request<'_>) -> Result<DiffResult, String> {
    let body = raw_ipc::raw_body(&req)?;
    let meta: CompareHeader = raw_ipc::header_json(&req, "x-opts")?;
    if meta.a_len > body.len() {
        return Err(format!("compare payload truncated: a_len {} > body {}", meta.a_len, body.len()));
    }
    let (a, b) = body.split_at(meta.a_len);
    Ok(diff_rasters(a, meta.a_width, meta.a_height, b, meta.b_width, meta.b_height, &meta.options))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn default_opts() -> DiffOptions {
        DiffOptions {
            ink_threshold: 200,
            tolerance: 2,
            cell: 4,
            gap: 20,
            min_pixels: 12,
            max_shift: 24,
            align: None,
            max_regions: 400,
        }
    }

    fn draw_rect(buf: &mut [u8], w: usize, x0: usize, y0: usize, rw: usize, rh: usize) {
        for y in y0..(y0 + rh) {
            for x in x0..(x0 + rw) {
                buf[y * w + x] = 0;
            }
        }
    }

    #[test]
    fn identical_rasters_produce_zero_regions() {
        let mut a = vec![255_u8; 80 * 80];
        draw_rect(&mut a, 80, 10, 10, 20, 20);
        let res = diff_rasters(&a, 80, 80, &a, 80, 80, &default_opts());
        assert_eq!(res.regions.len(), 0);
        assert_eq!(res.added_pixels, 0);
        assert_eq!(res.removed_pixels, 0);
    }

    #[test]
    fn detects_added_removed_and_changed_regions() {
        let mut a = vec![255_u8; 120 * 120];
        let mut b = vec![255_u8; 120 * 120];
        // Unchanged anchor
        draw_rect(&mut a, 120, 4, 4, 16, 16);
        draw_rect(&mut b, 120, 4, 4, 16, 16);
        // Added block far away
        draw_rect(&mut b, 120, 80, 80, 12, 12);
        // Removed block far away
        draw_rect(&mut a, 120, 80, 10, 12, 12);

        let res = diff_rasters(&a, 120, 120, &b, 120, 120, &default_opts());
        assert_eq!(res.regions.len(), 2);
        assert_eq!(res.regions[0].kind, "removed");
        assert_eq!(res.regions[1].kind, "added");
    }

    #[test]
    fn auto_alignment_cancels_uniform_shift() {
        let mut a = vec![255_u8; 100 * 100];
        let mut b = vec![255_u8; 100 * 100];
        draw_rect(&mut a, 100, 20, 20, 30, 30);
        draw_rect(&mut b, 100, 28, 24, 30, 30); // shifted (+8, +4)
        let res = diff_rasters(&a, 100, 100, &b, 100, 100, &default_opts());
        assert_eq!(res.offset, DiffOffset { dx: 8, dy: 4 });
        assert_eq!(res.regions.len(), 0);
    }

    #[test]
    fn truncates_to_max_regions_and_reports_dropped_count() {
        let a = vec![255_u8; 160 * 160];
        let mut b = vec![255_u8; 160 * 160];
        draw_rect(&mut b, 160, 10, 10, 10, 10);
        draw_rect(&mut b, 160, 80, 10, 12, 12);
        draw_rect(&mut b, 160, 10, 90, 16, 16);
        let mut opt = default_opts();
        opt.max_regions = 1;
        let res = diff_rasters(&a, 160, 160, &b, 160, 160, &opt);
        assert_eq!(res.regions.len(), 1);
        assert!(res.truncated);
        assert_eq!(res.dropped_regions, 2);
    }
}
