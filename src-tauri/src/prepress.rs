//! Native Rust prepress pixel-analysis & plate-separation compute module.
//!
//! Mirrors `src/engine/print/inkCoverage.ts` for exact numerical parity while
//! moving heavy RGBA loops (CMYK/TAC sampling, trap/knockout edge detection,
//! plate separation & overprint rendering, and TAC heatmap generation) off the
//! JS main thread on desktop builds. Web builds (`redline.amalgative.com`) keep
//! the identical pure-TS fallback in `inkCoverage.ts`.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use tauri::ipc::{Request, Response};
use crate::raw_ipc;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlateChannelMetrics {
    pub mean_pct: f64,
    pub peak_pct: f64,
    pub covered_area_pct: f64,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PlateBreakdown {
    pub c: PlateChannelMetrics,
    pub m: PlateChannelMetrics,
    pub y: PlateChannelMetrics,
    pub k: PlateChannelMetrics,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InkCoverageReport {
    pub avg_c: f64,
    pub avg_m: f64,
    pub avg_y: f64,
    pub avg_k: f64,
    pub max_tac_pct: f64,
    pub over_limit_pct: f64,
    pub limit_pct: f64,
    pub sample_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub plate_breakdown: Option<PlateBreakdown>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrapRiskReport {
    pub sampled_edges: usize,
    pub risk_edge_count: usize,
    pub risk_pct: f64,
    pub worst_pair: Option<String>,
    pub suggested_trap_pt: f64,
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct PlateVisibility {
    pub c: bool,
    pub m: bool,
    pub y: bool,
    pub k: bool,
}

#[inline]
fn round1(n: f64) -> f64 {
    (n * 10.0).round() / 10.0
}

#[inline]
fn round2(n: f64) -> f64 {
    (n * 100.0).round() / 100.0
}

#[inline]
fn composite_white(r: u8, g: u8, b: u8, a: u8) -> (u8, u8, u8) {
    let alpha = (a as f64) / 255.0;
    let inv = 1.0 - alpha;
    (
        ((r as f64) * alpha + 255.0 * inv).round() as u8,
        ((g as f64) * alpha + 255.0 * inv).round() as u8,
        ((b as f64) * alpha + 255.0 * inv).round() as u8,
    )
}

/// Convert an opaque sRGB byte triple `(r, g, b)` to device-agnostic CMYK + TAC (`0..100`, `tac 0..400`).
#[inline]
pub fn rgb_to_cmyk(r: u8, g: u8, b: u8) -> (f64, f64, f64, f64, f64) {
    let rn = (r as f64) / 255.0;
    let gn = (g as f64) / 255.0;
    let bn = (b as f64) / 255.0;
    let k = 1.0 - rn.max(gn).max(bn);
    if k >= 1.0 - 1e-6 {
        return (0.0, 0.0, 0.0, 100.0, 100.0);
    }
    let denom = 1.0 - k;
    let c = ((denom - rn) / denom) * 100.0;
    let m = ((denom - gn) / denom) * 100.0;
    let y = ((denom - bn) / denom) * 100.0;
    let k_pct = k * 100.0;
    (c, m, y, k_pct, c + m + y + k_pct)
}

pub fn analyze_ink_coverage(
    rgba: &[u8],
    width: usize,
    height: usize,
    limit_pct: f64,
    max_samples: usize,
) -> InkCoverageReport {
    let total_pixels = width.saturating_mul(height);
    if total_pixels == 0 || rgba.len() < 4 {
        return InkCoverageReport {
            avg_c: 0.0,
            avg_m: 0.0,
            avg_y: 0.0,
            avg_k: 0.0,
            max_tac_pct: 0.0,
            over_limit_pct: 0.0,
            limit_pct,
            sample_count: 0,
            plate_breakdown: None,
        };
    }
    let available = total_pixels.min(rgba.len() / 4);
    let step = (available / max_samples.max(1)).max(1);

    let (mut sum_c, mut sum_m, mut sum_y, mut sum_k) = (0.0, 0.0, 0.0, 0.0);
    let (mut peak_c, mut peak_m, mut peak_y, mut peak_k) = (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64);
    let (mut cov_c, mut cov_m, mut cov_y, mut cov_k) = (0_usize, 0_usize, 0_usize, 0_usize);
    let mut max_tac = 0.0_f64;
    let mut over = 0_usize;
    let mut samples = 0_usize;

    let mut i = 0_usize;
    while i < available {
        let off = i * 4;
        let (r, g, b) = composite_white(rgba[off], rgba[off + 1], rgba[off + 2], rgba[off + 3]);
        let (c, m, y, k, tac) = rgb_to_cmyk(r, g, b);
        sum_c += c;
        sum_m += m;
        sum_y += y;
        sum_k += k;
        if c > peak_c { peak_c = c; }
        if m > peak_m { peak_m = m; }
        if y > peak_y { peak_y = y; }
        if k > peak_k { peak_k = k; }
        if c > 1.0 { cov_c += 1; }
        if m > 1.0 { cov_m += 1; }
        if y > 1.0 { cov_y += 1; }
        if k > 1.0 { cov_k += 1; }
        if tac > max_tac { max_tac = tac; }
        if tac > limit_pct { over += 1; }
        samples += 1;
        i += step;
    }

    let sf = samples as f64;
    InkCoverageReport {
        avg_c: round1(sum_c / sf),
        avg_m: round1(sum_m / sf),
        avg_y: round1(sum_y / sf),
        avg_k: round1(sum_k / sf),
        max_tac_pct: round1(max_tac),
        over_limit_pct: round1((over as f64 / sf) * 100.0),
        limit_pct,
        sample_count: samples,
        plate_breakdown: Some(PlateBreakdown {
            c: PlateChannelMetrics {
                mean_pct: round1(sum_c / sf),
                peak_pct: round1(peak_c),
                covered_area_pct: round1((cov_c as f64 / sf) * 100.0),
            },
            m: PlateChannelMetrics {
                mean_pct: round1(sum_m / sf),
                peak_pct: round1(peak_m),
                covered_area_pct: round1((cov_m as f64 / sf) * 100.0),
            },
            y: PlateChannelMetrics {
                mean_pct: round1(sum_y / sf),
                peak_pct: round1(peak_y),
                covered_area_pct: round1((cov_y as f64 / sf) * 100.0),
            },
            k: PlateChannelMetrics {
                mean_pct: round1(sum_k / sf),
                peak_pct: round1(peak_k),
                covered_area_pct: round1((cov_k as f64 / sf) * 100.0),
            },
        }),
    }
}

#[inline]
fn dominant_ink(c: f64, m: f64, y: f64, k: f64) -> &'static str {
    let peak = c.max(m).max(y).max(k);
    if peak < 10.0 { return "Paper"; }
    if k == peak && k >= 35.0 { return "K"; }
    if c == peak { return "C"; }
    if m == peak { return "M"; }
    if y == peak { return "Y"; }
    "K"
}

fn trap_hazard_pair(
    a: (f64, f64, f64, f64, f64),
    b: (f64, f64, f64, f64, f64),
    threshold_pct: f64,
) -> Option<String> {
    let da = dominant_ink(a.0, a.1, a.2, a.3);
    let db = dominant_ink(b.0, b.1, b.2, b.3);
    if da == db { return None; }
    let diff = (a.0 - b.0).abs() + (a.1 - b.1).abs() + (a.2 - b.2).abs() + (a.3 - b.3).abs();
    if diff < threshold_pct { return None; }
    let a_rich = a.0 + a.1 + a.2 + a.3 >= 45.0;
    let b_rich = b.0 + b.1 + b.2 + b.3 >= 45.0;
    if !a_rich && !b_rich { return None; }
    if da == "Paper" || db == "Paper" {
        let rich = if da == "Paper" { b } else { a };
        let ink = if da == "Paper" { db } else { da };
        let active_plates = [rich.0, rich.1, rich.2, rich.3].iter().filter(|&&v| v >= 20.0).count();
        if active_plates < 2 { return None; }
        return Some(format!("{ink}↔Paper"));
    }
    if da < db {
        Some(format!("{da}↔{db}"))
    } else {
        Some(format!("{db}↔{da}"))
    }
}

pub fn analyze_trap_risks(
    rgba: &[u8],
    width: usize,
    height: usize,
    threshold_pct: f64,
) -> TrapRiskReport {
    let needed = width.saturating_mul(height).saturating_mul(4);
    if width < 2 || height < 2 || rgba.len() < needed {
        return TrapRiskReport {
            sampled_edges: 0,
            risk_edge_count: 0,
            risk_pct: 0.0,
            worst_pair: None,
            suggested_trap_pt: 0.15,
        };
    }

    let sample_at = |x: usize, y: usize| -> (f64, f64, f64, f64, f64) {
        let off = (y * width + x) * 4;
        let (r, g, b) = composite_white(rgba[off], rgba[off + 1], rgba[off + 2], rgba[off + 3]);
        rgb_to_cmyk(r, g, b)
    };

    let scan_rows = |y0: usize, y1: usize| -> (usize, usize, HashMap<String, usize>) {
        let mut local_pairs: HashMap<String, usize> = HashMap::new();
        let mut local_sampled = 0_usize;
        let mut local_risk = 0_usize;
        for y in y0..y1 {
            for x in 0..width {
                let cur = sample_at(x, y);
                if x + 1 < width {
                    local_sampled += 1;
                    if let Some(pair) = trap_hazard_pair(cur, sample_at(x + 1, y), threshold_pct) {
                        local_risk += 1;
                        *local_pairs.entry(pair).or_insert(0) += 1;
                    }
                }
                if y + 1 < height {
                    local_sampled += 1;
                    if let Some(pair) = trap_hazard_pair(cur, sample_at(x, y + 1), threshold_pct) {
                        local_risk += 1;
                        *local_pairs.entry(pair).or_insert(0) += 1;
                    }
                }
            }
        }
        (local_sampled, local_risk, local_pairs)
    };

    let n_threads = if width * height >= 262_144 { raw_ipc::thread_count(height, 32) } else { 1 };
    let (sampled_edges, risk_edge_count, pair_counts) = if n_threads <= 1 {
        scan_rows(0, height)
    } else {
        let strip = (height + n_threads - 1) / n_threads;
        std::thread::scope(|s| {
            let handles: Vec<_> = (0..n_threads)
                .filter_map(|i| {
                    let y0 = i * strip;
                    if y0 >= height { return None; }
                    let y1 = (y0 + strip).min(height);
                    Some(s.spawn(move || scan_rows(y0, y1)))
                })
                .collect();
            let mut total_sampled = 0_usize;
            let mut total_risk = 0_usize;
            let mut merged: HashMap<String, usize> = HashMap::new();
            for h in handles {
                if let Ok((se, re, lp)) = h.join() {
                    total_sampled += se;
                    total_risk += re;
                    for (k, v) in lp {
                        *merged.entry(k).or_insert(0) += v;
                    }
                }
            }
            (total_sampled, total_risk, merged)
        })
    };

    let mut worst_pair: Option<String> = None;
    let mut worst_count = 0_usize;
    for (pair, count) in pair_counts {
        if count > worst_count || (count == worst_count && worst_pair.as_deref().map_or(true, |w| pair.as_str() < w)) {
            worst_count = count;
            worst_pair = Some(pair);
        }
    }

    let risk_pct = if sampled_edges > 0 {
        round1((risk_edge_count as f64 / sampled_edges as f64) * 100.0)
    } else {
        0.0
    };
    let suggested_trap_pt = if risk_pct >= 2.0 {
        0.25
    } else if risk_pct >= 0.5 {
        0.20
    } else {
        0.15
    };

    TrapRiskReport {
        sampled_edges,
        risk_edge_count,
        risk_pct,
        worst_pair,
        suggested_trap_pt: round2(suggested_trap_pt),
    }
}

pub fn render_plate_preview_rgba(
    rgba: &[u8],
    width: usize,
    height: usize,
    plates: PlateVisibility,
    overprint: bool,
    highlight_tac_limit: Option<f64>,
) -> Vec<u8> {
    let total = width.saturating_mul(height);
    let len = (total.saturating_mul(4)).min(rgba.len() - (rgba.len() % 4));
    let mut out = vec![0_u8; len];
    let limit = highlight_tac_limit.filter(|&v| v > 0.0);

    let process = |src: &[u8], dst: &mut [u8]| {
        let mut off = 0_usize;
        while off < dst.len() {
            let (r_in, g_in, b_in) = composite_white(src[off], src[off + 1], src[off + 2], src[off + 3]);
            let (c, m, y, k, tac) = rgb_to_cmyk(r_in, g_in, b_in);
            if let Some(lim) = limit {
                if tac > lim {
                    dst[off] = 255;
                    dst[off + 1] = 0;
                    dst[off + 2] = 220;
                    dst[off + 3] = 255;
                    off += 4;
                    continue;
                }
            }
            let cn = if plates.c { c / 100.0 } else { 0.0 };
            let mn = if plates.m { m / 100.0 } else { 0.0 };
            let yn = if plates.y { y / 100.0 } else { 0.0 };
            let kn = if plates.k { k / 100.0 } else { 0.0 };
            let k_factor = if overprint && kn > 0.05 && cn + mn + yn > 0.15 {
                1.0 - (kn * 1.15).min(1.0)
            } else {
                1.0 - kn
            };
            dst[off] = (255.0 * (1.0 - cn) * k_factor).round() as u8;
            dst[off + 1] = (255.0 * (1.0 - mn) * k_factor).round() as u8;
            dst[off + 2] = (255.0 * (1.0 - yn) * k_factor).round() as u8;
            dst[off + 3] = 255;
            off += 4;
        }
    };

    let n_threads = if total >= 262_144 && width > 0 { raw_ipc::thread_count(height, 32) } else { 1 };
    if n_threads <= 1 {
        process(&rgba[..len], &mut out);
    } else {
        let row_bytes = width * 4;
        let strip_bytes = ((height + n_threads - 1) / n_threads) * row_bytes;
        std::thread::scope(|s| {
            for (src_c, dst_c) in rgba[..len].chunks(strip_bytes).zip(out.chunks_mut(strip_bytes)) {
                s.spawn(move || process(src_c, dst_c));
            }
        });
    }
    out
}

pub fn render_tac_heatmap_rgba(
    rgba: &[u8],
    width: usize,
    height: usize,
    limit_pct: f64,
) -> Vec<u8> {
    let total = width.saturating_mul(height);
    let len = (total.saturating_mul(4)).min(rgba.len() - (rgba.len() % 4));
    let mut out = vec![0_u8; len];
    let limit = limit_pct.max(1.0);
    let denom = (400.0 - limit).max(1.0);

    let process = |src: &[u8], dst: &mut [u8]| {
        let mut off = 0_usize;
        while off < dst.len() {
            let a = (src[off + 3] as f64) / 255.0;
            if a <= 0.01 {
                off += 4;
                continue;
            }
            let (r_in, g_in, b_in) = composite_white(src[off], src[off + 1], src[off + 2], src[off + 3]);
            let (_, _, _, _, tac) = rgb_to_cmyk(r_in, g_in, b_in);
            if tac > limit {
                let over_ratio = ((tac - limit) / denom).min(1.0);
                dst[off] = 255;
                dst[off + 1] = (40.0 * (1.0 - over_ratio)).round() as u8;
                dst[off + 2] = (210.0 * (1.0 - over_ratio * 0.6)).round() as u8;
                dst[off + 3] = (110.0 + 95.0 * over_ratio).round() as u8;
            }
            off += 4;
        }
    };

    let n_threads = if total >= 262_144 && width > 0 { raw_ipc::thread_count(height, 32) } else { 1 };
    if n_threads <= 1 {
        process(&rgba[..len], &mut out);
    } else {
        let row_bytes = width * 4;
        let strip_bytes = ((height + n_threads - 1) / n_threads) * row_bytes;
        std::thread::scope(|s| {
            for (src_c, dst_c) in rgba[..len].chunks(strip_bytes).zip(out.chunks_mut(strip_bytes)) {
                s.spawn(move || process(src_c, dst_c));
            }
        });
    }
    out
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlatePreviewHeader {
    width: usize,
    height: usize,
    plates: PlateVisibility,
    overprint: bool,
    highlight_tac_limit: Option<f64>,
}

#[tauri::command]
pub fn prepress_analyze_ink(req: Request<'_>) -> Result<InkCoverageReport, String> {
    let rgba = raw_ipc::raw_body(&req)?;
    let width = raw_ipc::header_usize(&req, "x-width")?;
    let height = raw_ipc::header_usize(&req, "x-height")?;
    let limit_pct = raw_ipc::header_f64(&req, "x-limit-pct")?;
    let max_samples = raw_ipc::header_usize(&req, "x-max-samples")?;
    Ok(analyze_ink_coverage(rgba, width, height, limit_pct, max_samples))
}

#[tauri::command]
pub fn prepress_analyze_trap(req: Request<'_>) -> Result<TrapRiskReport, String> {
    let rgba = raw_ipc::raw_body(&req)?;
    let width = raw_ipc::header_usize(&req, "x-width")?;
    let height = raw_ipc::header_usize(&req, "x-height")?;
    let threshold_pct = raw_ipc::header_f64(&req, "x-threshold-pct")?;
    Ok(analyze_trap_risks(rgba, width, height, threshold_pct))
}

#[tauri::command]
pub fn prepress_render_plates(req: Request<'_>) -> Result<Response, String> {
    let rgba = raw_ipc::raw_body(&req)?;
    let opts: PlatePreviewHeader = raw_ipc::header_json(&req, "x-opts")?;
    let out = render_plate_preview_rgba(
        rgba,
        opts.width,
        opts.height,
        opts.plates,
        opts.overprint,
        opts.highlight_tac_limit,
    );
    Ok(Response::new(out))
}

#[tauri::command]
pub fn prepress_render_tac_heatmap(req: Request<'_>) -> Result<Response, String> {
    let rgba = raw_ipc::raw_body(&req)?;
    let width = raw_ipc::header_usize(&req, "x-width")?;
    let height = raw_ipc::header_usize(&req, "x-height")?;
    let limit_pct = raw_ipc::header_f64(&req, "x-limit-pct")?;
    let out = render_tac_heatmap_rgba(rgba, width, height, limit_pct);
    Ok(Response::new(out))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rgb_to_cmyk_matches_primaries_and_black() {
        assert_eq!(rgb_to_cmyk(0, 0, 0), (0.0, 0.0, 0.0, 100.0, 100.0));
        assert_eq!(rgb_to_cmyk(255, 255, 255), (0.0, 0.0, 0.0, 0.0, 0.0));
        let (c, m, y, k, tac) = rgb_to_cmyk(0, 255, 255);
        assert!((c - 100.0).abs() < 1e-6 && m.abs() < 1e-6 && y.abs() < 1e-6 && k.abs() < 1e-6);
        assert!((tac - 100.0).abs() < 1e-6);
    }

    #[test]
    fn analyze_ink_coverage_detects_over_limit_and_handles_empty() {
        let rgba = [
            255, 255, 255, 255, // paper (TAC 0)
            40, 20, 10, 255,    // rich dark (TAC > 200)
            0, 255, 255, 255,   // cyan (100)
            255, 0, 255, 255,   // magenta (100)
        ];
        let rep = analyze_ink_coverage(&rgba, 2, 2, 200.0, 100);
        assert_eq!(rep.sample_count, 4);
        assert!(rep.max_tac_pct > 200.0);
        assert_eq!(rep.over_limit_pct, 25.0);
        assert!(rep.plate_breakdown.is_some());

        let empty = analyze_ink_coverage(&[], 0, 0, 300.0, 100);
        assert_eq!(empty.sample_count, 0);
    }

    #[test]
    fn analyze_trap_risks_flags_contrasting_plate_edges() {
        let src = [
            0, 255, 255, 255,   // cyan
            255, 255, 0, 255,   // yellow
            255, 0, 255, 255,   // magenta
            255, 255, 255, 255, // paper
        ];
        let rep = analyze_trap_risks(&src, 2, 2, 85.0);
        assert_eq!(rep.sampled_edges, 4);
        assert!(rep.risk_edge_count >= 1);
        assert!(rep.worst_pair.is_some());

        let white = [255_u8; 16];
        assert_eq!(analyze_trap_risks(&white, 2, 2, 85.0).risk_edge_count, 0);
    }

    #[test]
    fn plate_preview_and_tac_heatmap_preserve_dimensions() {
        let src = [40, 20, 10, 255, 255, 255, 255, 255];
        let plates = render_plate_preview_rgba(
            &src,
            2,
            1,
            PlateVisibility { c: true, m: false, y: true, k: true },
            true,
            Some(200.0),
        );
        assert_eq!(plates.len(), 8);
        assert_eq!(&plates[0..4], &[255, 0, 220, 255]); // TAC highlight

        let heat = render_tac_heatmap_rgba(&src, 2, 1, 200.0);
        assert_eq!(heat.len(), 8);
        assert!(heat[3] > 0);
        assert_eq!(heat[7], 0); // paper stays transparent
    }
}
