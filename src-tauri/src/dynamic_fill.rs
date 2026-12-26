//! Native Rust Dynamic Fill raster engine (§649, §1021-1022).
//!
//! Mirrors `src/engine/measure/dynamicFill.ts` with zero new Cargo dependencies:
//! Chebyshev gap-closing dilation, 4-connected iterative flood fill, Moore
//! clockwise outer boundary tracing, Douglas-Peucker ring simplification, and
//! outward angle-bisector offsetting.

use serde::{Deserialize, Serialize};
use tauri::ipc::Request;
use crate::raw_ipc;

pub const INK_EDGE_PX: f64 = 1.0;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FillOptions {
    pub gap_close: Option<i32>,
    pub outset: Option<f64>,
    pub simplify: Option<f64>,
    pub max_fraction: Option<f64>,
    pub min_pixels: Option<usize>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct FillResult {
    pub polygon: Option<Vec<Point>>,
    pub pixels: usize,
    pub failure: Option<&'static str>,
}

pub fn dilate_mask(mask: &[u8], width: usize, height: usize, r: i32) -> Vec<u8> {
    if r <= 0 {
        return mask.to_vec();
    }
    let len = width * height;
    let mut horiz = vec![0_u8; len];
    for y in 0..height {
        let row = y * width;
        let mut last = -1_000_000_000_i32;
        for x in 0..width {
            if mask[row + x] != 0 {
                last = x as i32;
            }
            if (x as i32) - last <= r {
                horiz[row + x] = 1;
            }
        }
        let mut next = 1_000_000_000_i32;
        for x in (0..width).rev() {
            if mask[row + x] != 0 {
                next = x as i32;
            }
            if next - (x as i32) <= r {
                horiz[row + x] = 1;
            }
        }
    }
    let mut out = vec![0_u8; len];
    for x in 0..width {
        let mut last = -1_000_000_000_i32;
        for y in 0..height {
            if horiz[y * width + x] != 0 {
                last = y as i32;
            }
            if (y as i32) - last <= r {
                out[y * width + x] = 1;
            }
        }
        let mut next = 1_000_000_000_i32;
        for y in (0..height).rev() {
            if horiz[y * width + x] != 0 {
                next = y as i32;
            }
            if next - (y as i32) <= r {
                out[y * width + x] = 1;
            }
        }
    }
    out
}

pub fn flood_fill(
    ink: &[u8],
    width: usize,
    height: usize,
    seed_x: f64,
    seed_y: f64,
    limit: usize,
) -> (Vec<u8>, usize, bool) {
    let mut mask = vec![0_u8; width * height];
    let sx = seed_x.round() as isize;
    let sy = seed_y.round() as isize;
    if sx < 0 || sy < 0 || sx >= width as isize || sy >= height as isize {
        return (mask, 0, false);
    }
    let start = (sy as usize) * width + (sx as usize);
    if ink[start] != 0 {
        return (mask, 0, false);
    }

    let mut stack = vec![start];
    mask[start] = 1;
    let mut pixels = 0_usize;
    while let Some(i) = stack.pop() {
        pixels += 1;
        if pixels > limit {
            return (mask, pixels, true);
        }
        let x = i % width;
        let y = i / width;
        if x > 0 {
            let j = i - 1;
            if mask[j] == 0 && ink[j] == 0 {
                mask[j] = 1;
                stack.push(j);
            }
        }
        if x + 1 < width {
            let j = i + 1;
            if mask[j] == 0 && ink[j] == 0 {
                mask[j] = 1;
                stack.push(j);
            }
        }
        if y > 0 {
            let j = i - width;
            if mask[j] == 0 && ink[j] == 0 {
                mask[j] = 1;
                stack.push(j);
            }
        }
        if y + 1 < height {
            let j = i + width;
            if mask[j] == 0 && ink[j] == 0 {
                mask[j] = 1;
                stack.push(j);
            }
        }
    }
    (mask, pixels, false)
}

pub fn trace_boundary(mask: &[u8], width: usize, height: usize) -> Vec<Point> {
    let Some(start) = mask.iter().position(|&v| v != 0) else {
        return Vec::new();
    };
    const N8: [(isize, isize); 8] = [
        (-1, 0), (-1, -1), (0, -1), (1, -1),
        (1, 0), (1, 1), (0, 1), (-1, 1),
    ];
    let sx = (start % width) as isize;
    let sy = (start / width) as isize;
    let mut out = vec![Point { x: sx as f64, y: sy as f64 }];
    let mut cx = sx;
    let mut cy = sy;
    let mut dir = 0_usize;
    let cap = width * height * 4 + 16;

    for _ in 0..cap {
        let mut moved = false;
        for k in 0..8 {
            let d = (dir + k) % 8;
            let nx = cx + N8[d].0;
            let ny = cy + N8[d].1;
            if nx >= 0
                && ny >= 0
                && nx < width as isize
                && ny < height as isize
                && mask[(ny as usize) * width + (nx as usize)] != 0
            {
                cx = nx;
                cy = ny;
                dir = (d + 6) % 8;
                out.push(Point { x: cx as f64, y: cy as f64 });
                moved = true;
                break;
            }
        }
        if !moved || (cx == sx && cy == sy) {
            break;
        }
    }
    out
}

fn seg_dist(p: Point, a: Point, b: Point) -> f64 {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let len2 = dx * dx + dy * dy;
    if len2 == 0.0 {
        return (p.x - a.x).hypot(p.y - a.y);
    }
    let t = (((p.x - a.x) * dx + (p.y - a.y) * dy) / len2).clamp(0.0, 1.0);
    (p.x - (a.x + t * dx)).hypot(p.y - (a.y + t * dy))
}

fn simplify_chain(pts: &[Point], tol: f64) -> Vec<Point> {
    if pts.len() < 3 {
        return pts.to_vec();
    }
    let a = pts[0];
    let b = pts[pts.len() - 1];
    let mut max_d = -1.0_f64;
    let mut idx = 0_usize;
    for (i, &pt) in pts.iter().enumerate().take(pts.len() - 1).skip(1) {
        let d = seg_dist(pt, a, b);
        if d > max_d {
            max_d = d;
            idx = i;
        }
    }
    if max_d <= tol {
        return vec![a, b];
    }
    let mut left = simplify_chain(&pts[..=idx], tol);
    let right = simplify_chain(&pts[idx..], tol);
    left.pop();
    left.extend(right);
    left
}

pub fn simplify_ring(ring: &[Point], tol: f64) -> Vec<Point> {
    if ring.len() < 4 {
        return ring.to_vec();
    }
    let pts = if ring.len() > 1 && ring[0] == ring[ring.len() - 1] {
        &ring[..ring.len() - 1]
    } else {
        ring
    };
    if pts.len() < 4 {
        return pts.to_vec();
    }
    let mut far = 0_usize;
    let mut far_d = -1.0_f64;
    for (i, &pt) in pts.iter().enumerate().skip(1) {
        let d = (pt.x - pts[0].x).hypot(pt.y - pts[0].y);
        if d > far_d {
            far_d = d;
            far = i;
        }
    }
    let mut first = simplify_chain(&pts[..=far], tol);
    let mut second_in = pts[far..].to_vec();
    second_in.push(pts[0]);
    let mut second = simplify_chain(&second_in, tol);
    first.pop();
    second.pop();
    first.extend(second);
    if first.len() >= 3 { first } else { pts.to_vec() }
}

fn ring_area2(ring: &[Point]) -> f64 {
    let mut s = 0.0_f64;
    let n = ring.len();
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        s += a.x * b.y - b.x * a.y;
    }
    s
}

