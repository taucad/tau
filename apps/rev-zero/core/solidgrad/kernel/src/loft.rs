// Changed for Rev0, as README.md beside `src` says.
//! Solids whose walls run from section to section.
//!
//! Each side of a section is joined to the side with the same number in the next one.
//! Walls are ruled, or run smoothly through all sections. A section that is one smooth
//! closed curve has no corners of its own. It is divided where the corners of its
//! neighbour point to. Two sections with other numbers of corners divide each other so.

use crate::boolean::steadiest;
use crate::curve::Curve;
use crate::error::{Error, Result};
use crate::folds::{patches, Tube};
use crate::intersect::{crossings, Bound};
use crate::primitive::{face, record, CURVE_TOL};
use crate::scalar::{Real, Var};
use crate::sketch::{check_rings, direction, Frame, Point2, Ring, Side};
use crate::solid::{Coedge, Edge, Kink, Place, Solid, Tolerance, Vertex};
use crate::spline::Grid;
use crate::spread;
use crate::strand::{paced, ruled, shared, sheet, weave, End, Strand};
use crate::surface::{Kind, Surface, IDENTITY};
use crate::vec3::{add, cross, dist, dot, norm, scale, sub, unit, Bounds, P, V3};
use std::f64::consts::TAU;
use std::sync::Arc;

/// Walls that meet at a smaller sine than this need a plane across their edge.
const SMOOTH: f64 = 1e-3;

fn value(p: &V3<Var>) -> P {
    p.clone().map(|v| v.v)
}

fn plane(origin: V3<Var>, x: V3<Var>, z: V3<Var>) -> Surface<Var> {
    Surface {
        kind: Kind::Plane,
        origin,
        y: cross(&z, &x),
        x,
        z,
        a: 0.0.into(),
        b: 0.0.into(),
        cut: 0.0,
        home: 0.0,
        tilt: IDENTITY,
        c: 0.0.into(),
        span: None,
        net: None,
    }
}

fn mean<const N: usize>(points: &[[Var; N]]) -> [Var; N] {
    let share = Var::from(1.0 / points.len() as f64);
    let sum = |k: usize| points.iter().fold(Var::from(0.0), |s, p| s + p[k].clone());
    std::array::from_fn(|k| sum(k) * share.clone())
}

/// The plane through the corners `[p, q, q above, p above]` of a wall, with its normal
/// pointing out when `p` to `q` runs counter-clockwise. Only if all the poles lie on it
/// and stay there as the parameters change.
fn flat(corners: [&V3<Var>; 4], poles: &[V3<Var>], size: f64) -> Result<Option<Surface<Var>>> {
    let [p, q, r, s] = corners;
    let x = direction(&sub(q, p))?;
    let rise = add(&sub(s, p), &sub(r, q));
    let z = cross(&x, &rise);
    if norm(&value(&z)) < 1e-9 * size {
        return Err(Error::InvalidInput("a loft wall has no area"));
    }
    let z = direction(&z)?;
    let stays = |c: &V3<Var>| {
        let off = dot(&sub(c, p), &z);
        off.v.abs() < 1e-12 * size && off.d.iter().all(|d| d.abs() < 1e-11 * (1.0 + size))
    };
    let all = poles.iter().all(stays);
    Ok(all.then(|| plane(p.clone(), x, z)))
}

/// A wall over rows of poles that follow `like`.
fn wall(
    like: &Strand<3>,
    rows: Vec<Vec<V3<Var>>>,
    degree: usize,
    knots: &[(f64, usize)],
    size: f64,
) -> Result<Surface<Var>> {
    if !like.closed {
        let (low, high) = (&rows[0], &rows[rows.len() - 1]);
        let last = low.len() - 1;
        let corners = [&low[0], &low[last], &high[last], &high[0]];
        // A curved wall can start and end in one line.
        let curved = like.degree > 1 || degree > 1;
        match flat(corners, &rows.concat(), size) {
            Ok(Some(plane)) => return Ok(plane),
            Err(e) if !curved => return Err(e),
            _ => {}
        }
    }
    Ok(sheet(like, rows, degree, knots))
}

/// One section, walked so that it turns left seen from the next one.
struct Section {
    frame: Frame,
    /// The normal of its plane times the area it encloses.
    area: P,
    outline: Outline,
}

enum Outline {
    /// Sides between corners.
    Cornered(Vec<Side>),
    /// One smooth closed curve, with a point inside.
    Smooth(Side, Point2),
}

impl Section {
    fn new(frame: &Frame, sides: &[Side]) -> Result<Self> {
        let frame = frame.square()?;
        let numbers = sides.iter().flat_map(Side::numbers);
        let extent = numbers.map(|v| v.v.abs()).fold(0.0, f64::max);
        let ring = [Ring::new(sides.to_vec(), extent)?];
        check_rings(&ring, extent)?;
        let [ring] = ring;
        let up = value(&cross(&frame.x, &frame.y));
        let area = scale(&up, &ring.area());
        let outline = match &ring.sides[..] {
            [one] => {
                let inside = match &one.arc {
                    Some((center, _)) => center.clone(),
                    None => {
                        let whole = one.strand(&one.start, &ring.shapes[0], true);
                        let at = |k: usize| whole.at(k as f64 / 16.0);
                        mean(&(0..16).map(at).collect::<Vec<_>>())
                    }
                };
                Outline::Smooth(one.clone(), inside)
            }
            _ => Outline::Cornered(sides.to_vec()),
        };
        Ok(Section {
            frame,
            area,
            outline,
        })
    }

