//! Native Rust visual template-matching engine (ZNCC pyramid + rotation + NMS).
//!
//! Mirrors `src/engine/search/visualMatch.ts` algorithmically with zero new
//! Cargo dependencies for fast native desktop symbol counting on sheets up to
//! 16 MP. Web builds (`redline.amalgative.com`) and oversized >16 MP sheets
//! keep the identical pure-TS / transferable Web Worker path.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::ipc::Request;
use crate::raw_ipc;

const FLAT_SD: f64 = 1.5;
const ROTATIONS: [f64; 7] = [0.0, 45.0, 90.0, 135.0, 180.0, 225.0, 270.0];

#[derive(Debug, Clone)]
pub struct Gray {
    pub data: Vec<f32>,
    pub width: usize,
    pub height: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Match {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
    pub score: f64,
    pub rotation: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchOptions {
    pub sensitivity: f64,
    pub rotations: bool,
    pub coarse: Option<usize>,
    pub limit: Option<usize>,
    pub max_candidates: Option<usize>,
}

struct Integral {
    sum: Vec<f64>,
    sum_sq: Vec<f64>,
    width: usize,
}

struct Centered {
    data: Vec<f32>,
    width: usize,
    height: usize,
    sd: f64,
}

#[inline]
pub fn threshold_for(sensitivity: f64) -> f64 {
    0.5 + 0.45 * sensitivity.clamp(0.0, 1.0)
}

fn stats(img: &Gray) -> (f64, f64) {
    let n = img.data.len() as f64;
    if n == 0.0 {
        return (0.0, 0.0);
    }
    let mut sum = 0.0_f64;
    for &v in &img.data {
        sum += v as f64;
    }
    let mean = sum / n;
    let mut acc = 0.0_f64;
    for &v in &img.data {
        let d = (v as f64) - mean;
        acc += d * d;
    }
    (mean, (acc / n).sqrt())
}

fn downsample(img: &Gray, factor: usize) -> Gray {
    if factor <= 1 {
        return img.clone();
    }
    let width = (img.width / factor).max(1);
    let height = (img.height / factor).max(1);
    let mut data = vec![0.0_f32; width * height];
    for y in 0..height {
        for x in 0..width {
            let mut sum = 0.0_f64;
            let mut n = 0_usize;
            for dy in 0..factor {
                let sy = y * factor + dy;
                if sy >= img.height {
                    break;
                }
                for dx in 0..factor {
                    let sx = x * factor + dx;
                    if sx >= img.width {
                        break;
                    }
                    sum += img.data[sy * img.width + sx] as f64;
                    n += 1;
                }
            }
            data[y * width + x] = if n > 0 { (sum / (n as f64)) as f32 } else { 0.0 };
        }
    }
    Gray { data, width, height }
}

fn integral_image(img: &Gray) -> Integral {
    let w1 = img.width + 1;
    let h1 = img.height + 1;
    let mut sum = vec![0.0_f64; w1 * h1];
    let mut sum_sq = vec![0.0_f64; w1 * h1];
    for y in 0..img.height {
        let mut row_sum = 0.0_f64;
        let mut row_sq = 0.0_f64;
        let src = y * img.width;
        let cur = (y + 1) * w1;
        let prev = y * w1;
        for x in 0..img.width {
            let v = img.data[src + x] as f64;
            row_sum += v;
            row_sq += v * v;
            sum[cur + x + 1] = sum[prev + x + 1] + row_sum;
            sum_sq[cur + x + 1] = sum_sq[prev + x + 1] + row_sq;
        }
    }
    Integral { sum, sum_sq, width: img.width }
}

#[inline]
fn box_sum(t: &[f64], stride: usize, x: usize, y: usize, w: usize, h: usize) -> f64 {
    t[(y + h) * stride + x + w] - t[y * stride + x + w] - t[(y + h) * stride + x] + t[y * stride + x]
}

fn center_template(tpl: &Gray) -> Centered {
    let (mean, sd) = stats(tpl);
    let data = tpl.data.iter().map(|&v| ((v as f64) - mean) as f32).collect();
    Centered { data, width: tpl.width, height: tpl.height, sd }
}

fn zncc_integral(img: &Gray, ii: &Integral, tpl: &Centered, ox: usize, oy: usize) -> f64 {
    if ox + tpl.width > img.width || oy + tpl.height > img.height || tpl.sd < FLAT_SD {
        return -1.0;
    }
    let stride = ii.width + 1;
    let n = (tpl.width * tpl.height) as f64;
    let s = box_sum(&ii.sum, stride, ox, oy, tpl.width, tpl.height);
    let sq = box_sum(&ii.sum_sq, stride, ox, oy, tpl.width, tpl.height);
    let mean = s / n;
    let variance = (sq / n - mean * mean).max(0.0);
    let sd = variance.sqrt();
    if sd < FLAT_SD {
        return -1.0;
    }
    let mut num = 0.0_f64;
    for y in 0..tpl.height {
        let img_off = (oy + y) * img.width + ox;
        let tpl_off = y * tpl.width;
        for x in 0..tpl.width {
            num += (img.data[img_off + x] as f64) * (tpl.data[tpl_off + x] as f64);
        }
    }
    num / (n * sd * tpl.sd)
}

fn zncc_at(img: &Gray, tpl: &Gray, tpl_mean: f64, tpl_sd: f64, ox: isize, oy: isize) -> f64 {
    if ox < 0 || oy < 0 || tpl_sd < FLAT_SD {
        return -1.0;
    }
    let (oxu, oyu) = (ox as usize, oy as usize);
    if oxu + tpl.width > img.width || oyu + tpl.height > img.height {
        return -1.0;
    }
    let n = (tpl.width * tpl.height) as f64;
    let mut sum = 0.0_f64;
    for y in 0..tpl.height {
        let row = (oyu + y) * img.width + oxu;
        for x in 0..tpl.width {
            sum += img.data[row + x] as f64;
        }
    }
    let mean = sum / n;
    let mut num = 0.0_f64;
    let mut den = 0.0_f64;
    for y in 0..tpl.height {
        let row = (oyu + y) * img.width + oxu;
        let trow = y * tpl.width;
        for x in 0..tpl.width {
            let d = (img.data[row + x] as f64) - mean;
            num += d * ((tpl.data[trow + x] as f64) - tpl_mean);
            den += d * d;
        }
    }
    let sd = (den / n).sqrt();
    if sd < FLAT_SD {
        return -1.0;
    }
    num / (n * sd * tpl_sd)
}

fn rotate_template(tpl: &Gray, deg: f64) -> Gray {
    let d = ((deg % 360.0) + 360.0) % 360.0;
    if d == 0.0 {
        return tpl.clone();
    }
    let rad = d * std::f64::consts::PI / 180.0;
    let (cos, sin) = (rad.cos(), rad.sin());
    let width = ((tpl.width as f64 * cos).abs() + (tpl.height as f64 * sin).abs()).round().max(1.0) as usize;
    let height = ((tpl.width as f64 * sin).abs() + (tpl.height as f64 * cos).abs()).round().max(1.0) as usize;
    let (mean, _) = stats(tpl);
    let mut data = vec![mean as f32; width * height];
    let scx = (tpl.width as f64 - 1.0) / 2.0;
    let scy = (tpl.height as f64 - 1.0) / 2.0;
    let dcx = (width as f64 - 1.0) / 2.0;
    let dcy = (height as f64 - 1.0) / 2.0;

    for y in 0..height {
        let dy = (y as f64) - dcy;
        for x in 0..width {
            let dx = (x as f64) - dcx;
            let sx = (scx + dx * cos + dy * sin).round() as isize;
            let sy = (scy - dx * sin + dy * cos).round() as isize;
            if sx < 0 || sy < 0 || sx >= tpl.width as isize || sy >= tpl.height as isize {
                continue;
            }
            data[y * width + x] = tpl.data[(sy as usize) * tpl.width + (sx as usize)];
        }
    }
    Gray { data, width, height }
}

fn overlaps(a: &Match, b: &Match) -> f64 {
    let x0 = a.x.max(b.x) as isize;
    let y0 = a.y.max(b.y) as isize;
    let x1 = (a.x + a.width).min(b.x + b.width) as isize;
    let y1 = (a.y + a.height).min(b.y + b.height) as isize;
    let w = x1 - x0;
    let h = y1 - y0;
    if w <= 0 || h <= 0 {
        return 0.0;
    }
    let min_area = (a.width * a.height).min(b.width * b.height) as f64;
    if min_area <= 0.0 {
        0.0
    } else {
        ((w * h) as f64) / min_area
    }
}

pub fn suppress_overlaps(mut matches: Vec<Match>, overlap_ratio: f64) -> Vec<Match> {
    matches.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap_or(std::cmp::Ordering::Equal));
    let mut kept = Vec::<Match>::new();
    for m in matches {
        if !kept.iter().any(|k| overlaps(k, &m) > overlap_ratio) {
            kept.push(m);
        }
    }
    kept.sort_by(|a, b| a.y.cmp(&b.y).then_with(|| a.x.cmp(&b.x)));
    kept
}

pub fn match_template(image: &Gray, template: &Gray, opts: &MatchOptions) -> Vec<Match> {
    let threshold = threshold_for(opts.sensitivity);
    let limit = opts.limit.unwrap_or(2000);
    let max_candidates = opts.max_candidates.unwrap_or(3000);
    let angles: &[f64] = if opts.rotations { &ROTATIONS } else { &[0.0] };
    let mut pyramid: HashMap<usize, (Gray, Integral)> = HashMap::new();

    // Precompute templates and shared coarse pyramid levels deterministically.
    let mut jobs: Vec<(f64, Gray, usize)> = Vec::with_capacity(angles.len());
    for &angle in angles {
        let tpl = rotate_template(template, angle);
        if tpl.width > image.width || tpl.height > image.height {
            continue;
        }
        let (_, ft_sd) = stats(&tpl);
        if ft_sd < FLAT_SD {
            continue;
        }
        let cap = (tpl.width.min(tpl.height) / 4).max(1);
        let factor = opts.coarse.unwrap_or(4).min(cap).max(1);
        pyramid.entry(factor).or_insert_with(|| {
            let img = downsample(image, factor);
            let ii = integral_image(&img);
            (img, ii)
        });
        jobs.push((angle, tpl, factor));
    }

    let run_job = |(angle, tpl, factor): &(f64, Gray, usize)| -> Vec<Match> {
        let mut local_out = Vec::<Match>::new();
        let (ft_mean, ft_sd) = stats(tpl);
        let (small_img, ii) = &pyramid[factor];
        let small_tpl = center_template(&downsample(tpl, *factor));
        if small_tpl.width > small_img.width || small_tpl.height > small_img.height {
            return local_out;
        }
        let coarse_cut = threshold - 0.2;
        let mut cands = Vec::<(usize, usize, f64)>::new();
        for y in 0..=(small_img.height - small_tpl.height) {
            for x in 0..=(small_img.width - small_tpl.width) {
                let s = zncc_integral(small_img, ii, &small_tpl, x, y);
                if s >= coarse_cut {
                    cands.push((x, y, s));
                }
            }
        }
        if cands.len() > max_candidates {
            cands.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
            cands.truncate(max_candidates);
        }
        let fi = *factor as isize;
        for (cx, cy, _) in cands {
            let (mut best, mut bx, mut by) = (-1.0_f64, 0_usize, 0_usize);
            let x0 = (cx * factor) as isize;
            let y0 = (cy * factor) as isize;
            for dy in -fi..=fi {
                for dx in -fi..=fi {
                    let s = zncc_at(image, tpl, ft_mean, ft_sd, x0 + dx, y0 + dy);
                    if s > best {
                        best = s;
                        bx = (x0 + dx) as usize;
                        by = (y0 + dy) as usize;
                    }
                }
            }
            if best >= threshold {
                local_out.push(Match { x: bx, y: by, width: tpl.width, height: tpl.height, score: best, rotation: *angle });
            }
        }
        local_out
    };

    let mut out = Vec::<Match>::new();
    if opts.rotations && jobs.len() > 1 && image.width * image.height >= 65_536 {
        let chunks: Vec<Vec<Match>> = std::thread::scope(|s| {
            let handles: Vec<_> = jobs.iter().map(|job| s.spawn(move || run_job(job))).collect();
            handles.into_iter().map(|h| h.join().unwrap_or_default()).collect()
        });
        for c in chunks {
            out.extend(c);
        }
    } else {
        for job in &jobs {
            out.extend(run_job(job));
        }
    }

    let mut kept = suppress_overlaps(out, 0.3);
    kept.truncate(limit);
    kept
}

/// Match multiple symbol templates against one page raster, sharing the image's
/// coarse pyramid + integral tables and running templates in parallel via
/// `std::thread::scope`.
pub fn match_templates_batch(
    image: &Gray,
    templates: &[Gray],
    opts: &MatchOptions,
) -> Vec<Vec<Match>> {
    if templates.is_empty() {
        return Vec::new();
    }
    let threshold = threshold_for(opts.sensitivity);
    let limit = opts.limit.unwrap_or(2000);
    let max_candidates = opts.max_candidates.unwrap_or(3000);
    let angles: &[f64] = if opts.rotations { &ROTATIONS } else { &[0.0] };

    // Build shared pyramid levels once across all templates.
    let mut pyramid: HashMap<usize, (Gray, Integral)> = HashMap::new();
    for tpl_base in templates {
        for &angle in angles {
            let tpl = rotate_template(tpl_base, angle);
            if tpl.width > image.width || tpl.height > image.height {
                continue;
            }
            let cap = (tpl.width.min(tpl.height) / 4).max(1);
            let factor = opts.coarse.unwrap_or(4).min(cap).max(1);
            pyramid.entry(factor).or_insert_with(|| {
                let img = downsample(image, factor);
                let ii = integral_image(&img);
                (img, ii)
            });
        }
    }

    let match_one = |template: &Gray| -> Vec<Match> {
        let mut out = Vec::<Match>::new();
        for &angle in angles {
            let tpl = rotate_template(template, angle);
            if tpl.width > image.width || tpl.height > image.height {
                continue;
            }
            let (ft_mean, ft_sd) = stats(&tpl);
            if ft_sd < FLAT_SD {
                continue;
            }
            let cap = (tpl.width.min(tpl.height) / 4).max(1);
            let factor = opts.coarse.unwrap_or(4).min(cap).max(1);
            let Some((small_img, ii)) = pyramid.get(&factor) else { continue };
            let small_tpl = center_template(&downsample(&tpl, factor));
            if small_tpl.width > small_img.width || small_tpl.height > small_img.height {
                continue;
            }
            let coarse_cut = threshold - 0.2;
            let mut cands = Vec::<(usize, usize, f64)>::new();
            for y in 0..=(small_img.height - small_tpl.height) {
                for x in 0..=(small_img.width - small_tpl.width) {
                    let s = zncc_integral(small_img, ii, &small_tpl, x, y);
                    if s >= coarse_cut {
                        cands.push((x, y, s));
                    }
                }
            }
            if cands.len() > max_candidates {
                cands.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
                cands.truncate(max_candidates);
            }
            let fi = factor as isize;
            for (cx, cy, _) in cands {
                let (mut best, mut bx, mut by) = (-1.0_f64, 0_usize, 0_usize);
                let x0 = (cx * factor) as isize;
                let y0 = (cy * factor) as isize;
                for dy in -fi..=fi {
                    for dx in -fi..=fi {
                        let s = zncc_at(image, &tpl, ft_mean, ft_sd, x0 + dx, y0 + dy);
                        if s > best {
                            best = s;
                            bx = (x0 + dx) as usize;
                            by = (y0 + dy) as usize;
                        }
                    }
                }
                if best >= threshold {
                    out.push(Match {
                        x: bx,
                        y: by,
                        width: tpl.width,
                        height: tpl.height,
                        score: best,
                        rotation: angle,
                    });
                }
            }
        }
        let mut kept = suppress_overlaps(out, 0.3);
        kept.truncate(limit);
        kept
    };

    let threads = raw_ipc::thread_count(templates.len(), 1);
    if threads > 1 && image.width * image.height >= 16_384 {
        let chunk_size = (templates.len() + threads - 1) / threads;
        let parts: Vec<Vec<Vec<Match>>> = std::thread::scope(|s| {
            let handles: Vec<_> = templates
                .chunks(chunk_size)
                .map(|chunk| s.spawn(move || chunk.iter().map(match_one).collect::<Vec<_>>()))
                .collect();
            handles.into_iter().map(|h| h.join().unwrap_or_default()).collect()
        });
        parts.into_iter().flatten().collect()
    } else {
        templates.iter().map(match_one).collect()
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchTemplateSpec {
    width: usize,
    height: usize,
    byte_len: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MatchBatchHeader {
    img_width: usize,
    img_height: usize,
    img_byte_len: usize,
    templates: Vec<BatchTemplateSpec>,
    options: MatchOptions,
}

#[tauri::command]
pub fn search_visual_match_batch(req: Request<'_>) -> Result<Vec<Vec<Match>>, String> {
    let body = raw_ipc::raw_body(&req)?;
    let meta: MatchBatchHeader = raw_ipc::header_json(&req, "x-opts")?;
    if meta.img_byte_len > body.len() {
        return Err(format!("visual match batch payload truncated: {} > {}", meta.img_byte_len, body.len()));
    }
    let image = Gray {
        data: raw_ipc::decode_f32_le_bytes(&body[..meta.img_byte_len], meta.img_width * meta.img_height)?,
        width: meta.img_width,
        height: meta.img_height,
    };
    let mut offset = meta.img_byte_len;
    let mut templates = Vec::with_capacity(meta.templates.len());
    for spec in &meta.templates {
        let end = offset.checked_add(spec.byte_len).ok_or("template offset overflow")?;
        if end > body.len() {
            return Err(format!("template slice out of bounds: {end} > {}", body.len()));
        }
        templates.push(Gray {
            data: raw_ipc::decode_f32_le_bytes(&body[offset..end], spec.width * spec.height)?,
            width: spec.width,
            height: spec.height,
        });
        offset = end;
    }
    Ok(match_templates_batch(&image, &templates, &meta.options))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MatchHeader {
    img_width: usize,
    img_height: usize,
    tpl_width: usize,
    tpl_height: usize,
    img_byte_len: usize,
    options: MatchOptions,
}

#[tauri::command]
pub fn search_visual_match(req: Request<'_>) -> Result<Vec<Match>, String> {
    let body = raw_ipc::raw_body(&req)?;
    let meta: MatchHeader = raw_ipc::header_json(&req, "x-opts")?;
    if meta.img_byte_len > body.len() {
        return Err(format!("visual match payload truncated: {} > {}", meta.img_byte_len, body.len()));
    }
    let (img_raw, tpl_raw) = body.split_at(meta.img_byte_len);
    let image = Gray {
        data: raw_ipc::decode_f32_le_bytes(img_raw, meta.img_width * meta.img_height)?,
        width: meta.img_width,
        height: meta.img_height,
    };
    let template = Gray {
        data: raw_ipc::decode_f32_le_bytes(tpl_raw, meta.tpl_width * meta.tpl_height)?,
        width: meta.tpl_width,
        height: meta.tpl_height,
    };
    Ok(match_template(&image, &template, &meta.options))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draw_cross(img: &mut Gray, ox: usize, oy: usize) {
        for i in 2..14 {
            img.data[(oy + 8) * img.width + (ox + i)] = 0.0;
            img.data[(oy + i) * img.width + (ox + 8)] = 0.0;
        }
    }

    #[test]
    fn match_template_finds_exact_symbols_and_suppresses_overlaps() {
        let mut img = Gray { data: vec![255.0; 96 * 96], width: 96, height: 96 };
        let mut tpl = Gray { data: vec![255.0; 16 * 16], width: 16, height: 16 };
        draw_cross(&mut tpl, 0, 0);
        draw_cross(&mut img, 12, 16);
        draw_cross(&mut img, 64, 56);

        let hits = match_template(
            &img,
            &tpl,
            &MatchOptions { sensitivity: 0.9, rotations: false, coarse: Some(2), limit: Some(100), max_candidates: Some(500) },
        );
        assert_eq!(hits.len(), 2);
        assert_eq!((hits[0].x, hits[0].y), (12, 16));
        assert_eq!((hits[1].x, hits[1].y), (64, 56));
        assert!(hits[0].score > 0.99);
    }

    #[test]
    fn match_template_rejects_flat_template() {
        let img = Gray { data: vec![255.0; 48 * 48], width: 48, height: 48 };
        let tpl = Gray { data: vec![255.0; 16 * 16], width: 16, height: 16 };
        let hits = match_template(
            &img,
            &tpl,
            &MatchOptions { sensitivity: 0.5, rotations: false, coarse: None, limit: None, max_candidates: None },
        );
        assert!(hits.is_empty());
    }

    #[test]
    fn match_templates_batch_matches_single_template_results() {
        let mut img = Gray { data: vec![255.0; 128 * 128], width: 128, height: 128 };
        let mut tpl1 = Gray { data: vec![255.0; 16 * 16], width: 16, height: 16 };
        draw_cross(&mut tpl1, 0, 0);
        draw_cross(&mut img, 12, 16);
        draw_cross(&mut img, 72, 64);

        let mut tpl2 = Gray { data: vec![255.0; 16 * 16], width: 16, height: 16 };
        for i in 3..13 {
            tpl2.data[3 * 16 + i] = 0.0;
            tpl2.data[12 * 16 + i] = 0.0;
            tpl2.data[i * 16 + 3] = 0.0;
            tpl2.data[i * 16 + 12] = 0.0;
            img.data[(20 + 3) * 128 + (80 + i)] = 0.0;
            img.data[(20 + 12) * 128 + (80 + i)] = 0.0;
            img.data[(20 + i) * 128 + (80 + 3)] = 0.0;
            img.data[(20 + i) * 128 + (80 + 12)] = 0.0;
        }

        let opts = MatchOptions { sensitivity: 0.9, rotations: false, coarse: Some(2), limit: Some(100), max_candidates: Some(500) };
        let batch = match_templates_batch(&img, &[tpl1.clone(), tpl2.clone()], &opts);
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[0], match_template(&img, &tpl1, &opts));
        assert_eq!(batch[1], match_template(&img, &tpl2, &opts));
        assert_eq!(batch[0].len(), 2);
        assert_eq!(batch[1].len(), 1);
    }
}