fn edge_normal(a: Point, b: Point, sign: f64) -> Point {
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    let len = dx.hypot(dy);
    let d = if len == 0.0 { 1.0 } else { len };
    Point { x: (dy / d) * sign, y: (-dx / d) * sign }
}

pub fn outset_ring(ring: &[Point], d: f64) -> Vec<Point> {
    if d == 0.0 || ring.len() < 3 {
        return ring.to_vec();
    }
    let sign = if ring_area2(ring) > 0.0 { 1.0 } else { -1.0 };
    let n = ring.len();
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let p = ring[i];
        let prev = ring[(i + n - 1) % n];
        let next = ring[(i + 1) % n];
        let n1 = edge_normal(prev, p, sign);
        let n2 = edge_normal(p, next, sign);
        let mut nx = n1.x + n2.x;
        let mut ny = n1.y + n2.y;
        let len = nx.hypot(ny);
        if len < 1e-9 {
            out.push(p);
            continue;
        }
        nx /= len;
        ny /= len;
        out.push(Point { x: p.x + nx * d, y: p.y + ny * d });
    }
    out
}

pub fn dynamic_fill_from_ink(
    raw_ink: &[u8],
    width: usize,
    height: usize,
    seed_x: f64,
    seed_y: f64,
    opts: &FillOptions,
) -> FillResult {
    let gap_close = opts.gap_close.unwrap_or(2);
    let outset = opts.outset.unwrap_or((gap_close as f64) + INK_EDGE_PX);
    let simplify = opts.simplify.unwrap_or(1.5);
    let max_fraction = opts.max_fraction.unwrap_or(0.6);
    let min_pixels = opts.min_pixels.unwrap_or(64);

    if seed_x < 0.0 || seed_y < 0.0 || seed_x >= width as f64 || seed_y >= height as f64 {
        return FillResult { polygon: None, pixels: 0, failure: Some("out-of-bounds") };
    }
    let ink = if gap_close > 0 { dilate_mask(raw_ink, width, height, gap_close) } else { raw_ink.to_vec() };
    let si = (seed_y.round() as usize) * width + (seed_x.round() as usize);
    if si >= ink.len() || ink[si] != 0 {
        return FillResult { polygon: None, pixels: 0, failure: Some("seed-on-ink") };
    }

    let limit = ((width * height) as f64 * max_fraction).floor() as usize;
    let (mask, pixels, hit_limit) = flood_fill(&ink, width, height, seed_x, seed_y, limit);
    if hit_limit {
        return FillResult { polygon: None, pixels, failure: Some("leaked") };
    }
    if pixels < min_pixels {
        return FillResult { polygon: None, pixels, failure: Some("too-small") };
    }
    let ring = trace_boundary(&mask, width, height);
    let simplified = simplify_ring(&ring, simplify);
    if simplified.len() < 3 {
        return FillResult { polygon: None, pixels, failure: Some("too-small") };
    }
    let poly = if outset > 0.0 { outset_ring(&simplified, outset) } else { simplified };
    FillResult { polygon: Some(poly), pixels, failure: None }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FillHeader {
    width: usize,
    height: usize,
    seed_x: f64,
    seed_y: f64,
    options: FillOptions,
}

#[tauri::command]
pub fn measure_dynamic_fill(req: Request<'_>) -> Result<FillResult, String> {
    let raw = raw_ipc::raw_body(&req)?;
    let meta: FillHeader = raw_ipc::header_json(&req, "x-opts")?;
    let expected = meta.width.checked_mul(meta.height).ok_or("dimensions overflow")?;
    if raw.len() != expected {
        return Err(format!("ink mask length mismatch: got {}, expected {expected}", raw.len()));
    }
    Ok(dynamic_fill_from_ink(raw, meta.width, meta.height, meta.seed_x, meta.seed_y, &meta.options))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draw_box(ink: &mut [u8], w: usize, x0: usize, y0: usize, x1: usize, y1: usize) {
        for x in x0..=x1 {
            ink[y0 * w + x] = 1;
            ink[y1 * w + x] = 1;
        }
        for y in y0..=y1 {
            ink[y * w + x0] = 1;
            ink[y * w + x1] = 1;
        }
    }

    #[test]
    fn dynamic_fill_finds_closed_room_and_reports_seed_on_ink() {
        let (w, h) = (120, 100);
        let mut ink = vec![0_u8; w * h];
        draw_box(&mut ink, w, 20, 20, 90, 80);
        let opts = FillOptions {
            gap_close: Some(2),
            outset: None,
            simplify: Some(1.5),
            max_fraction: Some(0.6),
            min_pixels: Some(64),
        };
        let ok = dynamic_fill_from_ink(&ink, w, h, 55.0, 50.0, &opts);
        assert_eq!(ok.failure, None);
        assert!(ok.pixels > 3000);
        let poly = ok.polygon.unwrap();
        assert!(poly.len() >= 4 && poly.len() <= 12);

        let on_wall = dynamic_fill_from_ink(&ink, w, h, 20.0, 50.0, &opts);
        assert_eq!(on_wall.failure, Some("seed-on-ink"));
    }

    #[test]
    fn dynamic_fill_detects_leak_through_open_doorway() {
        let (w, h) = (100, 100);
        let ink = vec![0_u8; w * h];
        let opts = FillOptions {
            gap_close: Some(0),
            outset: Some(0.0),
            simplify: Some(1.5),
            max_fraction: Some(0.6),
            min_pixels: Some(64),
        };
        let leaked = dynamic_fill_from_ink(&ink, w, h, 50.0, 50.0, &opts);
        assert_eq!(leaked.failure, Some("leaked"));
    }
}
