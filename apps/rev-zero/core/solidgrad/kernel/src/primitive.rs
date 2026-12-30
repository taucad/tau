//! Primitive solids. Each is a list of surfaces plus the edges where they meet.

use crate::curve::{meet, settle, Curve};
use crate::error::{Error, Result};
use crate::scalar::{Real, Var};
use crate::solid::{Coedge, Edge, Face, Solid, SurfaceRecord, Vertex};
use crate::spline::Grid;
use crate::surface::{Kind, Surface, IDENTITY};
use crate::vec3::{along, dot, sub, Bounds, P, V3};
use std::sync::Arc;

/// Stored curve tolerance relative to model size.
pub(crate) const CURVE_TOL: f64 = 1e-8;

pub(crate) fn frame(kind: Kind, origin: V3<Var>, x: P, z: P, a: Var, b: Var) -> Surface<Var> {
    let y = crate::vec3::cross(&z, &x);
    Surface {
        kind,
        origin,
        x: x.map(Var::cst),
        y: y.map(Var::cst),
        z: z.map(Var::cst),
        a,
        b,
        cut: 0.0,
        home: 0.0,
        tilt: IDENTITY,
        c: 0.0.into(),
        span: None,
        net: None,
    }
}

pub(crate) fn record(feature: &str, role: &str, source: Surface<Var>) -> SurfaceRecord {
    SurfaceRecord {
        shape: source.value(),
        source,
        name: format!("{feature}/{role}"),
    }
}

pub(crate) fn face(surface: usize, loops: Vec<Vec<Coedge>>, bounds: Bounds) -> Face {
    Face {
        surface,
        sense: 1.0,
        loops,
        base: false,
        bounds,
        outline: Default::default(),
    }
}

fn positive(values: &[&Var]) -> Result<()> {
    if values.iter().all(|v| v.v > 0.0 && v.v.is_finite()) {
        Ok(())
    } else {
        Err(Error::InvalidInput("dimensions must be positive"))
    }
}

/// A box with one corner at the origin.
pub fn block(feature: &str, size: [Var; 3]) -> Result<Solid> {
    positive(&[&size[0], &size[1], &size[2]])?;
    let hi: P = std::array::from_fn(|i| size[i].v);
    let bounds = Bounds { lo: [0.0; 3], hi };
    let mut out = Solid {
        surfaces: vec![],
        vertices: vec![],
        edges: vec![],
        faces: vec![],
        bounds,
        kinks: vec![],
        history: None,
        fit: crate::fit::now(),
        near_misses: crate::fit::missed(),
    };
    // Surface 2i is the low side of axis i and 2i + 1 the high side.
    for i in 0..3 {
        for (high, role) in [(false, "low"), (true, "high")] {
            let mut origin = [0.0; 3].map(Var::cst);
            if high {
                origin[i] = size[i].clone();
            }
            let (mut x, mut z) = ([0.0; 3], [0.0; 3]);
            x[(i + 1) % 3] = 1.0;
            z[i] = if high { 1.0 } else { -1.0 };
            let plane = frame(Kind::Plane, origin, x, z, 0.0.into(), 0.0.into());
            let role = format!("{}-{role}", ["x", "y", "z"][i]);
            out.surfaces.push(record(feature, &role, plane));
        }
    }
    let side = |k: usize, i: usize| 2 * i + (k >> i & 1);
    for (k, p) in bounds.corners().into_iter().enumerate() {
        let on = vec![side(k, 0), side(k, 1), side(k, 2)];
        out.vertices.push(Vertex { p, on });
    }
    for k in 0..8 {
        for i in (0..3).filter(|i| k >> i & 1 == 0) {
            let on = [side(k, (i + 1) % 3), side(k, (i + 2) % 3)];
            let ends = [k, k | 1 << i];
            let (p, q) = (out.vertices[ends[0]].p, out.vertices[ends[1]].p);
            let curve = Curve::line(&out.surfaces[on[0]].shape, &out.surfaces[on[1]].shape, p, q);
            let range = (0.0, curve.length());
            out.edges.push(Edge {
                on,
                between: on,
                curve: Arc::new(curve),
                range,
                ends: Some(ends),
            });
        }
    }
    for s in 0..6 {
        let mut middle = bounds.center();
        middle[s / 2] = if s % 2 == 0 { 0.0 } else { hi[s / 2] };
        let normal = out.surfaces[s].shape.z;
        let mut rest = Vec::new();
        for (i, e) in out
            .edges
            .iter()
            .enumerate()
            .filter(|(_, e)| e.on.contains(&s))
        {
            rest.push(Coedge {
                edge: i,
                forward: out.walk(e, &normal, &middle)?,
            });
        }
        let end =
            |c: &Coedge, last: bool| out.edges[c.edge].ends.unwrap()[(c.forward == last) as usize];
        let mut ring = vec![rest.pop().unwrap()];
        while let Some(i) = rest
            .iter()
            .position(|c| end(c, false) == end(ring.last().unwrap(), true))
        {
            ring.push(rest.swap_remove(i));
        }
        let loops = vec![ring];
        let bounds = out.edge_bounds(&loops);
        out.faces.push(face(s, loops, bounds));
    }
    Ok(out)
}