    /// Points that say where the section is: its corners, or the start of a smooth one.
    fn corners(&self) -> Vec<V3<Var>> {
        let place = |s: &Side| self.frame.place(&s.start);
        match &self.outline {
            Outline::Cornered(sides) => sides.iter().map(place).collect(),
            Outline::Smooth(side, _) => vec![place(side)],
        }
    }

    fn middle(&self) -> V3<Var> {
        match &self.outline {
            Outline::Cornered(_) => mean(&self.corners()),
            Outline::Smooth(_, inside) => self.frame.place(inside),
        }
    }

    fn reverse(&mut self) {
        self.area = self.area.map(|x| -x);
        match &mut self.outline {
            Outline::Cornered(sides) => {
                let n = sides.len();
                // The last corner comes first.
                let back = |i: usize| {
                    let i = (2 * n - 2 - i) % n;
                    sides[i].back(&sides[(i + 1) % n].start)
                };
                *sides = (0..n).map(back).collect();
            }
            Outline::Smooth(side, _) => *side = side.back(&side.start),
        }
    }

    /// The sides as curves, for a section with corners.
    fn strands(&self, sides: &[Side]) -> Result<Vec<Strand<3>>> {
        let n = sides.len();
        let numbers = sides.iter().flat_map(Side::numbers);
        let extent = numbers.map(|v| v.v.abs()).fold(0.0, f64::max);
        let strand = |i: usize| {
            let next = &sides[(i + 1) % n].start;
            let shape = sides[i].shape(next, n == 1, extent)?;
            Ok(self.frame.lift(&sides[i].strand(next, &shape, n == 1)))
        };
        (0..n).map(strand).collect()
    }

    /// The normal of its plane, for which it turns left.
    fn normal(&self) -> V3<Var> {
        let up = cross(&self.frame.x, &self.frame.y);
        let way = dot(&value(&up), &self.area).signum();
        scale(&up, &way.into())
    }

