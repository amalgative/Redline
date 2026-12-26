//! Native Rust IFC (ISO 10303-21 STEP) 3D geometry tessellator.
//!
//! Mirrors `src/engine/model3d/ifcGeometry.ts` with zero new Cargo dependencies
//! and returns a single zero-base64 packed binary `tauri::ipc::Response`:
//!   `[header_json_len u32 LE][header_json UTF-8][positions f32 LE][normals f32 LE][indices u32 LE]`
//!
//! Web builds (`redline.amalgative.com`) keep the identical pure-TS
//! `ifcGeometry.worker.ts` path seamlessly.

use crate::raw_ipc;
use crate::step::{self, StepEntity, StepFile, StepValue};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use tauri::ipc::{Request, Response};

type Vec2 = [f64; 2];
type Vec3 = [f64; 3];
type Mat4 = [f64; 16];

const IDENT4: Mat4 = [
    1.0, 0.0, 0.0, 0.0,
    0.0, 1.0, 0.0, 0.0,
    0.0, 0.0, 1.0, 0.0,
    0.0, 0.0, 0.0, 1.0,
];

#[derive(Debug, Clone, Default)]
struct RawMesh {
    positions: Vec<f64>,
    indices: Vec<usize>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IfcStoreyInfo {
    pub node_id: String,
    pub label: String,
    pub elevation: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IfcPartHeader {
    pub node_id: String,
    pub ifc_type: String,
    pub name: String,
    pub color: [f64; 3],
    pub opacity: f64,
    pub pos_offset: usize,
    pub pos_len: usize,
    pub norm_offset: usize,
    pub norm_len: usize,
    pub idx_offset: usize,
    pub idx_len: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Box3 {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IfcGeoHeader {
    pub parts: Vec<IfcPartHeader>,
    pub storeys: Vec<IfcStoreyInfo>,
    pub length_unit_scale: f64,
    pub length_unit_label: String,
    pub bbox: Option<Box3>,
    pub total_pos_floats: usize,
    pub total_norm_floats: usize,
    pub total_idx_u32s: usize,
}

pub struct IfcGeoPart {
    pub node_id: String,
    pub ifc_type: String,
    pub name: String,
    pub positions: Vec<f32>,
    pub normals: Vec<f32>,
    pub indices: Vec<u32>,
    pub color: [f64; 3],
    pub opacity: f64,
}

pub struct IfcGeoOutput {
    pub parts: Vec<IfcGeoPart>,
    pub storeys: Vec<IfcStoreyInfo>,
    pub length_unit_scale: f64,
    pub length_unit_label: String,
    pub bbox: Option<Box3>,
}

/* ── Math helpers ─────────────────────────────────────────────────────────── */

#[inline]
fn mul4(a: &Mat4, b: &Mat4) -> Mat4 {
    let mut out = [0.0_f64; 16];
    for c in 0..4 {
        for r in 0..4 {
            out[c * 4 + r] = a[r] * b[c * 4]
                + a[4 + r] * b[c * 4 + 1]
                + a[8 + r] * b[c * 4 + 2]
                + a[12 + r] * b[c * 4 + 3];
        }
    }
    out
}

#[inline]
fn xform_pt(m: &Mat4, x: f64, y: f64, z: f64) -> Vec3 {
    [
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
    ]
}

#[inline]
fn add3(a: Vec3, b: Vec3) -> Vec3 { [a[0] + b[0], a[1] + b[1], a[2] + b[2]] }
#[inline]
fn sub3(a: Vec3, b: Vec3) -> Vec3 { [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
#[inline]
fn scale3(v: Vec3, s: f64) -> Vec3 { [v[0] * s, v[1] * s, v[2] * s] }
#[inline]
fn dot3(a: Vec3, b: Vec3) -> f64 { a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
#[inline]
fn cross3(a: Vec3, b: Vec3) -> Vec3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
#[inline]
fn len3(v: Vec3) -> f64 { (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt() }
#[inline]
fn norm3(v: Vec3) -> Vec3 {
    let l = len3(v);
    if l > 1e-12 { [v[0] / l, v[1] / l, v[2] / l] } else { [0.0, 0.0, 1.0] }
}

/* ── STEP entity helpers ──────────────────────────────────────────────────── */

fn get_ent<'a>(file: &'a StepFile, val: Option<&StepValue>) -> Option<&'a StepEntity> {
    let id = step::ref_of(val)?;
    file.entities.get(&id)
}

fn read_num_list(v: Option<&StepValue>) -> Vec<f64> {
    match v {
        Some(StepValue::List(items)) => items.iter().filter_map(|i| step::num_of(Some(i))).collect(),
        _ => Vec::new(),
    }
}

fn read_pt(file: &StepFile, v: Option<&StepValue>) -> Vec3 {
    let Some(ent) = get_ent(file, v) else { return [0.0, 0.0, 0.0]; };
    let n = read_num_list(ent.attrs.first());
    [n.first().copied().unwrap_or(0.0), n.get(1).copied().unwrap_or(0.0), n.get(2).copied().unwrap_or(0.0)]
}

fn read_dir(file: &StepFile, v: Option<&StepValue>, fallback: Vec3) -> Vec3 {
    let Some(ent) = get_ent(file, v) else { return fallback; };
    let n = read_num_list(ent.attrs.first());
    norm3([
        n.first().copied().unwrap_or(fallback[0]),
        n.get(1).copied().unwrap_or(fallback[1]),
        n.get(2).copied().unwrap_or(fallback[2]),
    ])
}

fn read_axis2_placement(file: &StepFile, v: Option<&StepValue>) -> Mat4 {
    let Some(ent) = get_ent(file, v) else { return IDENT4; };
    if ent.typ == "IFCAXIS2PLACEMENT2D" {
        let loc = read_pt(file, ent.attrs.first());
        let dir = read_dir(file, ent.attrs.get(1), [1.0, 0.0, 0.0]);
        let x = norm3([dir[0], dir[1], 0.0]);
        let y = [-x[1], x[0], 0.0];
        return [
            x[0], x[1], 0.0, 0.0,
            y[0], y[1], 0.0, 0.0,
            0.0, 0.0, 1.0, 0.0,
            loc[0], loc[1], 0.0, 1.0,
        ];
    }
    let loc = read_pt(file, ent.attrs.first());
    let z = read_dir(file, ent.attrs.get(1), [0.0, 0.0, 1.0]);
    let mut x = read_dir(file, ent.attrs.get(2), [1.0, 0.0, 0.0]);
    x = sub3(x, scale3(z, dot3(x, z)));
    if len3(x) < 1e-8 {
        x = if z[2].abs() < 0.9 { norm3(cross3([0.0, 0.0, 1.0], z)) } else { norm3(cross3([0.0, 1.0, 0.0], z)) };
    } else {
        x = norm3(x);
    }
    let y = norm3(cross3(z, x));
    [
        x[0], x[1], x[2], 0.0,
        y[0], y[1], y[2], 0.0,
        z[0], z[1], z[2], 0.0,
        loc[0], loc[1], loc[2], 1.0,
    ]
}

fn read_cartesian_transform3d(file: &StepFile, ent: &StepEntity) -> Mat4 {
    let loc = read_pt(file, ent.attrs.get(2));
    let z = read_dir(file, ent.attrs.get(4), [0.0, 0.0, 1.0]);
    let mut x = read_dir(file, ent.attrs.first(), [1.0, 0.0, 0.0]);
    x = sub3(x, scale3(z, dot3(x, z)));
    x = if len3(x) < 1e-8 { [1.0, 0.0, 0.0] } else { norm3(x) };
    let mut y = read_dir(file, ent.attrs.get(1), cross3(z, x));
    y = sub3(y, scale3(z, dot3(y, z)));
    y = if len3(y) < 1e-8 { norm3(cross3(z, x)) } else { norm3(y) };
    let sx = step::num_of(ent.attrs.get(3)).unwrap_or(1.0);
    let sy = step::num_of(ent.attrs.get(5)).unwrap_or(sx);
    let sz = step::num_of(ent.attrs.get(6)).unwrap_or(sx);
    [
        x[0] * sx, x[1] * sx, x[2] * sx, 0.0,
        y[0] * sy, y[1] * sy, y[2] * sy, 0.0,
        z[0] * sz, z[1] * sz, z[2] * sz, 0.0,
        loc[0], loc[1], loc[2], 1.0,
    ]
}

fn resolve_placement(
    file: &StepFile,
    id: i64,
    cache: &mut HashMap<i64, Mat4>,
    seen: &mut HashSet<i64>,
) -> Mat4 {
    if let Some(&m) = cache.get(&id) {
        return m;
    }
    if !seen.insert(id) {
        return IDENT4;
    }
    let Some(ent) = file.entities.get(&id) else { return IDENT4; };
    let rel_to = step::ref_of(ent.attrs.first());
    let local = read_axis2_placement(file, ent.attrs.get(1));
    let mat = match rel_to {
        Some(pid) => mul4(&resolve_placement(file, pid, cache, seen), &local),
        None => local,
    };
    cache.insert(id, mat);
    mat
}

/* ── Units ────────────────────────────────────────────────────────────────── */

fn si_prefix_scale(p: &str) -> f64 {
    match p {
        "EXA" => 1e18, "PETA" => 1e15, "TERA" => 1e12, "GIGA" => 1e9, "MEGA" => 1e6,
        "KILO" => 1e3, "HECTO" => 1e2, "DECA" => 10.0, "DECI" => 0.1, "CENTI" => 0.01,
        "MILLI" => 0.001, "MICRO" => 1e-6, "NANO" => 1e-9, _ => 1.0,
    }
}

fn resolve_length_units(file: &StepFile) -> (f64, String) {
    for ent in file.entities.values() {
        if ent.typ != "IFCPROJECT" { continue; }
        let Some(ua) = get_ent(file, ent.attrs.get(8)) else { break; };
        for uid in step::refs_of(ua.attrs.first()) {
            let Some(u) = file.entities.get(&uid) else { continue; };
            if u.typ == "IFCSIUNIT" && step::enum_of(u.attrs.get(1)) == Some("LENGTHUNIT") {
                let prefix = step::enum_of(u.attrs.get(2)).unwrap_or("");
                let scale = si_prefix_scale(prefix);
                let label = match prefix { "MILLI" => "mm", "CENTI" => "cm", _ => "m" };
                return (scale, label.to_string());
            }
            if u.typ == "IFCCONVERSIONBASEDUNIT" && step::enum_of(u.attrs.get(1)) == Some("LENGTHUNIT") {
                let name = step::str_of(u.attrs.get(2)).unwrap_or("").to_ascii_uppercase();
                if name.contains("FOOT") || name.contains("FEET") { return (0.3048, "ft".into()); }
                if name.contains("INCH") { return (0.0254, "in".into()); }
                if name.contains("YARD") { return (0.9144, "yd".into()); }
            }
        }
    }
    (1.0, "m".into())
}

/* ── 2D Ear-Clipping Triangulation ────────────────────────────────────────── */

fn poly_area_2d(pts: &[Vec2]) -> f64 {
    let mut a = 0.0;
    let mut j = pts.len().saturating_sub(1);
    for i in 0..pts.len() {
        a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
        j = i;
    }
    a * 0.5
}

#[inline]
fn point_in_tri_2d(p: Vec2, a: Vec2, b: Vec2, c: Vec2) -> bool {
    let c1 = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    let c2 = (c[0] - b[0]) * (p[1] - b[1]) - (c[1] - b[1]) * (p[0] - b[0]);
    let c3 = (a[0] - c[0]) * (p[1] - c[1]) - (a[1] - c[1]) * (p[0] - c[0]);
    c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9
}

fn dedupe_loop_2d(loop_pts: &[Vec2]) -> Vec<Vec2> {
    let mut out: Vec<Vec2> = Vec::new();
    for &p in loop_pts {
        if out.last().map_or(true, |prev| (p[0] - prev[0]).hypot(p[1] - prev[1]) > 1e-7) {
            out.push(p);
        }
    }
    if out.len() > 2 {
        let f = out[0];
        let l = *out.last().unwrap();
        if (f[0] - l[0]).hypot(f[1] - l[1]) <= 1e-7 {
            out.pop();
        }
    }
    out
}

fn triangulate_2d(outer_raw: &[Vec2], holes_raw: &[Vec<Vec2>]) -> (Vec<Vec2>, Vec<usize>) {
    let mut poly = dedupe_loop_2d(outer_raw);
    if poly.len() < 3 {
        return (Vec::new(), Vec::new());
    }
    if poly_area_2d(&poly) < 0.0 {
        poly.reverse();
    }

    for h_raw in holes_raw {
        let mut hole = dedupe_loop_2d(h_raw);
        if hole.len() < 3 { continue; }
        if poly_area_2d(&hole) > 0.0 { hole.reverse(); }
        let mut h_max = 0;
        for i in 1..hole.len() {
            if hole[i][0] > hole[h_max][0] { h_max = i; }
        }
        let hx = hole[h_max][0];
        let hy = hole[h_max][1];
        let mut best_idx = 0;
        let mut best_dist = f64::INFINITY;
        for (i, pt) in poly.iter().enumerate() {
            let dx = pt[0] - hx;
            let dy = pt[1] - hy;
            let d = if dx >= -1e-6 { dx.hypot(dy) } else { 1e9 + dx.hypot(dy) };
            if d < best_dist { best_dist = d; best_idx = i; }
        }
        let mut merged = Vec::with_capacity(poly.len() + hole.len() + 2);
        merged.extend_from_slice(&poly[..=best_idx]);
        merged.extend_from_slice(&hole[h_max..]);
        merged.extend_from_slice(&hole[..h_max]);
        merged.push(hole[h_max]);
        merged.push(poly[best_idx]);
        merged.extend_from_slice(&poly[(best_idx + 1)..]);
        poly = merged;
    }

    let n = poly.len();
    let mut idx: Vec<usize> = (0..n).collect();
    let mut tris = Vec::new();
    let mut guard = n * n + 16;

    while idx.len() > 3 && guard > 0 {
        guard -= 1;
        let mut clipped = false;
        let m = idx.len();
        for i in 0..m {
            let ia = idx[(i + m - 1) % m];
            let ib = idx[i];
            let ic = idx[(i + 1) % m];
            let (a, b, c) = (poly[ia], poly[ib], poly[ic]);
            let cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
            if cr <= 1e-10 { continue; }
            let mut contains = false;
            for &ik in &idx {
                if ik == ia || ik == ib || ik == ic { continue; }
                if point_in_tri_2d(poly[ik], a, b, c) { contains = true; break; }
            }
            if !contains {
                tris.extend_from_slice(&[ia, ib, ic]);
                idx.remove(i);
                clipped = true;
                break;
            }
        }
        if !clipped { break; }
    }
    if idx.len() == 3 {
        tris.extend_from_slice(&[idx[0], idx[1], idx[2]]);
    }
    (poly, tris)
}

/* ── Curves & Profiles ────────────────────────────────────────────────────── */

fn sample_arc_3d(p0: Vec3, p1: Vec3, p2: Vec3, segs: usize) -> Vec<Vec3> {
    let v1 = sub3(p1, p0);
    let v2 = sub3(p2, p0);
    let cr = cross3(v1, v2);
    if len3(cr) < 1e-8 { return vec![p0, p1, p2]; }
    let n = norm3(cr);
    let e1 = norm3(v1);
    let e2 = norm3(cross3(n, e1));
    let a = dot3(v1, e1);
    let bx = dot3(v2, e1);
    let by = dot3(v2, e2);
    if by.abs() < 1e-8 { return vec![p0, p1, p2]; }
    let cx = a * 0.5;
    let cy = (bx * bx + by * by - a * bx) / (2.0 * by);
    let center = add3(p0, add3(scale3(e1, cx), scale3(e2, cy)));
    let r = cx.hypot(cy);
    if !r.is_finite() || r < 1e-7 { return vec![p0, p1, p2]; }

    let angle_of = |p: Vec3| {
        let d = sub3(p, center);
        dot3(d, e2).atan2(dot3(d, e1))
    };
    let norm_ang = |ang: f64| {
        let two_pi = std::f64::consts::TAU;
        let mut x = ang % two_pi;
        if x < 0.0 { x += two_pi; }
        x
    };
    let a0 = angle_of(p0);
    let ccw1 = norm_ang(angle_of(p1) - a0);
    let ccw2 = norm_ang(angle_of(p2) - a0);
    let delta = if ccw1 <= ccw2 { ccw2 } else { -(std::f64::consts::TAU - ccw2) };

    let mut out = Vec::with_capacity(segs + 1);
    for i in 0..=segs {
        let th = a0 + delta * (i as f64) / (segs as f64);
        out.push(add3(center, add3(scale3(e1, r * th.cos()), scale3(e2, r * th.sin()))));
    }
    out
}

fn dedupe_pts_3d(pts: Vec<Vec3>) -> Vec<Vec3> {
    let mut out: Vec<Vec3> = Vec::new();
    for p in pts {
        if out.last().map_or(true, |prev| {
            (p[0] - prev[0]).abs() > 1e-6 || (p[1] - prev[1]).abs() > 1e-6 || (p[2] - prev[2]).abs() > 1e-6
        }) {
            out.push(p);
        }
    }
    out
}

fn read_point_list_3d(file: &StepFile, val: Option<&StepValue>) -> Vec<Vec3> {
    let Some(ent) = get_ent(file, val) else { return Vec::new(); };
    let Some(StepValue::List(rows)) = ent.attrs.first() else { return Vec::new(); };
    rows.iter().map(|row| {
        let n = read_num_list(Some(row));
        [n.first().copied().unwrap_or(0.0), n.get(1).copied().unwrap_or(0.0), n.get(2).copied().unwrap_or(0.0)]
    }).collect()
}

fn read_pts_2d(file: &StepFile, list_val: Option<&StepValue>) -> Vec<Vec2> {
    let mut pts = Vec::new();
    for id in step::refs_of(list_val) {
        let Some(ent) = file.entities.get(&id) else { continue; };
        let n = read_num_list(ent.attrs.first());
        pts.push([n.first().copied().unwrap_or(0.0), n.get(1).copied().unwrap_or(0.0)]);
    }
    pts
}

fn read_curve_2d(file: &StepFile, val: Option<&StepValue>, depth: usize) -> Vec<Vec2> {
    if depth > 6 { return Vec::new(); }
    let Some(ent) = get_ent(file, val) else { return Vec::new(); };
    match ent.typ.as_str() {
        "IFCPOLYLINE" => read_pts_2d(file, ent.attrs.first()),
        "IFCCIRCLE" => {
            let mat = read_axis2_placement(file, ent.attrs.first());
            let r = step::num_of(ent.attrs.get(1)).unwrap_or(1.0);
            (0..24).map(|i| {
                let a = (i as f64 / 24.0) * std::f64::consts::TAU;
                let p = xform_pt(&mat, r * a.cos(), r * a.sin(), 0.0);
                [p[0], p[1]]
            }).collect()
        }
        "IFCINDEXEDPOLYCURVE" => {
            let Some(list_ent) = get_ent(file, ent.attrs.first()) else { return Vec::new(); };
            let Some(StepValue::List(rows)) = list_ent.attrs.first() else { return Vec::new(); };
            let coords: Vec<Vec2> = rows.iter().map(|row| {
                let n = read_num_list(Some(row));
                [n.first().copied().unwrap_or(0.0), n.get(1).copied().unwrap_or(0.0)]
            }).collect();
            let Some(StepValue::List(segs)) = ent.attrs.get(1) else { return coords; };
            if segs.is_empty() { return coords; }
            let mut out = Vec::new();
            for seg in segs {
                if let StepValue::Typed(typ, items) = seg {
                    let arr = read_num_list(items.first());
                    if typ == "IFCARCINDEX" && arr.len() >= 3 {
                        let i0 = (arr[0] as isize) - 1;
                        let i1 = (arr[1] as isize) - 1;
                        let i2 = (arr[2] as isize) - 1;
                        if i0 >= 0 && i1 >= 0 && i2 >= 0 {
                            if let (Some(&a), Some(&b), Some(&c)) = (coords.get(i0 as usize), coords.get(i1 as usize), coords.get(i2 as usize)) {
                                for p in sample_arc_3d([a[0], a[1], 0.0], [b[0], b[1], 0.0], [c[0], c[1], 0.0], 8) {
                                    out.push([p[0], p[1]]);
                                }
                            }
                        }
                    } else {
                        for id1 in arr {
                            let idx = (id1 as isize) - 1;
                            if idx >= 0 {
                                if let Some(&pt) = coords.get(idx as usize) { out.push(pt); }
                            }
                        }
                    }
                }
            }
            if out.len() >= 3 { out } else { coords }
        }
        "IFCCOMPOSITECURVE" => {
            let mut out = Vec::new();
            for sid in step::refs_of(ent.attrs.first()) {
                if let Some(seg) = file.entities.get(&sid) {
                    out.extend(read_curve_2d(file, seg.attrs.get(2), depth + 1));
                }
            }
            out
        }
        "IFCTRIMMEDCURVE" => read_curve_2d(file, ent.attrs.first(), depth + 1),
        _ => Vec::new(),
    }
}

fn read_curve_3d(file: &StepFile, val: Option<&StepValue>, depth: usize) -> Vec<Vec3> {
    if depth > 6 { return Vec::new(); }
    let Some(ent) = get_ent(file, val) else { return Vec::new(); };
    match ent.typ.as_str() {
        "IFCPOLYLINE" => {
            let pts: Vec<Vec3> = step::refs_of(ent.attrs.first())
                .into_iter()
                .map(|pid| read_pt(file, Some(&StepValue::Ref(pid))))
                .collect();
            dedupe_pts_3d(pts)
        }
        "IFCINDEXEDPOLYCURVE" => {
            let coords = read_point_list_3d(file, ent.attrs.first());
            if coords.is_empty() { return Vec::new(); }
            let Some(StepValue::List(segs)) = ent.attrs.get(1) else { return dedupe_pts_3d(coords); };
            if segs.is_empty() { return dedupe_pts_3d(coords); }
            let mut out = Vec::new();
            for seg in segs {
                if let StepValue::Typed(typ, items) = seg {
                    let arr = read_num_list(items.first());
                    if typ == "IFCARCINDEX" && arr.len() >= 3 {
                        let (i0, i1, i2) = (arr[0] as isize - 1, arr[1] as isize - 1, arr[2] as isize - 1);
                        if i0 >= 0 && i1 >= 0 && i2 >= 0 {
                            if let (Some(&a), Some(&b), Some(&c)) = (coords.get(i0 as usize), coords.get(i1 as usize), coords.get(i2 as usize)) {
                                out.extend(sample_arc_3d(a, b, c, 10));
                            }
                        }
                    } else {
                        for id1 in arr {
                            let idx = id1 as isize - 1;
                            if idx >= 0 {
                                if let Some(&pt) = coords.get(idx as usize) { out.push(pt); }
                            }
                        }
                    }
                }
            }
            dedupe_pts_3d(if out.len() >= 2 { out } else { coords })
        }
        "IFCCOMPOSITECURVE" => {
            let mut out = Vec::new();
            for sid in step::refs_of(ent.attrs.first()) {
                let Some(seg) = file.entities.get(&sid) else { continue; };
                let sense = step::enum_of(seg.attrs.get(1)).unwrap_or("TRUE").to_ascii_uppercase();
                let mut pts = read_curve_3d(file, seg.attrs.get(2), depth + 1);
                if sense == "F" || sense == "FALSE" { pts.reverse(); }
                out.extend(pts);
            }
            dedupe_pts_3d(out)
        }
        "IFCTRIMMEDCURVE" => {
            let basis = get_ent(file, ent.attrs.first());
            fn read_param(v: Option<&StepValue>) -> Option<f64> {
                match v? {
                    StepValue::Typed(_, items) => step::num_of(items.first()),
                    StepValue::List(items) => items.iter().find_map(|i| read_param(Some(i))),
                    other => step::num_of(Some(other)),
                }
            }
            let t1 = read_param(ent.attrs.get(1));
            let t2 = read_param(ent.attrs.get(2));
            if let (Some(b), Some(t1), Some(t2)) = (basis, t1, t2) {
                if b.typ == "IFCLINE" {
                    let p0 = read_pt(file, b.attrs.first());
                    let vec_ent = get_ent(file, b.attrs.get(1));
                    let dir = vec_ent.map(|v| read_dir(file, v.attrs.first(), [1.0, 0.0, 0.0])).unwrap_or([1.0, 0.0, 0.0]);
                    let mag = vec_ent.and_then(|v| step::num_of(v.attrs.get(1))).unwrap_or(1.0);
                    let st = scale3(dir, mag);
                    return vec![add3(p0, scale3(st, t1)), add3(p0, scale3(st, t2))];
                }
                if b.typ == "IFCCIRCLE" {
                    let mat = read_axis2_placement(file, b.attrs.first());
                    let r = step::num_of(b.attrs.get(1)).unwrap_or(1.0);
                    let pts: Vec<Vec3> = (0..=14).map(|i| {
                        let a = t1 + (t2 - t1) * (i as f64) / 14.0;
                        xform_pt(&mat, r * a.cos(), r * a.sin(), 0.0)
                    }).collect();
                    return dedupe_pts_3d(pts);
                }
            }
            read_curve_3d(file, ent.attrs.first(), depth + 1)
        }
        "IFCCIRCLE" => {
            let mat = read_axis2_placement(file, ent.attrs.first());
            let r = step::num_of(ent.attrs.get(1)).unwrap_or(1.0);
            (0..=24).map(|i| {
                let a = (i as f64 / 24.0) * std::f64::consts::TAU;
                xform_pt(&mat, r * a.cos(), r * a.sin(), 0.0)
            }).collect()
        }
        _ => Vec::new(),
    }
}

fn rect_loop(w: f64, h: f64) -> Vec<Vec2> {
    let (hw, hh) = (w * 0.5, h * 0.5);
    vec![[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]
}

fn circle_loop(r: f64, segs: usize) -> Vec<Vec2> {
    (0..segs).map(|i| {
        let a = (i as f64 / segs as f64) * std::f64::consts::TAU;
        [r * a.cos(), r * a.sin()]
    }).collect()
}

fn apply_2d_placement(pts: Vec<Vec2>, mat: &Mat4) -> Vec<Vec2> {
    pts.into_iter().map(|[x, y]| {
        let p = xform_pt(mat, x, y, 0.0);
        [p[0], p[1]]
    }).collect()
}

fn read_profile(file: &StepFile, val: Option<&StepValue>) -> Option<(Vec<Vec2>, Vec<Vec<Vec2>>)> {
    let ent = get_ent(file, val)?;
    let num = |i: usize| step::num_of(ent.attrs.get(i));
    match ent.typ.as_str() {
        "IFCRECTANGLEPROFILEDEF" | "IFCROUNDEDRECTANGLEPROFILEDEF" => {
            let pos = read_axis2_placement(file, ent.attrs.get(2));
            let (xd, yd) = (num(3).unwrap_or(1.0), num(4).unwrap_or(1.0));
            Some((apply_2d_placement(rect_loop(xd, yd), &pos), Vec::new()))
        }
        "IFCRECTANGLEHOLLOWPROFILEDEF" => {
            let pos = read_axis2_placement(file, ent.attrs.get(2));
            let (xd, yd, wt) = (num(3).unwrap_or(1.0), num(4).unwrap_or(1.0), num(5).unwrap_or(0.1));
            let (iw, ih) = ((xd - 2.0 * wt).max(1e-4), (yd - 2.0 * wt).max(1e-4));
            Some((apply_2d_placement(rect_loop(xd, yd), &pos), vec![apply_2d_placement(rect_loop(iw, ih), &pos)]))
        }
        "IFCCIRCLEPROFILEDEF" => {
            let pos = read_axis2_placement(file, ent.attrs.get(2));
            let r = num(3).unwrap_or(0.5);
            Some((apply_2d_placement(circle_loop(r, 24), &pos), Vec::new()))
        }
        "IFCCIRCLEHOLLOWPROFILEDEF" => {
            let pos = read_axis2_placement(file, ent.attrs.get(2));
            let (r, wt) = (num(3).unwrap_or(0.5), num(4).unwrap_or(0.05));
            let ir = (r - wt).max(1e-4);
            Some((apply_2d_placement(circle_loop(r, 24), &pos), vec![apply_2d_placement(circle_loop(ir, 24), &pos)]))
        }
        "IFCISHAPEPROFILEDEF" => {
            let pos = read_axis2_placement(file, ent.attrs.get(2));
            let (hw, hd, tw, tf) = (num(3).unwrap_or(0.2) * 0.5, num(4).unwrap_or(0.3) * 0.5, num(5).unwrap_or(0.02) * 0.5, num(6).unwrap_or(0.03));
            let pts = vec![
                [-hw, -hd], [hw, -hd], [hw, -hd + tf], [tw, -hd + tf],
                [tw, hd - tf], [hw, hd - tf], [hw, hd], [-hw, hd],
                [-hw, hd - tf], [-tw, hd - tf], [-tw, -hd + tf], [-hw, -hd + tf],
            ];
            Some((apply_2d_placement(pts, &pos), Vec::new()))
        }
        "IFCLSHAPEPROFILEDEF" => {
            let pos = read_axis2_placement(file, ent.attrs.get(2));
            let d = num(3).unwrap_or(0.2);
            let w = num(4).unwrap_or(d);
            let th = num(5).unwrap_or(0.02);
            let (hw, hd) = (w * 0.5, d * 0.5);
            let pts = vec![[-hw, -hd], [hw, -hd], [hw, -hd + th], [-hw + th, -hd + th], [-hw + th, hd], [-hw, hd]];
            Some((apply_2d_placement(pts, &pos), Vec::new()))
        }
        "IFCTSHAPEPROFILEDEF" => {
            let pos = read_axis2_placement(file, ent.attrs.get(2));
            let (hd, hw, tw, tf) = (num(3).unwrap_or(0.2) * 0.5, num(4).unwrap_or(0.2) * 0.5, num(5).unwrap_or(0.02) * 0.5, num(6).unwrap_or(0.02));
            let pts = vec![[-tw, -hd], [tw, -hd], [tw, hd - tf], [hw, hd - tf], [hw, hd], [-hw, hd], [-hw, hd - tf], [-tw, hd - tf]];
            Some((apply_2d_placement(pts, &pos), Vec::new()))
        }
        "IFCUSHAPEPROFILEDEF" => {
            let pos = read_axis2_placement(file, ent.attrs.get(2));
            let (hd, hw, tw, tf) = (num(3).unwrap_or(0.2) * 0.5, num(4).unwrap_or(0.1) * 0.5, num(5).unwrap_or(0.015), num(6).unwrap_or(0.02));
            let pts = vec![[-hw, -hd], [hw, -hd], [hw, -hd + tf], [-hw + tw, -hd + tf], [-hw + tw, hd - tf], [hw, hd - tf], [hw, hd], [-hw, hd]];
            Some((apply_2d_placement(pts, &pos), Vec::new()))
        }
        "IFCARBITRARYCLOSEDPROFILEDEF" => {
            let outer = read_curve_2d(file, ent.attrs.get(2), 0);
            if outer.len() >= 3 { Some((outer, Vec::new())) } else { None }
        }
        "IFCARBITRARYPROFILEDEFWITHVOIDS" => {
            let outer = read_curve_2d(file, ent.attrs.get(2), 0);
            if outer.len() < 3 { return None; }
            let mut holes = Vec::new();
            if let Some(StepValue::List(items)) = ent.attrs.get(3) {
                for item in items {
                    let h = read_curve_2d(file, Some(item), 0);
                    if h.len() >= 3 { holes.push(h); }
                }
            }
            Some((outer, holes))
        }
        _ => None,
    }
}

/* ── Solid tessellation ───────────────────────────────────────────────────── */

fn append_raw(dst: &mut RawMesh, src: &RawMesh, xf: Option<&Mat4>) {
    let base = dst.positions.len() / 3;
    for c in src.positions.chunks_exact(3) {
        let p = match xf {
            Some(m) => xform_pt(m, c[0], c[1], c[2]),
            None => [c[0], c[1], c[2]],
        };
        dst.positions.extend_from_slice(&p);
    }
    for &i in &src.indices {
        dst.indices.push(base + i);
    }
}

fn tessellate_extruded(file: &StepFile, ent: &StepEntity) -> Option<RawMesh> {
    let (outer, holes) = read_profile(file, ent.attrs.first())?;
    let pos_mat = read_axis2_placement(file, ent.attrs.get(1));
    let dir = read_dir(file, ent.attrs.get(2), [0.0, 0.0, 1.0]);
    let depth = step::num_of(ent.attrs.get(3)).unwrap_or(0.0);
    if depth <= 1e-7 { return None; }

    let (cap_pts, cap_tris) = triangulate_2d(&outer, &holes);
    if cap_pts.len() < 3 || cap_tris.is_empty() { return None; }

    let mut out = RawMesh::default();
    let n_pts = cap_pts.len();
    for p in &cap_pts {
        out.positions.extend_from_slice(&xform_pt(&pos_mat, p[0], p[1], 0.0));
    }
    for t in cap_tris.chunks_exact(3) {
        out.indices.extend_from_slice(&[t[0], t[2], t[1]]);
    }
    let dv = scale3(dir, depth);
    for p in &cap_pts {
        out.positions.extend_from_slice(&xform_pt(&pos_mat, p[0] + dv[0], p[1] + dv[1], dv[2]));
    }
    for t in cap_tris.chunks_exact(3) {
        out.indices.extend_from_slice(&[n_pts + t[0], n_pts + t[1], n_pts + t[2]]);
    }

    let mut loops = vec![dedupe_loop_2d(&outer)];
    for h in &holes { loops.push(dedupe_loop_2d(h)); }
    for (li, mut lp) in loops.into_iter().enumerate() {
        if lp.len() < 3 { continue; }
        let area = poly_area_2d(&lp);
        if (li == 0 && area < 0.0) || (li > 0 && area > 0.0) { lp.reverse(); }
        let base = out.positions.len() / 3;
        for p in &lp {
            out.positions.extend_from_slice(&xform_pt(&pos_mat, p[0], p[1], 0.0));
            out.positions.extend_from_slice(&xform_pt(&pos_mat, p[0] + dv[0], p[1] + dv[1], dv[2]));
        }
        let len = lp.len();
        for i in 0..len {
            let next = (i + 1) % len;
            let b0 = base + i * 2;
            let t0 = b0 + 1;
            let b1 = base + next * 2;
            let t1 = b1 + 1;
            out.indices.extend_from_slice(&[b0, b1, t1, b0, t1, t0]);
        }
    }
    Some(out)
}

fn add_planar_face_3d(out: &mut RawMesh, loops: &[Vec<Vec3>]) {
    let Some(outer) = loops.first() else { return; };
    if outer.len() < 3 { return; }
    let (mut nx, mut ny, mut nz) = (0.0, 0.0, 0.0);
    for i in 0..outer.len() {
        let a = outer[i];
        let b = outer[(i + 1) % outer.len()];
        nx += (a[1] - b[1]) * (a[2] + b[2]);
        ny += (a[2] - b[2]) * (a[0] + b[0]);
        nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    let n = norm3([nx, ny, nz]);
    let origin = outer[0];
    let u = norm3(sub3(outer[1], origin));
    let v = norm3(cross3(n, u));
    let to_2d = |ring: &[Vec3]| -> Vec<Vec2> {
        ring.iter().map(|&p| {
            let d = sub3(p, origin);
            [dot3(d, u), dot3(d, v)]
        }).collect()
    };
    let outer_2d = to_2d(outer);
    let holes_2d: Vec<Vec<Vec2>> = loops[1..].iter().map(|h| to_2d(h)).collect();
    let (pts, tris) = triangulate_2d(&outer_2d, &holes_2d);
    if pts.len() < 3 || tris.is_empty() { return; }
    let base = out.positions.len() / 3;
    for [x2, y2] in pts {
        out.positions.extend_from_slice(&add3(origin, add3(scale3(u, x2), scale3(v, y2))));
    }
    for i in tris { out.indices.push(base + i); }
}

fn tessellate_face_entities(file: &StepFile, face_ids: &[i64]) -> RawMesh {
    let mut out = RawMesh::default();
    for &fid in face_ids {
        let Some(face) = file.entities.get(&fid) else { continue; };
        let mut outer_ring: Vec<Vec3> = Vec::new();
        let mut inner_rings: Vec<Vec<Vec3>> = Vec::new();
        for bid in step::refs_of(face.attrs.first()) {
            let Some(b) = file.entities.get(&bid) else { continue; };
            let Some(loop_ent) = get_ent(file, b.attrs.first()) else { continue; };
            let mut pts: Vec<Vec3> = step::refs_of(loop_ent.attrs.first())
                .into_iter()
                .map(|pid| read_pt(file, Some(&StepValue::Ref(pid))))
                .collect();
            if pts.len() < 3 { continue; }
            let orient = step::enum_of(b.attrs.get(1)).unwrap_or("TRUE").to_ascii_uppercase();
            if orient == "F" || orient == "FALSE" { pts.reverse(); }
            if b.typ == "IFCFACEOUTERBOUND" || outer_ring.is_empty() {
                if !outer_ring.is_empty() { inner_rings.push(outer_ring); }
                outer_ring = pts;
            } else {
                inner_rings.push(pts);
            }
        }
        if outer_ring.len() >= 3 {
            let mut all = vec![outer_ring];
            all.extend(inner_rings);
            add_planar_face_3d(&mut out, &all);
        }
    }
    out
}

fn tessellate_triangulated_face_set(file: &StepFile, ent: &StepEntity) -> Option<RawMesh> {
    let pts = read_point_list_3d(file, ent.attrs.first());
    if pts.is_empty() { return None; }
    let pn_list = read_num_list(ent.attrs.get(4));
    let mut out = RawMesh::default();
    for p in &pts { out.positions.extend_from_slice(p); }
    let Some(StepValue::List(rows)) = ent.attrs.get(3) else { return None; };
    let map_idx = |one: f64| -> isize {
        let i = one as isize;
        if !pn_list.is_empty() && i >= 1 && (i as usize) <= pn_list.len() {
            pn_list[(i - 1) as usize] as isize - 1
        } else {
            i - 1
        }
    };
    for row in rows {
        let tri = read_num_list(Some(row));
        if tri.len() < 3 { continue; }
        let (a, b, c) = (map_idx(tri[0]), map_idx(tri[1]), map_idx(tri[2]));
        if a >= 0 && b >= 0 && c >= 0 && (a as usize) < pts.len() && (b as usize) < pts.len() && (c as usize) < pts.len() {
            out.indices.extend_from_slice(&[a as usize, b as usize, c as usize]);
        }
    }
    if out.indices.is_empty() { None } else { Some(out) }
}

fn tessellate_polygonal_face_set(file: &StepFile, ent: &StepEntity) -> Option<RawMesh> {
    let pts = read_point_list_3d(file, ent.attrs.first());
    if pts.is_empty() { return None; }
    let pn_list = read_num_list(ent.attrs.get(3));
    let map_pt = |one: f64| -> Option<Vec3> {
        let i = one as isize;
        let idx = if !pn_list.is_empty() && i >= 1 && (i as usize) <= pn_list.len() {
            pn_list[(i - 1) as usize] as isize - 1
        } else {
            i - 1
        };
        if idx >= 0 { pts.get(idx as usize).copied() } else { None }
    };
    let mut out = RawMesh::default();
    for fid in step::refs_of(ent.attrs.get(2)) {
        let Some(f) = file.entities.get(&fid) else { continue; };
        let outer: Vec<Vec3> = read_num_list(f.attrs.first()).into_iter().filter_map(map_pt).collect();
        if outer.len() < 3 { continue; }
        let mut all = vec![outer];
        if let Some(StepValue::List(h_rows)) = f.attrs.get(1) {
            for hr in h_rows {
                let ring: Vec<Vec3> = read_num_list(Some(hr)).into_iter().filter_map(map_pt).collect();
                if ring.len() >= 3 { all.push(ring); }
            }
        }
        add_planar_face_3d(&mut out, &all);
    }
    if out.indices.is_empty() { None } else { Some(out) }
}

/* ── Half-space clipping & opening void CSG ───────────────────────────────── */

fn push_tri(dst: &mut RawMesh, a: Vec3, b: Vec3, c: Vec3) {
    let base = dst.positions.len() / 3;
    dst.positions.extend_from_slice(&a);
    dst.positions.extend_from_slice(&b);
    dst.positions.extend_from_slice(&c);
    dst.indices.extend_from_slice(&[base, base + 1, base + 2]);
}

fn cap_boundary_segments(dst: &mut RawMesh, segs: &[(Vec3, Vec3)], p0: Vec3, outward: Vec3) {
    if segs.len() < 3 { return; }
    let key_of = |p: Vec3| -> (i64, i64, i64) {
        ((p[0] * 1e4).round() as i64, (p[1] * 1e4).round() as i64, (p[2] * 1e4).round() as i64)
    };
    let mut unused: Vec<(Vec3, Vec3)> = segs.to_vec();
    let mut loops: Vec<Vec<Vec3>> = Vec::new();
    while !unused.is_empty() {
        let first = unused.remove(0);
        let mut lp = vec![first.0, first.1];
        let mut guard = segs.len() + 4;
        while guard > 0 {
            guard -= 1;
            let tail_key = key_of(*lp.last().unwrap());
            if tail_key == key_of(lp[0]) {
                lp.pop();
                break;
            }
            let Some(ni) = unused.iter().position(|s| key_of(s.0) == tail_key || key_of(s.1) == tail_key) else {
                break;
            };
            let seg = unused.remove(ni);
            lp.push(if key_of(seg.0) == tail_key { seg.1 } else { seg.0 });
        }
        if lp.len() >= 3 { loops.push(lp); }
    }
    if loops.is_empty() { return; }

    let u = if outward[2].abs() < 0.9 { norm3(cross3([0.0, 0.0, 1.0], outward)) } else { norm3(cross3([0.0, 1.0, 0.0], outward)) };
    let v = norm3(cross3(outward, u));
    let to_2d = |ring: &[Vec3]| -> Vec<Vec2> {
        ring.iter().map(|&p| {
            let d = sub3(p, p0);
            [dot3(d, u), dot3(d, v)]
        }).collect()
    };
    let mut ranked: Vec<(Vec<Vec2>, f64)> = loops.iter().map(|r| {
        let r2 = to_2d(r);
        let a = poly_area_2d(&r2).abs();
        (r2, a)
    }).collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let holes: Vec<Vec<Vec2>> = ranked[1..].iter().map(|r| r.0.clone()).collect();
    let (pts, tris) = triangulate_2d(&ranked[0].0, &holes);
    if pts.len() < 3 || tris.is_empty() { return; }
    let base = dst.positions.len() / 3;
    for [x2, y2] in pts {
        dst.positions.extend_from_slice(&add3(p0, add3(scale3(u, x2), scale3(v, y2))));
    }
    for i in tris { dst.indices.push(base + i); }
}

fn split_mesh_by_half_space(mesh: &RawMesh, p0: Vec3, n: Vec3, agreement: bool) -> (RawMesh, RawMesh) {
    let mut outside = RawMesh::default();
    let mut inside = RawMesh::default();
    let mut cut_out = Vec::<(Vec3, Vec3)>::new();
    let mut cut_in = Vec::<(Vec3, Vec3)>::new();
    let eps = 1e-7;
    let get_v = |i: usize| -> Vec3 { [mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]] };
    let lerp = |a: Vec3, b: Vec3, sa: f64, sb: f64| -> Vec3 {
        let t = sa / (sa - sb);
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
    };

    for tri in mesh.indices.chunks_exact(3) {
        let verts = [get_v(tri[0]), get_v(tri[1]), get_v(tri[2])];
        let sd: [f64; 3] = std::array::from_fn(|k| {
            let d = dot3(sub3(verts[k], p0), n);
            if agreement { d } else { -d }
        });
        let mut out_poly = Vec::<Vec3>::new();
        let mut in_poly = Vec::<Vec3>::new();
        let mut crossings = Vec::<Vec3>::new();
        for k in 0..3 {
            let (a, b) = (verts[k], verts[(k + 1) % 3]);
            let (sa, sb) = (sd[k], sd[(k + 1) % 3]);
            if sa <= eps { out_poly.push(a); }
            if sa >= -eps { in_poly.push(a); }
            if (sa < -eps && sb > eps) || (sa > eps && sb < -eps) {
                let x = lerp(a, b, sa, sb);
                out_poly.push(x);
                in_poly.push(x);
                crossings.push(x);
            }
        }
        if out_poly.len() >= 3 {
            for t in 1..(out_poly.len() - 1) { push_tri(&mut outside, out_poly[0], out_poly[t], out_poly[t + 1]); }
        }
        if in_poly.len() >= 3 {
            for t in 1..(in_poly.len() - 1) { push_tri(&mut inside, in_poly[0], in_poly[t], in_poly[t + 1]); }
        }
        if crossings.len() == 2 && len3(sub3(crossings[0], crossings[1])) > 1e-6 {
            cut_out.push((crossings[0], crossings[1]));
            cut_in.push((crossings[1], crossings[0]));
        }
    }
    let cap_n = if agreement { n } else { scale3(n, -1.0) };
    cap_boundary_segments(&mut outside, &cut_out, p0, cap_n);
    cap_boundary_segments(&mut inside, &cut_in, p0, scale3(cap_n, -1.0));
    (outside, inside)
}

fn subtract_box_from_mesh(mesh: RawMesh, min: Vec3, max: Vec3) -> RawMesh {
    let planes: [(Vec3, Vec3, bool); 6] = [
        ([min[0], 0.0, 0.0], [1.0, 0.0, 0.0], true),
        ([max[0], 0.0, 0.0], [1.0, 0.0, 0.0], false),
        ([0.0, min[1], 0.0], [0.0, 1.0, 0.0], true),
        ([0.0, max[1], 0.0], [0.0, 1.0, 0.0], false),
        ([0.0, 0.0, min[2]], [0.0, 0.0, 1.0], true),
        ([0.0, 0.0, max[2]], [0.0, 0.0, 1.0], false),
    ];
    let mut kept = RawMesh::default();
    let mut rem = mesh;
    for (p0, n, agree) in planes {
        if rem.indices.is_empty() { break; }
        let (out, ins) = split_mesh_by_half_space(&rem, p0, n, agree);
        if !out.indices.is_empty() { append_raw(&mut kept, &out, None); }
        rem = ins;
    }
    kept
}

/* ── Swept / Revolved solids ──────────────────────────────────────────────── */

fn rotate_around_axis(p: Vec3, origin: Vec3, axis: Vec3, angle: f64) -> Vec3 {
    let rel = sub3(p, origin);
    let (c, s) = (angle.cos(), angle.sin());
    let kv = cross3(axis, rel);
    let kd = dot3(axis, rel);
    add3(origin, [
        rel[0] * c + kv[0] * s + axis[0] * kd * (1.0 - c),
        rel[1] * c + kv[1] * s + axis[1] * kd * (1.0 - c),
        rel[2] * c + kv[2] * s + axis[2] * kd * (1.0 - c),
    ])
}

fn tessellate_swept_disk(file: &StepFile, ent: &StepEntity) -> Option<RawMesh> {
    let raw_pts = read_curve_3d(file, ent.attrs.first(), 0);
    if raw_pts.len() < 2 { return None; }
    let radius = step::num_of(ent.attrs.get(1)).unwrap_or(0.0);
    if !(radius > 1e-6) { return None; }

    let mut pts = raw_pts.as_slice();
    if let (Some(sp), Some(ep)) = (step::num_of(ent.attrs.get(3)), step::num_of(ent.attrs.get(4))) {
        if ep > sp && sp >= 0.0 && ep <= 1.001 && raw_pts.len() >= 2 {
            let sc = raw_pts.len() - 1;
            let i0 = ((sp * sc as f64).floor() as usize).min(sc - 1);
            let i1 = ((ep * sc as f64).ceil() as usize).max(i0 + 1).min(sc);
            pts = &raw_pts[i0..=i1];
        }
    }
    if pts.len() < 2 { return None; }

    let segs = 14_usize;
    let mut frames: Vec<(Vec3, Vec3)> = Vec::with_capacity(pts.len());
    for i in 0..pts.len() {
        let t = if i == 0 {
            norm3(sub3(pts[1], pts[0]))
        } else if i == pts.len() - 1 {
            norm3(sub3(pts[i], pts[i - 1]))
        } else {
            let s = add3(norm3(sub3(pts[i], pts[i - 1])), norm3(sub3(pts[i + 1], pts[i])));
            if len3(s) > 1e-7 { norm3(s) } else { norm3(sub3(pts[i + 1], pts[i])) }
        };
        let n = if i == 0 {
            let r: Vec3 = if t[2].abs() < 0.9 { [0.0, 0.0, 1.0] } else { [1.0, 0.0, 0.0] };
            norm3(cross3(t, r))
        } else {
            let pn = frames[i - 1].0;
            let proj = sub3(pn, scale3(t, dot3(pn, t)));
            if len3(proj) > 1e-7 { norm3(proj) } else {
                let r: Vec3 = if t[2].abs() < 0.9 { [0.0, 0.0, 1.0] } else { [1.0, 0.0, 0.0] };
                norm3(cross3(t, r))
            }
        };
        let b = norm3(cross3(t, n));
        frames.push((n, b));
    }

    let mut out = RawMesh::default();
    for (i, &c) in pts.iter().enumerate() {
        let (n, b) = frames[i];
        for j in 0..segs {
            let th = (j as f64 / segs as f64) * std::f64::consts::TAU;
            let dir = add3(scale3(n, th.cos()), scale3(b, th.sin()));
            out.positions.extend_from_slice(&add3(c, scale3(dir, radius)));
        }
    }
    for i in 0..(pts.len() - 1) {
        let (ra, rb) = (i * segs, (i + 1) * segs);
        for j in 0..segs {
            let jn = (j + 1) % segs;
            out.indices.extend_from_slice(&[ra + j, ra + jn, rb + jn, ra + j, rb + jn, rb + j]);
        }
    }
    let sc_idx = out.positions.len() / 3;
    out.positions.extend_from_slice(&pts[0]);
    let ec_idx = out.positions.len() / 3;
    out.positions.extend_from_slice(pts.last().unwrap());
    let eb = (pts.len() - 1) * segs;
    for j in 0..segs {
        let jn = (j + 1) % segs;
        out.indices.extend_from_slice(&[sc_idx, jn, j, ec_idx, eb + j, eb + jn]);
    }
    Some(out)
}

fn tessellate_revolved(file: &StepFile, ent: &StepEntity) -> Option<RawMesh> {
    let (outer, holes) = read_profile(file, ent.attrs.first())?;
    let pos_mat = read_axis2_placement(file, ent.attrs.get(1));
    let ax_ent = get_ent(file, ent.attrs.get(2));
    let ax_origin = ax_ent.map(|e| read_pt(file, e.attrs.first())).unwrap_or([0.0, 0.0, 0.0]);
    let ax_dir = ax_ent.map(|e| read_dir(file, e.attrs.get(1), [0.0, 1.0, 0.0])).unwrap_or([0.0, 1.0, 0.0]);
    let raw_angle = step::num_of(ent.attrs.get(3)).unwrap_or(std::f64::consts::TAU);
    if raw_angle.abs() < 1e-6 { return None; }
    let angle = if raw_angle.abs() > std::f64::consts::TAU + 1e-4 { raw_angle.to_radians() } else { raw_angle };
    let closed = (angle.abs() - std::f64::consts::TAU).abs() < 1e-3;
    let steps = (((angle.abs() / std::f64::consts::TAU) * 24.0).ceil() as usize).clamp(8, 36);

    let mut out = RawMesh::default();
    let mut loops = vec![dedupe_loop_2d(&outer)];
    for h in &holes { loops.push(dedupe_loop_2d(h)); }
    for (li, mut lp) in loops.into_iter().enumerate() {
        if lp.len() < 3 { continue; }
        let area = poly_area_2d(&lp);
        if (li == 0 && area < 0.0) || (li > 0 && area > 0.0) { lp.reverse(); }
        let base = out.positions.len() / 3;
        for s in 0..=steps {
            let th = angle * (s as f64) / (steps as f64);
            for p2 in &lp {
                let rp = rotate_around_axis([p2[0], p2[1], 0.0], ax_origin, ax_dir, th);
                out.positions.extend_from_slice(&xform_pt(&pos_mat, rp[0], rp[1], rp[2]));
            }
        }
        let stride = lp.len();
        for s in 0..steps {
            let (r0, r1) = (base + s * stride, base + (s + 1) * stride);
            for i in 0..stride {
                let j = (i + 1) % stride;
                out.indices.extend_from_slice(&[r0 + i, r0 + j, r1 + j, r0 + i, r1 + j, r1 + i]);
            }
        }
    }
    if !closed {
        let (cap_pts, cap_tris) = triangulate_2d(&outer, &holes);
        if cap_pts.len() >= 3 && !cap_tris.is_empty() {
            let b0 = out.positions.len() / 3;
            for p2 in &cap_pts { out.positions.extend_from_slice(&xform_pt(&pos_mat, p2[0], p2[1], 0.0)); }
            for t in cap_tris.chunks_exact(3) { out.indices.extend_from_slice(&[b0 + t[0], b0 + t[2], b0 + t[1]]); }
            let b1 = out.positions.len() / 3;
            for p2 in &cap_pts {
                let rp = rotate_around_axis([p2[0], p2[1], 0.0], ax_origin, ax_dir, angle);
                out.positions.extend_from_slice(&xform_pt(&pos_mat, rp[0], rp[1], rp[2]));
            }
            for t in cap_tris.chunks_exact(3) { out.indices.extend_from_slice(&[b1 + t[0], b1 + t[1], b1 + t[2]]); }
        }
    }
    if out.indices.is_empty() { None } else { Some(out) }
}

/* ── Styling & Colors ─────────────────────────────────────────────────────── */

fn category_color(typ: &str) -> ([f64; 3], f64) {
    match typ {
        "IFCWALL" | "IFCWALLSTANDARDCASE" => ([0.85, 0.85, 0.83], 1.0),
        "IFCSLAB" => ([0.72, 0.74, 0.77], 1.0),
        "IFCROOF" => ([0.68, 0.38, 0.32], 1.0),
        "IFCCOLUMN" | "IFCBEAM" => ([0.48, 0.56, 0.66], 1.0),
        "IFCDOOR" => ([0.64, 0.44, 0.28], 1.0),
        "IFCWINDOW" => ([0.52, 0.78, 0.94], 0.48),
        "IFCCURTAINWALL" => ([0.52, 0.78, 0.94], 0.55),
        "IFCSTAIR" => ([0.62, 0.62, 0.64], 1.0),
        "IFCRAILING" => ([0.35, 0.39, 0.44], 1.0),
        "IFCFURNITURE" | "IFCFURNISHINGELEMENT" => ([0.72, 0.58, 0.42], 1.0),
        "IFCPLATE" => ([0.52, 0.78, 0.94], 0.6),
        "IFCMEMBER" => ([0.52, 0.56, 0.60], 1.0),
        "IFCDUCTSEGMENT" => ([0.42, 0.72, 0.56], 1.0),
        "IFCDUCTFITTING" => ([0.36, 0.66, 0.50], 1.0),
        "IFCPIPESEGMENT" | "IFCFLOWSEGMENT" => ([0.28, 0.60, 0.82], 1.0),
        "IFCPIPEFITTING" | "IFCFLOWFITTING" => ([0.22, 0.52, 0.74], 1.0),
        "IFCFLOWTERMINAL" => ([0.82, 0.56, 0.24], 1.0),
        "IFCFLOWCONTROLLER" | "IFCVALVE" => ([0.76, 0.34, 0.34], 1.0),
        "IFCCABLECARRIERSEGMENT" => ([0.72, 0.64, 0.28], 1.0),
        "IFCCABLECARRIERFITTING" => ([0.64, 0.56, 0.24], 1.0),
        "IFCPUMP" => ([0.66, 0.38, 0.66], 1.0),
        "IFCFAN" => ([0.38, 0.68, 0.64], 1.0),
        _ => ([0.76, 0.78, 0.80], 1.0),
    }
}

fn build_styled_colors(file: &StepFile) -> HashMap<i64, ([f64; 3], f64)> {
    let extract_surface = |ent: &StepEntity| -> Option<([f64; 3], f64)> {
        if ent.typ != "IFCSURFACESTYLE" { return None; }
        for sid in step::refs_of(ent.attrs.get(2)) {
            let Some(sub) = file.entities.get(&sid) else { continue; };
            if sub.typ == "IFCSURFACESTYLERENDERING" || sub.typ == "IFCSURFACESTYLESHADING" {
                let Some(rgb) = get_ent(file, sub.attrs.first()) else { continue; };
                if rgb.typ == "IFCCOLOURRGB" {
                    let r = step::num_of(rgb.attrs.get(1)).unwrap_or(0.75);
                    let g = step::num_of(rgb.attrs.get(2)).unwrap_or(0.75);
                    let b = step::num_of(rgb.attrs.get(3)).unwrap_or(0.75);
                    let transp = step::num_of(sub.attrs.get(1)).unwrap_or(0.0);
                    return Some(([r, g, b], (1.0 - transp).clamp(0.1, 1.0)));
                }
            }
        }
        None
    };
    let mut out = HashMap::new();
    for ent in file.entities.values() {
        if ent.typ != "IFCSTYLEDITEM" { continue; }
        let Some(item_id) = step::ref_of(ent.attrs.first()) else { continue; };
        for sref in step::refs_of(ent.attrs.get(1)) {
            let Some(sent) = file.entities.get(&sref) else { continue; };
            let mut resolved = extract_surface(sent);
            if resolved.is_none() && sent.typ == "IFCPRESENTATIONSTYLEASSIGNMENT" {
                for sub_id in step::refs_of(sent.attrs.first()) {
                    if let Some(sub) = file.entities.get(&sub_id) {
                        resolved = extract_surface(sub);
                        if resolved.is_some() { break; }
                    }
                }
            }
            if let Some(c) = resolved { out.insert(item_id, c); break; }
        }
    }
    out
}

fn build_mep_colors(file: &StepFile) -> HashMap<i64, [f64; 3]> {
    let mut out = HashMap::new();
    for ent in file.entities.values() {
        if ent.typ != "IFCRELDEFINESBYPROPERTIES" { continue; }
        let mut sys = String::new();
        for pid in step::refs_of(ent.attrs.get(5)) {
            let Some(pset) = file.entities.get(&pid) else { continue; };
            if pset.typ != "IFCPROPERTYSET" || step::str_of(pset.attrs.get(2)) != Some("Pset_AmalgativeMep") { continue; }
            for prop_id in step::refs_of(pset.attrs.get(4)) {
                let Some(prop) = file.entities.get(&prop_id) else { continue; };
                if prop.typ == "IFCPROPERTYSINGLEVALUE" && step::str_of(prop.attrs.first()) == Some("System") {
                    if let Some(raw) = step::str_of(prop.attrs.get(2)) {
                        sys = raw.trim().to_ascii_lowercase();
                    }
                    break;
                }
            }
            if !sys.is_empty() { break; }
        }
        let rgb = match sys.as_str() {
            "supply_air" => [2.0 / 255.0, 132.0 / 255.0, 199.0 / 255.0],
            "return_air" => [14.0 / 255.0, 165.0 / 255.0, 233.0 / 255.0],
            "cold_water" => [37.0 / 255.0, 99.0 / 255.0, 235.0 / 255.0],
            "hot_water" => [220.0 / 255.0, 38.0 / 255.0, 38.0 / 255.0],
            "sanitary" => [22.0 / 255.0, 163.0 / 255.0, 74.0 / 255.0],
            "conduit" => [217.0 / 255.0, 119.0 / 255.0, 6.0 / 255.0],
            _ => continue,
        };
        for eid in step::refs_of(ent.attrs.get(4)) {
            out.insert(eid, rgb);
        }
    }
    out
}

/* ── Recursive item walker & top-level extractor ──────────────────────────── */

fn tessellate_item(
    file: &StepFile,
    item_id: i64,
    color_map: &HashMap<i64, ([f64; 3], f64)>,
    inherited: &Mat4,
    depth: usize,
) -> Option<(RawMesh, Option<([f64; 3], f64)>)> {
    if depth > 8 { return None; }
    let ent = file.entities.get(&item_id)?;
    let own_color = color_map.get(&item_id).copied();

    let local: Option<RawMesh> = match ent.typ.as_str() {
        "IFCEXTRUDEDAREASOLID" => tessellate_extruded(file, ent),
        "IFCSWEPTDISKSOLID" | "IFCSWEPTDISKSOLIDPOLYGONAL" => tessellate_swept_disk(file, ent),
        "IFCREVOLVEDAREASOLID" => tessellate_revolved(file, ent),
        "IFCFACETEDBREP" => get_ent(file, ent.attrs.first()).map(|s| tessellate_face_entities(file, &step::refs_of(s.attrs.first()))),
        "IFCSHELLBASEDSURFACEMODEL" | "IFCFACEBASEDSURFACEMODEL" => {
            let mut acc = RawMesh::default();
            for sid in step::refs_of(ent.attrs.first()) {
                if let Some(s) = file.entities.get(&sid) {
                    append_raw(&mut acc, &tessellate_face_entities(file, &step::refs_of(s.attrs.first())), None);
                }
            }
            if acc.indices.is_empty() { None } else { Some(acc) }
        }
        "IFCTRIANGULATEDFACESET" => tessellate_triangulated_face_set(file, ent),
        "IFCPOLYGONALFACESET" => tessellate_polygonal_face_set(file, ent),
        "IFCBOUNDINGBOX" => {
            let c = read_pt(file, ent.attrs.first());
            let (xd, yd, zd) = (step::num_of(ent.attrs.get(1)).unwrap_or(0.0), step::num_of(ent.attrs.get(2)).unwrap_or(0.0), step::num_of(ent.attrs.get(3)).unwrap_or(0.0));
            if xd > 0.0 && yd > 0.0 && zd > 0.0 {
                let (x1, y1, z1) = (c[0] + xd, c[1] + yd, c[2] + zd);
                Some(RawMesh {
                    positions: vec![
                        c[0], c[1], c[2], x1, c[1], c[2], x1, y1, c[2], c[0], y1, c[2],
                        c[0], c[1], z1, x1, c[1], z1, x1, y1, z1, c[0], y1, z1,
                    ],
                    indices: vec![
                        0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
                        2, 3, 7, 2, 7, 6, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5,
                    ],
                })
            } else { None }
        }
        "IFCBOOLEANCLIPPINGRESULT" | "IFCBOOLEANRESULT" => {
            let op = step::enum_of(ent.attrs.first()).unwrap_or("");
            let first_id = step::ref_of(ent.attrs.get(1))?;
            let (first_mesh, first_col) = tessellate_item(file, first_id, color_map, &IDENT4, depth + 1)?;
            let second_ent = get_ent(file, ent.attrs.get(2));
            let clipped = if op == "DIFFERENCE" {
                if let Some(se) = second_ent {
                    if se.typ == "IFCHALFSPACESOLID" || se.typ == "IFCPOLYGONALBOUNDEDHALFSPACE" {
                        let agree_s = step::enum_of(se.attrs.get(1)).unwrap_or("TRUE").to_ascii_uppercase();
                        let agree = agree_s != "F" && agree_s != "FALSE";
                        if let Some(pl) = get_ent(file, se.attrs.first()).filter(|e| e.typ == "IFCPLANE") {
                            let pm = read_axis2_placement(file, pl.attrs.first());
                            split_mesh_by_half_space(&first_mesh, [pm[12], pm[13], pm[14]], norm3([pm[8], pm[9], pm[10]]), agree).0
                        } else { first_mesh }
                    } else { first_mesh }
                } else { first_mesh }
            } else { first_mesh };
            let mut out = RawMesh::default();
            append_raw(&mut out, &clipped, Some(inherited));
            return Some((out, own_color.or(first_col)));
        }
        "IFCMAPPEDITEM" => {
            let map_ent = get_ent(file, ent.attrs.first())?;
            let tgt_ent = get_ent(file, ent.attrs.get(1));
            let origin_mat = read_axis2_placement(file, map_ent.attrs.first());
            let target_mat = tgt_ent.map(|t| read_cartesian_transform3d(file, t)).unwrap_or(IDENT4);
            let rep_ent = get_ent(file, map_ent.attrs.get(1))?;
            let combined = mul4(inherited, &mul4(&target_mat, &origin_mat));
            let mut acc = RawMesh::default();
            let mut found_col = own_color;
            for sub_id in step::refs_of(rep_ent.attrs.get(3)) {
                if let Some((sub_m, sub_c)) = tessellate_item(file, sub_id, color_map, &combined, depth + 1) {
                    append_raw(&mut acc, &sub_m, None);
                    if found_col.is_none() { found_col = sub_c; }
                }
            }
            return if acc.indices.is_empty() { None } else { Some((acc, found_col)) };
        }
        _ => None,
    };

    let m = local?;
    if m.indices.is_empty() { return None; }
    let mut transformed = RawMesh::default();
    append_raw(&mut transformed, &m, Some(inherited));
    Some((transformed, own_color))
}

fn collect_product_mesh(
    file: &StepFile,
    product: &StepEntity,
    placement_cache: &mut HashMap<i64, Mat4>,
    color_map: &HashMap<i64, ([f64; 3], f64)>,
) -> Option<(RawMesh, [f64; 3], f64)> {
    let shape_ent = get_ent(file, product.attrs.get(6))?;
    let world_mat = match step::ref_of(product.attrs.get(5)) {
        Some(pid) => {
            let mut seen = HashSet::new();
            resolve_placement(file, pid, placement_cache, &mut seen)
        }
        None => IDENT4,
    };
    let mut preferred = Vec::new();
    let mut fallback = Vec::new();
    for rid in step::refs_of(shape_ent.attrs.get(2)) {
        let Some(rep) = file.entities.get(&rid) else { continue; };
        let id_lbl = step::str_of(rep.attrs.get(1)).unwrap_or("").to_ascii_lowercase();
        let rep_typ = step::str_of(rep.attrs.get(2)).unwrap_or("").to_ascii_lowercase();
        if id_lbl == "axis" || rep_typ == "curve2d" || rep_typ == "geometriccurveset" { continue; }
        if id_lbl == "body" || id_lbl == "facetation" { preferred.push(rep); } else { fallback.push(rep); }
    }
    let chosen = if preferred.is_empty() { fallback } else { preferred };
    if chosen.is_empty() { return None; }

    let mut mesh = RawMesh::default();
    let mut styled: Option<([f64; 3], f64)> = None;
    for rep in chosen {
        for item_id in step::refs_of(rep.attrs.get(3)) {
            if let Some((m, c)) = tessellate_item(file, item_id, color_map, &world_mat, 0) {
                append_raw(&mut mesh, &m, None);
                if styled.is_none() { styled = c; }
            }
        }
    }
    if mesh.indices.is_empty() { return None; }
    let (cat_col, cat_op) = category_color(&product.typ);
    let (color, opacity) = styled.unwrap_or((cat_col, cat_op));
    Some((mesh, color, opacity))
}

fn mesh_bbox(m: &RawMesh) -> Option<(Vec3, Vec3)> {
    if m.positions.len() < 3 { return None; }
    let (mut min, mut max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for c in m.positions.chunks_exact(3) {
        for k in 0..3 {
            if c[k] < min[k] { min[k] = c[k]; }
            if c[k] > max[k] { max[k] = c[k]; }
        }
    }
    if min[0].is_finite() { Some((min, max)) } else { None }
}

pub fn extract_ifc_meshes(bytes: &[u8]) -> IfcGeoOutput {
    let Some(file) = step::read_step(bytes) else {
        return IfcGeoOutput { parts: Vec::new(), storeys: Vec::new(), length_unit_scale: 1.0, length_unit_label: "m".into(), bbox: None };
    };
    let (unit_scale, unit_label) = resolve_length_units(&file);
    let mut placement_cache = HashMap::new();
    let color_map = build_styled_colors(&file);
    let mep_colors = build_mep_colors(&file);

    let mut openings_by_host: HashMap<i64, Vec<i64>> = HashMap::new();
    let mut opening_ids: HashSet<i64> = HashSet::new();
    for ent in file.entities.values() {
        if ent.typ != "IFCRELVOIDSELEMENT" { continue; }
        if let (Some(hid), Some(oid)) = (step::ref_of(ent.attrs.get(4)), step::ref_of(ent.attrs.get(5))) {
            opening_ids.insert(oid);
            openings_by_host.entry(hid).or_default().push(oid);
        }
    }

    let mut storeys: Vec<IfcStoreyInfo> = Vec::new();
    for ent in file.entities.values() {
        if ent.typ != "IFCBUILDINGSTOREY" { continue; }
        let label = step::str_of(ent.attrs.get(2)).map(|s| s.to_string()).unwrap_or_else(|| format!("Storey #{}", ent.id));
        let elevation = step::num_of(ent.attrs.get(9)).unwrap_or(0.0) * unit_scale;
        storeys.push(IfcStoreyInfo { node_id: format!("ifc:{}", ent.id), label, elevation });
    }
    storeys.sort_by(|a, b| a.elevation.partial_cmp(&b.elevation).unwrap_or(std::cmp::Ordering::Equal));

    let mut parts = Vec::new();
    let (mut g_min, mut g_max) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);

    for ent in file.entities.values() {
        if !ent.typ.starts_with("IFC") || ent.attrs.len() < 7 { continue; }
        if matches!(ent.typ.as_str(),
            "IFCOPENINGELEMENT" | "IFCRELVOIDSELEMENT" | "IFCRELFILLSELEMENT" |
            "IFCRELAGGREGATES" | "IFCRELCONTAINEDINSPATIALSTRUCTURE" |
            "IFCPROJECT" | "IFCSITE" | "IFCBUILDING" | "IFCBUILDINGSTOREY"
        ) || opening_ids.contains(&ent.id) {
            continue;
        }
        let Some((mut mesh, color, opacity)) = collect_product_mesh(&file, ent, &mut placement_cache, &color_map) else {
            continue;
        };
        if let Some(oids) = openings_by_host.get(&ent.id) {
            for &oid in oids {
                if let Some(oent) = file.entities.get(&oid) {
                    if let Some((om, _, _)) = collect_product_mesh(&file, oent, &mut placement_cache, &color_map) {
                        if let Some((omin, omax)) = mesh_bbox(&om) {
                            mesh = subtract_box_from_mesh(mesh, omin, omax);
                        }
                    }
                }
            }
        }
        let tri_count = mesh.indices.len() / 3;
        if tri_count == 0 { continue; }
        let mut pos = Vec::with_capacity(tri_count * 9);
        let mut nrm = Vec::with_capacity(tri_count * 9);
        let mut idx = Vec::with_capacity(tri_count * 3);
        let to_y_up = |i: usize| -> Vec3 {
            [
                mesh.positions[i * 3] * unit_scale,
                mesh.positions[i * 3 + 2] * unit_scale,
                -mesh.positions[i * 3 + 1] * unit_scale,
            ]
        };
        let mut valid_tris = 0_u32;
        for t in mesh.indices.chunks_exact(3) {
            let (a, b, c) = (to_y_up(t[0]), to_y_up(t[1]), to_y_up(t[2]));
            let fn_ = cross3(sub3(b, a), sub3(c, a));
            let area2 = len3(fn_);
            if area2 < 1e-12 || !area2.is_finite() { continue; }
            let n = [fn_[0] / area2, fn_[1] / area2, fn_[2] / area2];
            let base = valid_tris * 3;
            for (k, p) in [a, b, c].into_iter().enumerate() {
                pos.extend_from_slice(&[p[0] as f32, p[1] as f32, p[2] as f32]);
                nrm.extend_from_slice(&[n[0] as f32, n[1] as f32, n[2] as f32]);
                idx.push(base + k as u32);
                for ch in 0..3 {
                    if p[ch] < g_min[ch] { g_min[ch] = p[ch]; }
                    if p[ch] > g_max[ch] { g_max[ch] = p[ch]; }
                }
            }
            valid_tris += 1;
        }
        if valid_tris == 0 { continue; }
        let name = step::str_of(ent.attrs.get(2)).unwrap_or(&ent.typ).to_string();
        let part_col = mep_colors.get(&ent.id).copied().unwrap_or(color);
        parts.push(IfcGeoPart {
            node_id: format!("ifc:{}", ent.id),
            ifc_type: ent.typ.clone(),
            name,
            positions: pos,
            normals: nrm,
            indices: idx,
            color: part_col,
            opacity,
        });
    }

    let bbox = if parts.is_empty() { None } else { Some(Box3 { min: g_min, max: g_max }) };
    IfcGeoOutput { parts, storeys, length_unit_scale: unit_scale, length_unit_label: unit_label, bbox }
}

/// Pack `IfcGeoOutput` into a single zero-base64 binary frame:
/// `[hdr_len u32 LE][hdr_json UTF-8][positions f32 LE][normals f32 LE][indices u32 LE]`.
pub fn pack_ifc_geo_binary(geo: &IfcGeoOutput) -> Result<Vec<u8>, String> {
    let mut part_headers = Vec::with_capacity(geo.parts.len());
    let mut pos_off = 0_usize;
    let mut norm_off = 0_usize;
    let mut idx_off = 0_usize;
    for p in &geo.parts {
        part_headers.push(IfcPartHeader {
            node_id: p.node_id.clone(),
            ifc_type: p.ifc_type.clone(),
            name: p.name.clone(),
            color: p.color,
            opacity: p.opacity,
            pos_offset: pos_off,
            pos_len: p.positions.len(),
            norm_offset: norm_off,
            norm_len: p.normals.len(),
            idx_offset: idx_off,
            idx_len: p.indices.len(),
        });
        pos_off += p.positions.len();
        norm_off += p.normals.len();
        idx_off += p.indices.len();
    }
    let header = IfcGeoHeader {
        parts: part_headers,
        storeys: geo.storeys.clone(),
        length_unit_scale: geo.length_unit_scale,
        length_unit_label: geo.length_unit_label.clone(),
        bbox: geo.bbox.clone(),
        total_pos_floats: pos_off,
        total_norm_floats: norm_off,
        total_idx_u32s: idx_off,
    };
    let hdr_bytes = serde_json::to_vec(&header).map_err(|e| e.to_string())?;
    let total_bytes = 4 + hdr_bytes.len() + (pos_off + norm_off + idx_off) * 4;
    let mut out = Vec::with_capacity(total_bytes);
    out.extend_from_slice(&(hdr_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&hdr_bytes);
    for p in &geo.parts {
        for &v in &p.positions { out.extend_from_slice(&v.to_le_bytes()); }
    }
    for p in &geo.parts {
        for &v in &p.normals { out.extend_from_slice(&v.to_le_bytes()); }
    }
    for p in &geo.parts {
        for &v in &p.indices { out.extend_from_slice(&v.to_le_bytes()); }
    }
    Ok(out)
}

#[tauri::command]
pub fn model3d_extract_ifc_meshes(req: Request<'_>) -> Result<Response, String> {
    let bytes = raw_ipc::raw_body(&req)?;
    let geo = extract_ifc_meshes(bytes);
    Ok(Response::new(pack_ifc_geo_binary(&geo)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn minimal_ifc(body: &str) -> Vec<u8> {
        [
            "ISO-10303-21;",
            "HEADER;",
            "FILE_SCHEMA(('IFC4'));",
            "ENDSEC;",
            "DATA;",
            "#1=IFCPROJECT('0000000000000000000001',$,'Test',$,$,$,$,(#10),#2);",
            "#2=IFCUNITASSIGNMENT((#3));",
            "#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
            "#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#12,$);",
            "#11=IFCCARTESIANPOINT((0.,0.,0.));",
            "#12=IFCAXIS2PLACEMENT3D(#11,$,$);",
            "#13=IFCLOCALPLACEMENT($,#12);",
            body,
            "ENDSEC;",
            "END-ISO-10303-21;",
        ].join("\n").into_bytes()
    }

    #[test]
    fn tessellates_real_model_building_fixture() {
        let bytes = std::fs::read(concat!(env!("CARGO_MANIFEST_DIR"), "/../fixtures/model-building.ifc")).unwrap();
        let geo = extract_ifc_meshes(&bytes);
        assert!(!geo.parts.is_empty(), "expected meshes from model-building.ifc");
        assert_eq!(geo.length_unit_label, "m");
        assert_eq!(geo.storeys.len(), 2);
        assert_eq!(geo.storeys[0].label, "Level 1");
        assert_eq!(geo.storeys[1].label, "Level 2");
        assert_eq!(geo.storeys[1].elevation, 3200.0);
        let packed = pack_ifc_geo_binary(&geo).unwrap();
        assert!(packed.len() > 64);
    }

    #[test]
    fn clips_sloped_roof_and_subtracts_opening_void() {
        let body = [
            "#20=IFCRECTANGLEPROFILEDEF(.AREA.,'WallProf',$,4000.,200.);",
            "#21=IFCAXIS2PLACEMENT3D(#11,$,$);",
            "#22=IFCDIRECTION((0.,0.,1.));",
            "#23=IFCEXTRUDEDAREASOLID(#20,#21,#22,3000.);",
            "#24=IFCCARTESIANPOINT((0.,0.,2500.));",
            "#25=IFCDIRECTION((0.5,0.,0.8660254));",
            "#26=IFCAXIS2PLACEMENT3D(#24,#25,$);",
            "#27=IFCPLANE(#26);",
            "#28=IFCHALFSPACESOLID(#27,.T.);",
            "#29=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#23,#28);",
            "#30=IFCSHAPEREPRESENTATION(#10,'Body','Clipping',(#29));",
            "#31=IFCPRODUCTDEFINITIONSHAPE($,$,(#30));",
            "#32=IFCWALLSTANDARDCASE('1000000000000000000001',$,'Sloped Wall',$,$,#13,#31,'W1',.STANDARD.);",
            "#40=IFCRECTANGLEPROFILEDEF(.AREA.,'DoorVoid',$,1000.,400.);",
            "#41=IFCEXTRUDEDAREASOLID(#40,#21,#22,2000.);",
            "#42=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#41));",
            "#43=IFCPRODUCTDEFINITIONSHAPE($,$,(#42));",
            "#44=IFCOPENINGELEMENT('1000000000000000000002',$,'Door Opening',$,$,#13,#43,'O1',.OPENING.);",
            "#45=IFCRELVOIDSELEMENT('1000000000000000000003',$,$,$,#32,#44);",
        ].join("\n");
        let geo = extract_ifc_meshes(&minimal_ifc(&body));
        assert_eq!(geo.length_unit_scale, 0.001);
        assert_eq!(geo.length_unit_label, "mm");
        assert_eq!(geo.parts.len(), 1);
        let wall = &geo.parts[0];
        let mut max_y_right = f32::NEG_INFINITY;
        let mut hits_opening = 0;
        for v in wall.positions.chunks_exact(3) {
            if v[0] > 1.2 && v[1] > max_y_right { max_y_right = v[1]; }
            if v[0].abs() < 0.45 && v[1] > 0.05 && v[1] < 1.95 { hits_opening += 1; }
        }
        assert!(max_y_right < 2.1 && max_y_right > 1.0, "got max_y_right={max_y_right}");
        assert_eq!(hits_opening, 0);
    }

    #[test]
    fn supports_mep_swept_disk_revolved_and_system_colors() {
        let body = [
            "#20=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1000.,0.,0.),(1707.,293.,0.),(2000.,1000.,0.)));",
            "#21=IFCINDEXEDPOLYCURVE(#20,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4))),$);",
            "#22=IFCSWEPTDISKSOLID(#21,75.,$,$,$);",
            "#23=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#22));",
            "#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));",
            "#25=IFCPIPESEGMENT('4000000000000000000001',$,'HW Run',$,$,#13,#24,'HW1');",
            "#26=IFCPROPERTYSINGLEVALUE('System',$,IFCLABEL('hot_water'),$);",
            "#27=IFCPROPERTYSET('4000000000000000000002',$,'Pset_AmalgativeMep',$,(#26));",
            "#28=IFCRELDEFINESBYPROPERTIES('4000000000000000000003',$,$,$,(#25),#27);",
        ].join("\n");
        let geo = extract_ifc_meshes(&minimal_ifc(&body));
        assert_eq!(geo.parts.len(), 1);
        let p = &geo.parts[0];
        assert!(p.positions.len() > 60);
        assert!((p.color[0] - 220.0 / 255.0).abs() < 1e-4);
        assert!((p.color[1] - 38.0 / 255.0).abs() < 1e-4);
    }
}