/// A box whose top is a freeform surface. The poles of the top stand evenly
/// over the base at the given heights, row by row in y.
pub fn terrain(
    feature: &str,
    size: [Var; 2],
    degree: [usize; 2],
    count: [usize; 2],
    heights: &[Var],
) -> Result<Solid> {
    if (0..2).any(|k| degree[k] == 0 || count[k] <= degree[k])
        || heights.len() != count[0] * count[1]
    {
        return Err(Error::InvalidInput("the net does not fit its degree"));
    }
    positive(&heights.iter().collect::<Vec<_>>())?;
    let grid = Grid::uniform(degree, count);
    let poles = (0..heights.len())
        .map(|i| {
            let at = |k: usize, i: usize| Var::cst(grid.greville(k, i)) * size[k].clone();
            let (x, y) = (at(0, i % count[0]), at(1, i / count[0]));
            [x, y, heights[i].clone()]
        })
        .collect();
    let tallest = heights.iter().map(|h| h.v).fold(0.0, f64::max);
    let mut out = block(feature, [size[0].clone(), size[1].clone(), tallest.into()])?;
    let top = Surface::spline(Arc::new(grid), poles);
    let name = &mut out.surfaces[5];
    *name = SurfaceRecord {
        shape: top.value(),
        source: top,
        name: std::mem::take(&mut name.name),
    };
    let shapes: Vec<Surface> = out.surfaces.iter().map(|s| s.shape.clone()).collect();
    for v in out.vertices.iter_mut().filter(|v| v.on.contains(&5)) {
        let s = [&shapes[v.on[0]], &shapes[v.on[1]], &shapes[v.on[2]]];
        v.p[2] = shapes[5].point((v.p[0] > 0.0) as u8 as f64, (v.p[1] > 0.0) as u8 as f64)[2];
        v.p = meet(s, v.p)?;
    }
    let mut room = out.bounds;
    room.include(&out.bounds.lo, 0.01 * out.bounds.diagonal());
    room.include(&out.bounds.hi, 0.01 * out.bounds.diagonal());
    let tol = CURVE_TOL * out.bounds.diagonal();
    for e in &mut out.edges {
        let [a, b] = e.on.map(|s| &shapes[s]);
        let [p, q] = e.ends.unwrap().map(|v| out.vertices[v].p);
        if !e.on.contains(&5) {
            let line = Curve::line(a, b, p, q);
            e.range = (0.0, line.length());
            e.curve = Arc::new(line);
            continue;
        }
        let mut curve = Curve::trace(a, b, p, &room, tol)?;
        let place = |c: &Curve, p: &P| -> Result<f64> {
            let found = c.nearest(a, b, p, tol)?;
            Ok(found.ok_or(Error::Inconsistent("rim missed a corner"))?.0)
        };
        let mut range = (place(&curve, &p)?, place(&curve, &q)?);
        if range.0 > range.1 {
            curve = curve.reversed();
            range = (place(&curve, &p)?, place(&curve, &q)?);
        }
        e.range = range;
        e.curve = Arc::new(curve);
    }
    for i in 0..out.faces.len() {
        out.faces[i].bounds = match out.surfaces[out.faces[i].surface].shape.extent() {
            Some(b) => b.overlap(&out.bounds, 0.0).unwrap_or(b),
            None => out.edge_bounds(&out.faces[i].loops),
        };
    }
    out.check()?;
    Ok(out)
}