    /// Divide a smooth outline in the directions of points of another section, seen from
    /// a centre there and turned with its plane.
    fn divided(
        &self,
        side: &Side,
        inside: &Point2,
        other: &Section,
        to: &[V3<Var>],
        from: &V3<Var>,
    ) -> Result<Vec<Strand<3>>> {
        let lost = Error::InvalidInput(
            "the corners of a loft section do not go around a smooth one; give both the same corners",
        );
        let n = to.len();
        let mut ways: Vec<Point2> = Vec::new();
        let (here, there) = (self.normal(), other.normal());
        for p in to {
            let d = swung(&sub(p, from), &there, &here)?;
            if norm(&value(&d)) == 0.0 {
                return Err(lost);
            }
            ways.push([dot(&d, &self.frame.x), dot(&d, &self.frame.y)]);
        }
        // Both must go around once, the same way.
        let angle = |w: &Point2| w[1].v.atan2(w[0].v);
        let turns = (0..n).map(|i| (angle(&ways[(i + 1) % n]) - angle(&ways[i])).rem_euclid(TAU));
        let turns: Vec<f64> = turns.collect();
        if n > 1 && (turns.iter().any(|t| *t < 1e-6) || turns.iter().sum::<f64>() > 1.5 * TAU) {
            return Err(lost);
        }
        if let Some((center, ccw)) = &side.arc {
            let arm = [0, 1].map(|k| side.start[k].clone() - center[k].clone());
            let length = |p: &Point2| {
                let [x, y] = p.clone();
                (x.clone() * x + y.clone() * y).sqrt()
            };
            let start = |way: &Point2| -> Side {
                let k = length(&arm) / length(way);
                let at = [0, 1].map(|i| center[i].clone() + way[i].clone() * k.clone());
                Side::arc(at, center.clone(), *ccw)
            };
            let sides: Vec<Side> = ways.iter().map(start).collect();
            return self.strands(&sides);
        }
        let numbers = side.numbers().map(|v| v.v.abs());
        let shape = side.shape(&side.start, true, numbers.fold(0.0, f64::max))?;
        let whole = side.strand(&side.start, &shape, true);
        let mut cuts = Vec::new();
        for way in &ways {
            // How far a point lies beside the ray, and how far along it.
            let seen = |p: [f64; 2]| {
                let d = [p[0] - inside[0].v, p[1] - inside[1].v];
                let [x, y] = [way[0].v, way[1].v];
                (x * d[1] - y * d[0], x * d[0] + y * d[1])
            };
            let beside = |t: f64| seen(whole.sample(t).0);
            let steps = 256;
            let at = |k: usize| k as f64 / steps as f64;
            let marks: Vec<(f64, f64)> = (0..=steps).map(|k| beside(at(k))).collect();
            let hits = (0..steps).filter(|&k| {
                let (a, b) = (marks[k], marks[k + 1]);
                (a.0 < 0.0) != (b.0 < 0.0) && a.1.max(b.1) > 0.0
            });
            let hits: Vec<usize> = hits.collect();
            let [k] = hits[..] else { return Err(lost) };
            let (mut lo, mut hi) = (at(k), at(k + 1));
            for _ in 0..60 {
                let mid = 0.5 * (lo + hi);
                if (beside(mid).0 < 0.0) == (marks[k].0 < 0.0) {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            // The point stays on the ray as either of them moves.
            let p = whole.at(lo);
            let slope = whole.sample(lo).1;
            let d = [0, 1].map(|i| p[i].clone() - inside[i].clone());
            let off = way[0].clone() * d[1].clone() - way[1].clone() * d[0].clone();
            let rate = way[0].v * slope[1] - way[1].v * slope[0];
            if rate <= 0.0 && n > 1 || rate == 0.0 {
                return Err(lost);
            }
            let d = off.d.iter().map(|x| -x / rate).collect();
            cuts.push(Var::with_rates(lo, d));
        }
        let part = |i: usize| {
            let mut to = cuts[(i + 1) % n].clone();
            if to.v <= cuts[i].v {
                to.v += 1.0;
            }
            self.frame.lift(&whole.part(&cuts[i], &to))
        };
        Ok((0..n).map(part).collect())
    }
}

/// A wall between two sections, or through all of them.
struct Band {
    /// Has the degree and the knots of all rows.
    like: Strand<3>,
    rows: Vec<Vec<V3<Var>>>,
    /// Those from row to row.
    degree: usize,
    knots: Vec<(f64, usize)>,
}

impl Band {
    /// The edge at the start of the rows.
    fn upright(&self) -> Strand<3> {
        Strand {
            degree: self.degree,
            knots: self.knots.clone(),
            closed: false,
            poles: self.rows.iter().map(|r| r[0].clone()).collect(),
        }
    }
}

struct Builder {
    out: Solid,
    feature: String,
    size: f64,
}

impl Builder {
    fn surface(&mut self, role: &str, s: Surface<Var>) -> usize {
        self.out.surfaces.push(record(&self.feature, role, s));
        self.out.surfaces.len() - 1
    }

    /// Add the edge along a curve that both walls `between` contain. `across` is a
    /// surface through it for walls that are nearly tangent.
    fn edge(
        &mut self,
        between: [usize; 2],
        ends: Option<[usize; 2]>,
        path: &Strand<3>,
        across: impl FnOnce(&mut Self) -> Result<usize>,
    ) -> Result<()> {
        // The walls can also pass through tangency somewhere along the edge.
        let (mut least, mut most) = (f64::INFINITY, f64::NEG_INFINITY);
        let steps = 8 * (path.knots.len() - 1);
        let (from, to) = path.ends();
        for k in 0..=steps {
            let (at, way) = path.sample(from + (to - from) * k as f64 / steps as f64);
            let [m, n] = between.map(|s| self.out.surfaces[s].shape.project(&at).normal);
            let sine = dot(&cross(&m, &n), &unit(&way));
            (least, most) = (least.min(sine), most.max(sine));
        }
        let on = if least < SMOOTH && most > -SMOOTH {
            [between[0], across(self)?]
        } else {
            between
        };
        let [a, b] = on.map(|s| &self.out.surfaces[s].shape);
        let curve = match ends {
            Some(ends) if path.degree == 1 => {
                let [p, q] = ends.map(|v| self.out.vertices[v].p);
                Curve::line(a, b, p, q)
            }
            _ => path.edge(a, b, &|t| Ok(path.sample(t)), CURVE_TOL * self.size)?,
        };
        for (v, s) in ends.iter().flatten().flat_map(|v| on.map(|s| (*v, s))) {
            let known = &mut self.out.vertices[v].on;
            if !known.contains(&s) {
                known.push(s);
            }
        }
        self.out.edges.push(Edge {
            on,
            between,
            range: (0.0, curve.length()),
            curve: Arc::new(curve),
            ends,
        });
        Ok(())
    }
}

/// Join sections by ruled walls. A `closed` loft returns to its first section and has
/// no flat ends.
pub fn loft(feature: &str, sections: &[(Frame, Vec<Side>)], closed: bool) -> Result<Solid> {
    join(feature, sections, closed, false)
}

/// Join sections by walls that run smoothly through all of them, with even curvature
/// along the way. They do not bend at the first and the last section.
pub fn smooth_loft(feature: &str, sections: &[(Frame, Vec<Side>)], closed: bool) -> Result<Solid> {
    join(feature, sections, closed, true)
}

/// Sections, the sides of each, whether they were turned, and what `divide` says of
/// corners that only happen to face each other.
type Matched = (Vec<Section>, Vec<Vec<Strand<3>>>, bool, Vec<(usize, usize)>);

/// Bring sections into order and divide them alike.
fn matched(sections: &[(Frame, Vec<Side>)], closed: bool) -> Result<Matched> {
    let made: Result<Vec<Section>> = sections.iter().map(|(f, s)| Section::new(f, s)).collect();
    let mut made = made?;
    let last = made.len() - 1;
    let middles: Vec<P> = made.iter().map(|s| value(&s.middle())).collect();
    // Which way the loft goes at each section.
    let ahead = |i: usize| -> P {
        let (a, b) = match (closed, i) {
            (_, 0) => (0, 1),
            (true, _) => (i - 1, (i + 1) % (last + 1)),
            (false, _) => (i - 1, (i + 1).min(last)),
        };
        sub(&middles[b], &middles[a])
    };
    let cornered = |s: &Section| matches!(s.outline, Outline::Cornered(_));
    // Those with corners are drawn alike, so they turn together.
    let first = made.iter().position(cornered);
    let turned = first.is_some_and(|i| dot(&made[i].area, &ahead(i)) < 0.0);
    for (i, s) in made.iter_mut().enumerate() {
        if if cornered(s) {
            turned
        } else {
            dot(&s.area, &ahead(i)) < 0.0
        } {
            s.reverse();
        }
    }
    let mut strands: Vec<Option<Vec<Strand<3>>>> = Vec::new();
    for s in &made {
        strands.push(match &s.outline {
            Outline::Cornered(sides) => Some(s.strands(sides)?),
            Outline::Smooth(..) => None,
        });
    }
    if let (None, Outline::Smooth(side, _)) = (first, &made[0].outline) {
        strands[0] = Some(made[0].strands(std::slice::from_ref(side))?);
    }
    // Smooth sections take their corners from a neighbour that has them, so that the
    // walls do not twist.
    while strands.iter().any(Option::is_none) {
        let known = strands.clone();
        for (i, s) in made.iter().enumerate() {
            let (None, Outline::Smooth(side, inside)) = (&known[i], &s.outline) else {
                continue;
            };
            let before = if i > 0 {
                Some(i - 1)
            } else {
                closed.then_some(last)
            };
            let after = if i < last {
                Some(i + 1)
            } else {
                closed.then_some(0)
            };
            for k in before.into_iter().chain(after) {
                if let (Some(there), None) = (&known[k], &strands[i]) {
                    let to: Vec<V3<Var>> = there.iter().map(|s| s.at(0.0)).collect();
                    let from = made[k].middle();
                    strands[i] = Some(s.divided(side, inside, &made[k], &to, &from)?);
                }
            }
        }
    }
    let strands: Vec<Vec<Strand<3>>> = strands.into_iter().flatten().collect();
    if strands.iter().all(|s| s.len() == strands[0].len()) {
        return Ok((made, strands, turned, vec![]));
    }
    let stations: Result<Vec<Station>> = made.iter().zip(&strands).map(Station::new).collect();
    let (strands, parting) = divide(&stations?, closed)?;
    Ok((made, strands, turned, parting))
}

/// A section as seen from its middle, the mean of its outline by length.
struct Station<'a> {
    frame: &'a Frame,
    normal: V3<Var>,
    middle: V3<Var>,
    sides: &'a [Strand<3>],
}

/// A place on a section: how far along which side.
#[derive(Clone)]
struct Spot {
    side: usize,
    at: Var,
}

impl<'a> Station<'a> {
    fn new((section, sides): (&'a Section, &'a Vec<Strand<3>>)) -> Result<Self> {
        let (mut long, mut sum) = (Var::from(0.0), [0.0; 3].map(Var::from));
        for (l, s) in sides.iter().map(Strand::moments) {
            long = long + l;
            sum = add(&sum, &s);
        }
        Ok(Station {
            frame: &section.frame,
            normal: section.normal(),
            middle: scale(&sum, &(Var::from(1.0) / long)),
            sides,
        })
    }

