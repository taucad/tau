//! What the faces and edges of a solid look like, to list them and choose
//! among them.

use crate::error::Result;
use crate::fit;
use crate::solid::Solid;
use crate::surface::Kind;
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, P};

#[derive(Clone, Debug)]
pub struct FaceInfo {
    /// The surface's name.
    pub name: String,
    pub kind: Kind,
    pub area: f64,
    /// The centroid of the face, which need not lie on it.
    pub center: P,
    /// The outward normal, if the face is flat.
    pub normal: Option<P>,
    /// The axis of a round surface that has one, as a point and a direction.
    pub axis: Option<[P; 2]>,
    /// The radius of a cylinder or a ball, or of the tube of a ring or a coil.
    pub radius: Option<f64>,
    /// Whether the material is outside of a round surface, as around a hole.
    pub hollow: bool,
    /// The edges around the face.
    pub edges: Vec<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Path {
    Line,
    /// A circle or a part of one.
    Circle,
    Other,
}

/// How the material lies at an edge.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fold {
    /// It sticks out, as on the edges of a box.
    Convex,
    /// It is a groove, as where a post stands on a plate.
    Concave,
    /// The faces go on into each other without a crease.
    Smooth,
}

#[derive(Clone, Debug)]
pub struct EdgeInfo {
    /// The faces on both sides. They can be the same.
    pub faces: [usize; 2],
    pub kind: Path,
    pub fold: Fold,
    pub length: f64,
    /// The centroid of the edge, which is the centre of a whole circle.
    pub center: P,
    /// The direction of a line, or the axis of a circle.
    pub direction: Option<P>,
    pub radius: Option<f64>,
    /// `None` for an edge that closes on itself.
    pub ends: Option<[P; 2]>,
}

impl Solid {
    /// A description of every face, by index.
    pub fn describe_faces(&self) -> Result<Vec<FaceInfo>> {
        let sums = self.integrate()?;
        let each = self.faces.iter().enumerate().map(|(i, f)| {
            let record = &self.surfaces[f.surface];
            let s = &record.shape;
            let flat = s.kind == Kind::Plane;
            let round = matches!(
                s.kind,
                Kind::Cylinder | Kind::Cone | Kind::Torus | Kind::Helix
            );
            let mut edges: Vec<usize> = f.loops.iter().flatten().map(|c| c.edge).collect();
            edges.sort();
            edges.dedup();
            FaceInfo {
                name: record.name.clone(),
                kind: s.kind,
                area: sums.areas[i],
                center: add(&sums.center, &sums.middles[i]),
                normal: flat.then(|| scale(&s.z, &f.sense)),
                axis: round.then_some([s.origin, s.z]),
                radius: match s.kind {
                    Kind::Cylinder | Kind::Sphere => Some(s.a),
                    Kind::Torus | Kind::Helix => Some(s.b),
                    _ => None,
                },
                hollow: !flat && s.kind != Kind::Spline && f.sense < 0.0,
                edges,
            }
        });
        Ok(each.collect())
    }

    /// A description of every edge, by index.
    pub fn describe_edges(&self) -> Result<Vec<EdgeInfo>> {
        let _fit = fit::from(&[self]);
        let size = self.bounds.diagonal();
        let mut sides = vec![[usize::MAX; 2]; self.edges.len()];
        for (i, f) in self.faces.iter().enumerate() {
            for c in f.loops.iter().flatten() {
                sides[c.edge][!c.forward as usize] = i;
            }
        }
        let folds = self.folds(&sides)?;
        let rule = crate::measure::gauss(8);
        let mut out = Vec::new();
        for (i, e) in self.edges.iter().enumerate() {
            let (lo, hi) = e.range;
            let (mut length, mut moment) = (0.0, [0.0; 3]);
            let start = self.sample(e, lo)?.p;
            for w in Self::spans(e).windows(2) {
                let half = 0.5 * (w[1] - w[0]);
                for (x, weight) in &rule {
                    let at = self.sample(e, w[0] + half * (1.0 + x))?;
                    let ds = weight * half * at.speed;
                    length += ds;
                    moment = along(&moment, ds, &sub(&at.p, &start));
                }
            }
            let row = (0..=8)
                .map(|k| self.sample(e, lo + (hi - lo) * k as f64 / 8.0))
                .collect::<Result<Vec<_>>>()?;
            let (kind, direction, radius) =
                path(&row.iter().map(|s| s.p).collect::<Vec<_>>(), size);
            out.push(EdgeInfo {
                faces: sides[i],
                kind,
                fold: folds[i],
                length,
                center: along(&start, 1.0 / length, &moment),
                direction,
                radius,
                ends: e.ends.map(|v| v.map(|i| self.vertices[i].p)),
            });
        }
        Ok(out)
    }

    /// How the material lies at each edge, given the faces that have it on
    /// their left as it runs forward and backward.
    pub(crate) fn folds(&self, sides: &[[usize; 2]]) -> Result<Vec<Fold>> {
        let mut out = vec![Fold::Smooth; self.edges.len()];
        for i in self.sharp_edges()? {
            let e = &self.edges[i];
            let mid = self.sample(e, 0.5 * (e.range.0 + e.range.1))?;
            let [a, b] = sides[i].map(|f| self.outward(&self.faces[f], &mid.p));
            out[i] = if dot(&cross(&a, &mid.tangent), &b) < 0.0 {
                Fold::Convex
            } else {
                Fold::Concave
            };
        }
        Ok(out)
    }
}

/// The kind of curve through nine points in order, with its direction or axis
/// and its radius.
fn path(p: &[P], size: f64) -> (Path, Option<P>, Option<f64>) {
    let near = 1e-7 * size;
    let chord = sub(&p[8], &p[0]);
    if norm(&chord) > near {
        let way = unit(&chord);
        let off = |q: &P| norm(&cross(&sub(q, &p[0]), &way));
        if p.iter().all(|q| off(q) < near) {
            return (Path::Line, Some(way), None);
        }
    }
    // The circle through three of them.
    let (a, b) = (sub(&p[3], &p[0]), sub(&p[6], &p[0]));
    let n = cross(&a, &b);
    let square = dot(&n, &n);
    if square > 0.0 {
        let to = add(
            &scale(&cross(&b, &n), &dot(&a, &a)),
            &scale(&cross(&n, &a), &dot(&b, &b)),
        );
        let middle = along(&p[0], 0.5 / square, &to);
        let (radius, axis) = (dist(&middle, &p[0]), unit(&n));
        let off = |q: &P| {
            let w = sub(q, &middle);
            dot(&w, &axis).abs().max((norm(&w) - radius).abs())
        };
        if p.iter().all(|q| off(q) < near) {
            return (Path::Circle, Some(axis), Some(radius));
        }
    }
    (Path::Other, None, None)
}