/// A side surface around the z axis, closed by flat ends at `0` and `height`.
fn capped(feature: &str, side: Surface<Var>, radii: [f64; 2], height: Var) -> Result<Solid> {
    let (h, r) = (height.v, radii[0].max(radii[1]));
    let zero = || Var::cst(0.0);
    let cap = |z: Var, up: f64| {
        let o = [zero(), zero(), z];
        frame(
            Kind::Plane,
            o,
            [1.0, 0.0, 0.0],
            [0.0, 0.0, up],
            zero(),
            zero(),
        )
    };
    let bounds = Bounds {
        lo: [-r, -r, 0.0],
        hi: [r, r, h],
    };
    let mut out = Solid {
        surfaces: vec![
            record(feature, "side", side),
            record(feature, "start", cap(zero(), -1.0)),
            record(feature, "end", cap(height, 1.0)),
        ],
        vertices: vec![],
        edges: vec![],
        faces: vec![],
        bounds,
        kinks: vec![],
        history: None,
        fit: crate::fit::now(),
        near_misses: crate::fit::missed(),
    };
    let mut room = bounds;
    room.include(&bounds.lo, 0.1 * bounds.diagonal());
    room.include(&bounds.hi, 0.1 * bounds.diagonal());
    let mut rims = [vec![], vec![]];
    let mut around = Vec::new();
    for i in 0..2 {
        let (a, b) = (&out.surfaces[0].shape, &out.surfaces[i + 1].shape);
        let (z, other) = ([0.0, h][i], [h, 0.0][i]);
        let guess = [radii[i], 0.0, z];
        let seed = settle(a, b, guess, &guess, &[0.0, 1.0, 0.0])
            .ok_or(Error::Inconsistent("rim did not converge"))?;
        let curve = Curve::trace(a, b, seed, &room, CURVE_TOL * bounds.diagonal())?;
        if !curve.closed {
            return Err(Error::Inconsistent("rim did not close"));
        }
        let e = Edge {
            on: [0, i + 1],
            between: [0, i + 1],
            range: (0.0, curve.length()),
            curve: Arc::new(curve),
            ends: None,
        };
        // On the side face, the interior lies towards the other rim.
        let normal = a.project(&seed).normal;
        let slope = along(&[0.0; 3], other - z, &[0.0, 0.0, 1.0]);
        let inner = sub(&slope, &normal.map(|n| n * dot(&slope, &normal)));
        let forward = out.walk(&e, &normal, &along(&seed, 1.0, &inner))?;
        let cap_forward = out.walk(&e, &b.z, &[0.0, 0.0, z])?;
        around.push(vec![Coedge { edge: i, forward }]);
        rims[i].push(vec![Coedge {
            edge: i,
            forward: cap_forward,
        }]);
        out.edges.push(e);
    }
    out.faces.push(face(0, around, bounds));
    for (i, rim) in rims.into_iter().enumerate() {
        let b = out.edge_bounds(&rim);
        out.faces.push(face(i + 1, rim, b));
    }
    Ok(out)
}

/// A cylinder standing on the origin along z.
pub fn cylinder(feature: &str, radius: Var, height: Var) -> Result<Solid> {
    positive(&[&radius, &height])?;
    let r = radius.v;
    let origin = [0.0; 3].map(Var::cst);
    let side = frame(
        Kind::Cylinder,
        origin,
        [1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0],
        radius,
        0.0.into(),
    );
    capped(feature, side, [r, r], height)
}

/// A cone standing on the origin along z. One of its radii can be zero.
pub fn cone(feature: &str, bottom: Var, top: Var, height: Var) -> Result<Solid> {
    if (bottom.v == 0.0) != (top.v == 0.0) {
        positive(&[&(bottom.clone() + top.clone()), &height])?;
        let zero = || Var::cst(0.0);
        let ring = crate::sketch::polygon(&[
            [zero(), zero()],
            [bottom, zero()],
            [top, height.clone()],
            [zero(), height],
        ]);
        let mut out = crate::revolve::full_turn(feature, &ring)?;
        for s in &mut out.surfaces {
            let role = match s.shape.kind {
                Kind::Plane if s.shape.origin[2] > 0.0 => "end",
                Kind::Plane => "start",
                _ => "side",
            };
            s.name = format!("{feature}/{role}");
        }
        return Ok(out);
    }
    positive(&[&bottom, &top, &height])?;
    let radii = [bottom.v, top.v];
    let angle = (top - bottom.clone()).atan2(height.clone());
    let origin = [0.0; 3].map(Var::cst);
    let side = frame(
        Kind::Cone,
        origin,
        [1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0],
        bottom,
        angle,
    );
    capped(feature, side, radii, height)
}

/// A sphere centred on the origin. It is one face with no edges.
pub fn sphere(feature: &str, radius: Var) -> Result<Solid> {
    positive(&[&radius])?;
    let r = radius.v;
    let origin = [0.0; 3].map(Var::cst);
    let s = frame(
        Kind::Sphere,
        origin,
        [1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0],
        radius,
        0.0.into(),
    );
    let bounds = Bounds {
        lo: [-r; 3],
        hi: [r; 3],
    };
    let whole = Face {
        base: true,
        ..face(0, vec![], bounds)
    };
    Ok(Solid {
        surfaces: vec![record(feature, "surface", s)],
        vertices: vec![],
        edges: vec![],
        faces: vec![whole],
        bounds,
        kinks: vec![],
        history: None,
        fit: crate::fit::now(),
        near_misses: crate::fit::missed(),
    })
}