    /// The way from the middle to a point of the section, in its frame.
    fn seen(&self, p: &V3<Var>) -> Point2 {
        let d = sub(p, &self.middle);
        [dot(&d, &self.frame.x), dot(&d, &self.frame.y)]
    }

    /// The place that faces one of another section, and whether they only happen to
    /// be corners both: the parameters that move them apart.
    fn facing(&self, other: &Station, spot: &Spot, tol: f64) -> Result<(Spot, Vec<usize>)> {
        let lost = Error::InvalidInput(
            "the corners of two loft sections do not go around both; give them equally many",
        );
        let from = sub(&other.sides[spot.side].along(&spot.at), &other.middle);
        let way = swung(&from, &other.normal, &self.normal)?;
        let way = [dot(&way, &self.frame.x), dot(&way, &self.frame.y)];
        let long = (way[0].clone() * way[0].clone() + way[1].clone() * way[1].clone()).sqrt();
        if long.v <= tol {
            return Err(lost);
        }
        let way = way.map(|x| x / long.clone());
        // How far a point lies beside the ray, and how far along it.
        let beside = |p: &V3<Var>| {
            let [x, y] = self.seen(p);
            let off = way[0].clone() * y.clone() - way[1].clone() * x.clone();
            (off, way[0].v * x.v + way[1].v * y.v)
        };
        let ends: Vec<(Var, f64)> = self.sides.iter().map(|s| beside(&s.at(0.0))).collect();
        for (side, (off, far)) in ends.iter().enumerate() {
            if off.v.abs() <= tol && *far > 0.0 {
                let moves = |d: &f64| d.abs() > 1e-9 * (1.0 + far);
                let apart = off.d.iter().enumerate().filter(|x| moves(x.1));
                let at = Var::from(0.0);
                return Ok((Spot { side, at }, apart.map(|x| x.0).collect()));
            }
        }
        // Seen from inside, the outline passes the ray once.
        let mut hits = Vec::new();
        for (side, s) in self.sides.iter().enumerate() {
            let steps = if s.degree == 1 {
                1
            } else {
                8 * (s.knots.len() - 1).max(8)
            };
            let mut marks = vec![(ends[side].0.v, ends[side].1)];
            for k in 1..steps {
                let (off, far) = beside(&s.at(k as f64 / steps as f64));
                marks.push((off.v, far));
            }
            let next = &ends[(side + 1) % ends.len()];
            marks.push((next.0.v, next.1));
            for (k, w) in marks.windows(2).enumerate() {
                if (w[0].0 < 0.0) == (w[1].0 < 0.0) {
                    continue;
                }
                let (mut lo, mut hi) = (k as f64 / steps as f64, (k + 1) as f64 / steps as f64);
                for _ in 0..60 {
                    let mid = 0.5 * (lo + hi);
                    if (beside(&s.at(mid)).0.v < 0.0) == (w[0].0 < 0.0) {
                        lo = mid;
                    } else {
                        hi = mid;
                    }
                }
                let (off, far) = beside(&s.at(lo));
                if far > 0.0 {
                    let slope = s.sample(lo).1.map(Var::from);
                    let [x, y] = [dot(&slope, &self.frame.x), dot(&slope, &self.frame.y)];
                    let rate = way[0].v * y.v - way[1].v * x.v;
                    hits.push((side, lo, off, rate));
                }
            }
        }
        let [(side, at, off, rate)] = &hits[..] else {
            return Err(lost);
        };
        // The outline turns left around its middle, or right if its frame is upside down.
        if rate
            * dot(
                &value(&cross(&self.frame.x, &self.frame.y)),
                &value(&self.normal),
            )
            <= 0.0
        {
            return Err(lost);
        }
        let d = off.d.iter().map(|x| -x / rate).collect();
        let at = Var::with_rates(*at, d);
        Ok((Spot { side: *side, at }, vec![]))
    }
}

/// A direction after the least rotation that brings one normal to another.
fn swung(d: &V3<Var>, from: &V3<Var>, to: &V3<Var>) -> Result<V3<Var>> {
    let along = dot(from, to);
    if along.v < -0.999 {
        return Err(Error::InvalidInput("loft sections turn back on each other"));
    }
    let k = dot(d, to) / (Var::from(1.0) + along);
    Ok(sub(d, &scale(&add(from, to), &k)))
}

/// Places that face each other, one on each section.
struct Thread {
    spots: Vec<Spot>,
    /// The parameters that would make several strings of it.
    parting: Vec<usize>,
}

/// Divide sections with other numbers of corners alike. A corner divides the next
/// section at the point that faces it, seen from the middle of either, and so on from
/// section to section. Between sections with equally many corners it stays as far along
/// its side. That leaves the walls between those as they are.
///
/// Also returns the numbers of sides that meet where corners only happen to face each
/// other, with the parameters that part them. The two walls then have a narrow one
/// between them, which matters to area but not to volume.
#[allow(clippy::type_complexity)]
fn divide(
    stations: &[Station],
    closed: bool,
) -> Result<(Vec<Vec<Strand<3>>>, Vec<(usize, usize)>)> {
    let count = stations.len();
    let mut bounds = Bounds::empty();
    for p in stations.iter().flat_map(|s| s.sides).flat_map(|s| &s.poles) {
        bounds.include(&value(p), 0.0);
    }
    let tol = Tolerance::for_size(bounds.diagonal()).on;
    let crossed = Error::InvalidInput("the corners of loft sections face each other out of order");
    let mut known: Vec<Vec<bool>> = stations
        .iter()
        .map(|s| vec![false; s.sides.len()])
        .collect();
    let mut strings: Vec<Thread> = Vec::new();
    for start in 0..count {
        for side in 0..stations[start].sides.len() {
            if known[start][side] {
                continue;
            }
            known[start][side] = true;
            let at = Var::from(0.0);
            let mut spots = vec![Spot { side, at }; count];
            let mut parting = Vec::new();
            // Around a closed loft, half of the sections each way.
            let ahead = if closed { count / 2 } else { count - 1 - start };
            let behind = if closed { count - 1 - ahead } else { start };
            for (steps, way) in [(ahead, 1), (behind, count - 1)] {
                let mut from = start;
                for _ in 0..steps {
                    let to = (from + way) % count;
                    if stations[from].sides.len() == stations[to].sides.len() {
                        spots[to] = spots[from].clone();
                    } else {
                        let (spot, apart) =
                            stations[to].facing(&stations[from], &spots[from], tol)?;
                        spots[to] = spot;
                        parting.extend(apart);
                    }
                    if spots[to].at.v == 0.0 {
                        let corner = &mut known[to][spots[to].side];
                        if std::mem::replace(corner, true) {
                            return Err(crossed);
                        }
                    }
                    from = to;
                }
            }
            strings.push(Thread { spots, parting });
        }
    }
    let far = |s: &Thread, k: usize| (s.spots[k].side as f64) + s.spots[k].at.v;
    strings.sort_by(|a, b| far(a, 0).total_cmp(&far(b, 0)));
    let n = strings.len();
    let mut out = Vec::new();
    for (k, station) in stations.iter().enumerate() {
        let places: Vec<f64> = strings.iter().map(|s| far(s, k)).collect();
        if (0..n).filter(|i| places[(i + 1) % n] <= places[*i]).count() != 1 {
            return Err(crossed);
        }
        let part = |i: usize| {
            let (a, b) = (&strings[i].spots[k], &strings[(i + 1) % n].spots[k]);
            let side = &station.sides[a.side];
            let to = if b.at.v == 0.0 {
                Var::from(1.0)
            } else {
                b.at.clone()
            };
            if a.at.v == 0.0 && to.v == 1.0 {
                return side.clone();
            }
            side.part(&a.at, &to)
        };
        out.push((0..n).map(part).collect());
    }
    let parting = (strings.iter().enumerate())
        .flat_map(|(i, s)| s.parting.iter().map(move |k| (i, *k)))
        .collect();
    Ok((out, parting))
}

fn join(
    feature: &str,
    sections: &[(Frame, Vec<Side>)],
    closed: bool,
    smooth: bool,
) -> Result<Solid> {
    if sections.len() < if closed { 3 } else { 2 } {
        return Err(Error::InvalidInput("a loft needs more sections"));
    }
    let _fit = crate::fit::at_least(crate::fit::FINEST);
    let smooth = smooth && sections.len() > 2;
    let (sections, strands, turned, parting) = matched(sections, closed)?;
    let count = sections.len();
    let n = strands[0].len();
    let mut bounds = Bounds::empty();
    for p in strands.iter().flatten().flat_map(|s| &s.poles) {
        bounds.include(&value(p), 0.0);
    }
    let size = bounds.diagonal();
    let layers = if closed { count } else { count - 1 };

    let mut bands: Vec<Vec<Band>> = Vec::new();
    if smooth {
        let columns: Vec<Vec<Strand<3>>> = (0..n)
            .map(|i| shared(&strands.iter().map(|s| &s[i]).collect::<Vec<_>>()))
            .collect();
        // The pace is that of a few points around the sections, taken together.
        let marks: Vec<Vec<V3<Var>>> = strands
            .iter()
            .map(|s| {
                (s.iter())
                    .flat_map(|s| [0.0, 0.25, 0.5, 0.75].map(|t| s.at(t)))
                    .collect()
            })
            .collect();
        let gap = |l: usize| {
            let (a, b) = (&marks[l], &marks[(l + 1) % count]);
            let steps = a.iter().zip(b).map(|(p, q)| sub(q, p));
            let sum = steps.fold(Var::from(0.0), |s, d| s + dot(&d, &d));
            (sum * Var::from(1.0 / a.len() as f64)).sqrt()
        };
        let at = paced(&(0..layers).map(gap).collect::<Vec<_>>())?;
        for (i, column) in columns.iter().enumerate() {
            let points: Vec<_> = column.iter().map(|s| s.poles.clone()).collect();
            let made = weave(&points, &at, [End::Free, End::Free], closed);
            let band = |l: usize| Band {
                like: column[l].clone(),
                rows: made.strip(l),
                degree: 3,
                knots: vec![(at[l].v, 1), (at[l + 1].v, 1)],
            };
            let whole = || Band {
                like: column[0].clone(),
                rows: made.rows.clone(),
                degree: 3,
                knots: made.knots.clone(),
            };
            let parts = if closed {
                (0..layers).map(band).collect()
            } else {
                vec![whole()]
            };
            for (l, part) in parts.into_iter().enumerate() {
                if i == 0 {
                    bands.push(vec![]);
                }
                bands[l].push(part);
            }
        }
    } else {
        for l in 0..layers {
            let pair = |i: usize| {
                let mut both = shared(&[&strands[l][i], &strands[(l + 1) % count][i]]);
                let high = both.pop().unwrap().poles;
                let like = both.pop().unwrap();
                Band {
                    rows: vec![like.poles.clone(), high],
                    like,
                    degree: 1,
                    knots: vec![(0.0, 1), (1.0, 1)],
                }
            };
            bands.push((0..n).map(pair).collect());
        }
    }
    // Join the patches of all walls, side by side around and band by band along.
    let mut grid = Vec::new();
    for i in 0..n {
        // Bands need the same knots around for their patches to line up.
        let row = |b: &Band, poles: &Vec<V3<Var>>| Strand {
            poles: poles.clone(),
            ..b.like.clone()
        };
        let rows: Vec<Strand<3>> = (bands.iter().map(|b| &b[i]))
            .flat_map(|b| b.rows.iter().map(|r| row(b, r)))
            .collect();
        let mut rows = shared(&rows.iter().collect::<Vec<_>>()).into_iter();
        let mut side: Vec<Vec<_>> = Vec::new();
        for b in bands.iter().map(|b| &b[i]) {
            let rows: Vec<Strand<3>> = rows.by_ref().take(b.rows.len()).collect();
            let poles: Vec<_> = rows.iter().map(|r| r.poles.clone()).collect();
            let more = patches(&rows[0], &b.upright(), &poles);
            side.resize(more.len(), vec![]);
            side.iter_mut().zip(more).for_each(|(c, m)| c.extend(m));
        }
        grid.extend(side);
    }
    let mut tube = Tube::new(grid, closed);
    let tol = Tolerance::for_size(size);
    tube.check(tol.on)?;
    // The sections that show as edges.
    let levels: Vec<usize> = if bands.len() == layers {
        (0..count).collect()
    } else {
        vec![0, count - 1]
    };
    let layers = bands.len();

    let mut b = Builder {
        out: Solid {
            surfaces: vec![],
            vertices: vec![],
            edges: vec![],
            faces: vec![],
            bounds,
            kinks: vec![],
            history: None,
            fit: crate::fit::now(),
            near_misses: crate::fit::missed(),
        },
        feature: feature.into(),
        size,
    };
    let section = |l: usize| -> Surface<Var> {
        let s = &sections[levels[l]];
        // The first end faces back, the last one forward.
        let way = if l == 0 && !closed { -1.0 } else { 1.0 };
        plane(
            s.frame.origin.clone(),
            s.frame.x.clone(),
            scale(&s.normal(), &way.into()),
        )
    };
    if !closed {
        b.surface("start", section(0));
        b.surface("end", section(levels.len() - 1));
    }
    let walls = b.out.surfaces.len();
    for (l, band) in bands.iter().enumerate() {
        for (i, w) in band.iter().enumerate() {
            // Names follow the corners as they were given.
            let given = if turned { (2 * n - 2 - i) % n } else { i };
            let role = if layers == 1 {
                format!("side{given}")
            } else {
                format!("layer{l}-side{given}")
            };
            let made = wall(&w.like, w.rows.clone(), w.degree, &w.knots, size)?;
            let mut around = Bounds::empty();
            (w.rows.iter().flatten()).for_each(|p| around.include(&value(p), 0.0));
            b.out.bounds = b.out.bounds.union(&around);
            b.surface(&role, made);
        }
    }
    // A loop without corners has no vertices either.
    if n > 1 {
        for s in levels.iter().flat_map(|l| &strands[*l]) {
            b.out.vertices.push(Vertex {
                p: value(&s.poles[0]),
                on: vec![],
            });
        }
    }
    let corner = |l: usize, i: usize| (l % levels.len()) * n + i % n;
    // Edges along the sections come first, then those between them.
    for l in 0..levels.len() {
        let above = (closed || l < layers).then_some(walls + l * n);
        let below = match l {
            0 => closed.then_some(walls + (layers - 1) * n),
            _ => Some(walls + (l - 1) * n),
        };
        let mut plane = None;
        for i in 0..n {
            let end = if l == 0 { 0 } else { 1 };
            let between = [above.map_or(end, |w| w + i), below.map_or(end, |w| w + i)];
            let ends = (n > 1).then(|| [corner(l, i), corner(l, i + 1)]);
            b.edge(between, ends, &strands[levels[l]][i], |b| {
                Ok(*plane.get_or_insert_with(|| b.surface(&format!("section{l}"), section(l))))
            })?;
        }
    }
    let uprights = b.out.edges.len();
    for l in 0..layers {
        for i in (0..n).filter(|_| n > 1) {
            let (before, after) = (walls + l * n + (i + n - 1) % n, walls + l * n + i);
            let band = &bands[l][i];
            let path = band.upright();
            b.edge(
                [after, before],
                Some([corner(l, i), corner(l + 1, i)]),
                &path,
                |b| {
                    let across = if path.degree == 1 {
                        let d = direction(&sub(&path.poles[1], &path.poles[0]))?;
                        let side = unit(&band.like.sample(0.0).1).map(Var::from);
                        let z = sub(&side, &scale(&d, &dot(&side, &d)));
                        plane(path.poles[0].clone(), d, direction(&z)?)
                    } else {
                        // Stand it on the wall.
                        let wide = 0.02 * size;
                        let grid =
                            Grid::between([3, 1], [&path.knots, &[(0.0, 1), (1.0, 1)]], [false; 2]);
                        let shape = &b.out.surfaces[after].shape;
                        let out = grid.nodes(0).into_iter().map(|t| {
                            let normal = shape.project(&path.sample(t).0).normal;
                            normal.map(|x| Var::from(wide * x))
                        });
                        let out: Vec<V3<Var>> = out.collect();
                        let shifted = |way: f64| Strand {
                            poles: (path.poles.iter().zip(&out))
                                .map(|(p, n)| add(p, &scale(n, &way.into())))
                                .collect(),
                            ..path.clone()
                        };
                        ruled(&shifted(-1.0), &shifted(1.0))
                    };
                    Ok(b.surface(&format!("layer{l}-corner{i}"), across))
                },
            )?;
        }
    }
    let go = |edge: usize, forward: bool| Coedge { edge, forward };
    let mut out = b.out;
    for v in &mut out.vertices {
        // Walls can be tangent there. Three surfaces that are not come first.
        let normal = |s: &usize| out.surfaces[*s].shape.project(&v.p).normal;
        let normals: Vec<P> = v.on.iter().map(normal).collect();
        let first = steadiest(&normals).ok_or(Error::Touching {
            what: "surfaces do not fix a vertex",
            at: v.p,
        })?;
        for (to, from) in first.into_iter().enumerate() {
            v.on.swap(to, from);
        }
    }
    if !closed {
        let last = (levels.len() - 1) * n;
        let ends = [
            (0..n).rev().map(|i| go(i, false)).collect::<Vec<_>>(),
            (0..n).map(|i| go(last + i, true)).collect(),
        ];
        for (s, ring) in ends.into_iter().enumerate() {
            let loops = vec![ring];
            let bounds = out.edge_bounds(&loops);
            out.faces.push(face(s, loops, bounds));
        }
    }
    for (l, band) in bands.iter().enumerate() {
        for (i, w) in band.iter().enumerate() {
            let up = |i: usize| uprights + l * n + i % n;
            let (low, high) = (go(corner(l, i), true), go(corner(l + 1, i), false));
            let loops = if n > 1 {
                vec![vec![low, go(up(i + 1), true), high, go(up(i), false)]]
            } else {
                vec![vec![low], vec![high]]
            };
            let mut bounds = out.edge_bounds(&loops);
            if w.like.degree > 1 || w.degree > 1 {
                // A ruled wall between lines lies between its corners.
                let rows = w.rows.iter().flatten();
                rows.for_each(|p| bounds.include(&value(p), 0.0));
            }
            out.faces.push(face(walls + l * n + i, loops, bounds));
        }
    }
    for (i, parameter) in parting {
        let sides = [(i + n - 1) % n, i].map(|i| out.surfaces[walls + i].name.clone());
        out.kinks.push(Kink {
            parameter,
            volume: false,
            between: sides,
        });
    }
    out.check()?;
    for lid in (0..2).filter(|_| !closed) {
        let s = &out.surfaces[lid].shape;
        let on = |p: &P| Ok(out.place_on_face(lid, p, tol)? != Place::Outside);
        tube.check_end(lid == 1, (s.origin, s.z), tol.on, &on)?;
    }
    Ok(out)
}

impl Solid {
    /// Check that no edge runs into a face it does not border.
    pub(crate) fn check_apart(&self) -> Result<()> {
        let size = self.bounds.diagonal();
        let tol = Tolerance::for_size(size);
        let alone = |e: &Edge| -> Result<()> {
            let (curve, a, b) = self.bound(e);
            let path = Bound::new(&curve, a, b);
            for (i, f) in self.faces.iter().enumerate() {
                if e.between.contains(&f.surface) || e.on.contains(&f.surface) {
                    continue;
                }
                let s = &self.surfaces[f.surface].shape;
                for hit in crossings(&path, e.range, s, &f.bounds, size)? {
                    // An edge may end at a corner of the face, and may leave
                    // it there so flatly that the crossing is found late.
                    let mut shared = false;
                    for (k, v) in e.ends.into_iter().flatten().enumerate() {
                        let uses =
                            |c: &Coedge| self.edges[c.edge].ends.is_some_and(|w| w.contains(&v));
                        if shared || !f.loops.iter().flatten().any(uses) {
                            continue;
                        }
                        let end = [e.range.0, e.range.1][k];
                        let near = dist(&self.vertices[v].p, &hit.at.p) < 1e-5 * size;
                        let mut flat = true;
                        for part in [0.25, 0.5, 0.75, 1.0] {
                            let p = self.sample(e, end + part * (hit.t - end))?.p;
                            flat &= s.project(&p).distance.abs() <= tol.clear;
                        }
                        shared = near || flat;
                    }
                    for v in e.ends.into_iter().flatten() {
                        shared = shared
                            || (dist(&self.vertices[v].p, &hit.at.p) < tol.on
                                && self.stays_beside(v, s, tol)?);
                    }
                    if !shared && self.place_on_face(i, &hit.at.p, tol)? != Place::Outside {
                        return Err(Error::InvalidInput("the walls of a solid cross"));
                    }
                }
            }
            Ok(())
        };
        spread::each(&self.edges, alone).into_iter().collect()
    }

    /// Whether all the edges at a vertex on `s` leave it to the same side, so that the
    /// corner only touches `s`.
    fn stays_beside(&self, vertex: usize, s: &Surface<f64>, tol: Tolerance) -> Result<bool> {
        let (mut above, mut below) = (false, false);
        for e in &self.edges {
            for (k, v) in e.ends.into_iter().flatten().enumerate() {
                if v != vertex {
                    continue;
                }
                let (start, end) = ([e.range.0, e.range.1][k], [e.range.1, e.range.0][k]);
                let mut side = 0.0;
                for part in [0.02, 0.1, 0.3, 0.6] {
                    let p = self.sample(e, start + part * (end - start))?.p;
                    side = s.project(&p).distance;
                    if side.abs() > tol.clear {
                        break;
                    }
                }
                if side.abs() <= tol.clear {
                    return Ok(false);
                }
                above |= side > 0.0;
                below |= side < 0.0;
            }
        }
        Ok(above != below)
    }
}
