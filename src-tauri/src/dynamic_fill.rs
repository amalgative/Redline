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

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSegmentOptions {
    pub gap_close: Option<i32>,
    pub outset: Option<f64>,
    pub simplify: Option<f64>,
    pub max_room_fraction: Option<f64>,
    pub min_room_pixels: Option<usize>,
    pub max_rooms: Option<usize>,
    pub min_solidity: Option<f64>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SegmentedRoom {
    pub polygon: Vec<Point>,
    pub pixels: usize,
    pub bbox: [usize; 4],
    pub opening_gaps: usize,
}

/// Segment all enclosed rooms on a floor-plan raster in a single O(W×H) pass
/// over the dilated ink mask, rejecting border-touching exterior margins,
/// tiny text holes, and thin titleblock slivers, then tracing polygons in
/// parallel across worker threads.
pub fn segment_rooms_from_ink(
    raw_ink: &[u8],
    width: usize,
    height: usize,
    opts: &RoomSegmentOptions,
) -> Vec<SegmentedRoom> {
    if width < 16 || height < 16 || raw_ink.len() != width * height {
        return Vec::new();
    }
    let gap_close = opts.gap_close.unwrap_or(2);
    let outset = opts.outset.unwrap_or((gap_close as f64) + INK_EDGE_PX);
    let simplify = opts.simplify.unwrap_or(1.5);
    let max_fraction = opts.max_room_fraction.unwrap_or(0.32).clamp(0.02, 0.95);
    let min_pixels = opts.min_room_pixels.unwrap_or(2400).max(64);
    let max_rooms = opts.max_rooms.unwrap_or(60).clamp(1, 200);
    let min_solidity = opts.min_solidity.unwrap_or(0.18).clamp(0.05, 0.95);
    let max_pixels = ((width * height) as f64 * max_fraction).floor() as usize;

    let ink = if gap_close > 0 {
        dilate_mask(raw_ink, width, height, gap_close)
    } else {
        raw_ink.to_vec()
    };

    let len = width * height;
    let mut visited = vec![0_u8; len];
    let mut stack = Vec::<usize>::with_capacity(4096);

    struct Comp {
        pixels: Vec<usize>,
        min_x: usize,
        min_y: usize,
        max_x: usize,
        max_y: usize,
        opening_gaps: usize,
    }
    let mut comps = Vec::<Comp>::new();

    for start in 0..len {
        if ink[start] != 0 || visited[start] != 0 {
            continue;
        }
        visited[start] = 1;
        stack.clear();
        stack.push(start);
        let mut pts = Vec::<usize>::new();
        let mut touches_border = false;
        let mut min_x = width;
        let mut min_y = height;
        let mut max_x = 0_usize;
        let mut max_y = 0_usize;
        let mut gap_pixels = 0_usize;

        while let Some(i) = stack.pop() {
            let x = i % width;
            let y = i / width;
            if x == 0 || y == 0 || x + 1 == width || y + 1 == height {
                touches_border = true;
            }
            if x < min_x { min_x = x; }
            if x > max_x { max_x = x; }
            if y < min_y { min_y = y; }
            if y > max_y { max_y = y; }
            pts.push(i);

            let nbrs = [
                if x > 0 { Some(i - 1) } else { None },
                if x + 1 < width { Some(i + 1) } else { None },
                if y > 0 { Some(i - width) } else { None },
                if y + 1 < height { Some(i + width) } else { None },
            ];
            for n in nbrs.into_iter().flatten() {
                if ink[n] == 0 {
                    if visited[n] == 0 {
                        visited[n] = 1;
                        stack.push(n);
                    }
                } else if raw_ink[n] == 0 {
                    // Boundary pixel sealed by dilation (likely a doorway/opening gap).
                    gap_pixels += 1;
                }
            }
        }

        if touches_border {
            continue;
        }
        let count = pts.len();
        if count < min_pixels || count > max_pixels {
            continue;
        }
        let bw = max_x - min_x + 1;
        let bh = max_y - min_y + 1;
        if bw < 16 || bh < 16 {
            continue;
        }
        let solidity = (count as f64) / ((bw * bh) as f64);
        if solidity < min_solidity {
            continue;
        }
        // Approximate distinct opening gap clusters along perimeter.
        let gap_cluster_span = ((gap_close.max(1) * 4) as usize).max(6);
        let opening_gaps = if gap_pixels >= gap_cluster_span {
            (gap_pixels / (gap_cluster_span * 2)).clamp(1, 12)
        } else {
            0
        };
        comps.push(Comp {
            pixels: pts,
            min_x,
            min_y,
            max_x,
            max_y,
            opening_gaps,
        });
    }

    comps.sort_by(|a, b| b.pixels.len().cmp(&a.pixels.len()));
    comps.truncate(max_rooms);

    let trace_one = |c: &Comp| -> Option<SegmentedRoom> {
        let bw = c.max_x - c.min_x + 1;
        let bh = c.max_y - c.min_y + 1;
        let pad = 1_usize;
        let lw = bw + pad * 2;
        let lh = bh + pad * 2;
        let mut local_mask = vec![0_u8; lw * lh];
        for &idx in &c.pixels {
            let x = (idx % width) - c.min_x + pad;
            let y = (idx / width) - c.min_y + pad;
            local_mask[y * lw + x] = 1;
        }
        let ring = trace_boundary(&local_mask, lw, lh);
        let simplified = simplify_ring(&ring, simplify);
        if simplified.len() < 3 {
            return None;
        }
        let mut poly = if outset > 0.0 { outset_ring(&simplified, outset) } else { simplified };
        let ox = (c.min_x as f64) - (pad as f64);
        let oy = (c.min_y as f64) - (pad as f64);
        for p in &mut poly {
            p.x += ox;
            p.y += oy;
        }
        Some(SegmentedRoom {
            polygon: poly,
            pixels: c.pixels.len(),
            bbox: [c.min_x, c.min_y, bw, bh],
            opening_gaps: c.opening_gaps,
        })
    };

    let threads = raw_ipc::thread_count(comps.len(), 2);
    if threads > 1 && width * height >= 65_536 {
        let chunk_size = (comps.len() + threads - 1) / threads;
        let parts: Vec<Vec<SegmentedRoom>> = std::thread::scope(|s| {
            let handles: Vec<_> = comps
                .chunks(chunk_size)
                .map(|chunk| s.spawn(move || chunk.iter().filter_map(trace_one).collect::<Vec<_>>()))
                .collect();
            handles.into_iter().map(|h| h.join().unwrap_or_default()).collect()
        });
        parts.into_iter().flatten().collect()
    } else {
        comps.iter().filter_map(trace_one).collect()
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SegmentRoomsHeader {
    width: usize,
    height: usize,
    options: RoomSegmentOptions,
}

#[tauri::command]
pub fn measure_segment_rooms(req: Request<'_>) -> Result<Vec<SegmentedRoom>, String> {
    let raw = raw_ipc::raw_body(&req)?;
    let meta: SegmentRoomsHeader = raw_ipc::header_json(&req, "x-opts")?;
    let expected = meta.width.checked_mul(meta.height).ok_or("dimensions overflow")?;
    if raw.len() != expected {
        return Err(format!("ink mask length mismatch: got {}, expected {expected}", raw.len()));
    }
    Ok(segment_rooms_from_ink(raw, meta.width, meta.height, &meta.options))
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

    #[test]
    fn segment_rooms_finds_multiple_rooms_rejects_exterior_and_slivers() {
        let (w, h) = (240, 160);
        let mut ink = vec![0_u8; w * h];
        // Room A: 60x60 with a 3px doorway gap sealed by gap_close=2
        draw_box(&mut ink, w, 15, 20, 75, 80);
        for x in 42..=44 {
            ink[80 * w + x] = 0;
        }
        // Room B: 50x50 closed
        draw_box(&mut ink, w, 90, 20, 140, 70);
        // Room C: 70x45 closed
        draw_box(&mut ink, w, 155, 20, 225, 65);
        // Thin sliver (should be rejected: height = 8 < 16)
        draw_box(&mut ink, w, 15, 110, 180, 118);

        let opts = RoomSegmentOptions {
            gap_close: Some(2),
            outset: None,
            simplify: Some(1.5),
            max_room_fraction: Some(0.32),
            min_room_pixels: Some(400),
            max_rooms: Some(20),
            min_solidity: Some(0.18),
        };
        let rooms = segment_rooms_from_ink(&ink, w, h, &opts);
        assert_eq!(rooms.len(), 3);
        assert!(rooms[0].pixels >= rooms[1].pixels);
        assert!(rooms.iter().all(|r| r.polygon.len() >= 4));
        assert!(rooms.iter().any(|r| r.opening_gaps >= 1));
    }
}
