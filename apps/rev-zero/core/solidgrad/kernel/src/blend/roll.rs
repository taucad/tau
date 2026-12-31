//! Fillets whose ball leaves the walls it starts on.
//!
//! A ball that rolls along an edge can come to the end of a wall. It then goes on
//! over the next one, if the two join smoothly, or turns around the edge at the end
//! of the wall, if that points at the ball. Each stretch with the same two supports
//! is one blend. What lies between the walls and the blend of a stretch is a solid of
//! its own, a cell, and the part is cut by the cells or united with them.
//!
//! Where three such edges meet, their balls end in one that rests on all three walls.
//! What lies between that ball and the corner is a cell as well. Where two of them meet
//! and the third edge stays sharp and bends the other way, their blends meet halfway.

use super::*;
use crate::boolean::boolean_knowing;
use std::cell::OnceCell;

/// What a ball rests on, on one side of the edge it rolls along.
#[derive(Clone, Debug, PartialEq)]
struct Rest {
    /// Faces from the edge outwards.
    faces: Vec<usize>,
    /// The edges between them. One more than that means that the ball turns around
    /// the last.
    over: Vec<usize>,
}

impl Rest {
    fn edge(&self) -> Option<usize> {
        let turns = self.over.len() == self.faces.len();
        self.over.last().copied().filter(|_| turns)
    }
    fn face(&self) -> usize {
        self.faces[self.faces.len() - 1]
    }
}

/// Where a stretch ends.
#[derive(Clone)]
enum Stop {
    /// At a plane across the path, where the next stretch starts.
    Cut(Box<Surface<Var>>),
    /// On a wall of the solid that faces the blend.
    Wall(usize),
    /// At a plane across a corner, where the blend of the other edge there starts.
    Mitre(Box<Surface<Var>>),
    /// Beyond the solid.
    Beyond,
}

/// The part of a blend on which the ball keeps its supports.
struct Stretch<'a> {
    rail: std::rc::Rc<Rail<'a>>,
    edge: usize,
    rests: [Rest; 2],
    span: [f64; 2],
    stops: [Stop; 2],
    /// Whether the ball rests beyond an end of its walls somewhere, where the solid ends.
    off: bool,
}

/// A line along a cell where two of its sides meet.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Rib {
    Contact(usize),
    Edge(usize),
}

struct Roller<'a> {
    solid: &'a Solid,
    /// Copies of the solid with the tubes that some stretch needs.
    tables: &'a [OnceCell<Solid>],
    shape: &'a Shape,
    radius: &'a Var,
    edges: &'a [usize],
    convex: f64,
}

/// Where a ball rests on the three walls at a corner whose edges are all blended.
#[derive(Clone)]
struct Corner {
    vertex: usize,
    /// Each edge with the faces beside it.
    edges: [(usize, [usize; 2]); 3],
    faces: [usize; 3],
    ball: V3<Var>,
}

/// Whether a number is zero and stays so.
fn stays_zero(x: &Var) -> bool {
    x.v.abs() < 1e-9 && x.d.iter().all(|d| d.abs() < 1e-9)
}

const NOT_YET: &str = "a blend runs past its walls in a way that is not supported yet";

impl<'a> Roller<'a> {
    fn lost<T>(&self, at: P) -> Result<T> {
        refuse(NOT_YET, at)
    }

    /// Outward normal of a face beside a point.
    fn normal(&self, face: usize, p: &P) -> P {
        self.solid.outward(&self.solid.faces[face], p)
    }

    /// The other face at an edge.
    fn across(&self, edge: usize, face: usize) -> Option<usize> {
        let has = |f: &Face| f.loops.iter().flatten().any(|c| c.edge == edge);
        (0..self.solid.faces.len()).find(|i| *i != face && has(&self.solid.faces[*i]))
    }

    /// The direction in a face away from one of its edges.
    fn inwards(&self, face: usize, edge: usize, at: &Sample) -> P {
        let walks = |c: &&Coedge| c.edge == edge;
        let found = self.solid.faces[face].loops.iter().flatten().find(walks);
        let way = if found.is_some_and(|c| c.forward) {
            1.0
        } else {
            -1.0
        };
        scale(&cross(&self.normal(face, &at.p), &at.tangent), &way)
    }

    /// The point of an edge beside another point, and how far along the edge it is.
    fn beside(&self, edge: usize, p: &P) -> Result<Option<(f64, Sample)>> {
        let e = &self.solid.edges[edge];
        let far = 4.0 * self.radius.v;
        let Some((t, _)) = self.solid.nearest_on(e, p, far)? else {
            return Ok(None);
        };
        Ok(Some((t, self.solid.sample(e, t)?)))
    }

    /// The locus of centres of balls that touch an edge, as a surface with derivatives.
    fn tube(&self, edge: usize) -> Result<Surface<Var>> {
        let solid = self.solid;
        let e = &solid.edges[edge];
        let mid = solid.sample(e, 0.5 * (e.range.0 + e.range.1))?;
        let count = solid.parameters().max(self.shape.parameters());
        let walls = e.on.map(|s| &solid.surfaces[s].source);
        let normals = |p: &V3<Var>| e.on.map(|s| solid.normal_var(s, p, count));
        // The point of the edge in a plane that stays.
        let still = |x: &Sample| -> Result<V3<Var>> {
            let feet = e.on.map(|s| solid.normal_rate_in(s, &x.p, count));
            let rates = (0..count).map(|k| {
                let rows = [feet[0].0, feet[1].0, x.tangent];
                let rhs = [feet[0].1[k], feet[1].1[k], 0.0];
                solve3(&rows, rhs).ok_or(Error::Tangent { at: x.p })
            });
            Ok(with_rates(&x.p, &rates.collect::<Result<Vec<_>>>()?))
        };
        let along_line = |way: &V3<Var>| {
            walls.iter().all(|s| match s.kind {
                Kind::Plane => true,
                Kind::Cylinder => super::still(&cross(&s.z, way), 1.0),
                _ => false,
            })
        };
        let p = still(&mid)?;
        let [a, b] = normals(&p);
        let way = direction(&cross(&a, &b))?;
        if along_line(&way) {
            return Ok(framed(Kind::Cylinder, p, a, way, self.radius.clone()));
        }
        // A circle around the axis of both walls.
        let axis = turning_axis(walls, solid.bounds.diagonal());
        let Some([origin, x, z]) = axis else {
            return self.lost(mid.p);
        };
        let w = sub(&p, &origin);
        let height = dot(&w, &z);
        let out = sub(&w, &scale(&z, &height));
        let far = dot(&out, &out).sqrt();
        if far.v < 1.05 * self.radius.v {
            return self.lost(mid.p);
        }
        Ok(Surface {
            b: self.radius.clone(),
            ..framed(Kind::Torus, add(&origin, &scale(&z, &height)), x, z, far)
        })
    }

    /// The path of a ball on other supports than before. It passes near `seed`.
    fn rail(&self, edge: usize, rests: &[Rest; 2], seed: &P, way: &P) -> Result<Rail<'a>> {
        let mut table = None;
        let mut walls = [0; 2];
        let mut sense = [0.0; 2];
        for i in 0..2 {
            match rests[i].edge() {
                None => {
                    let f = &self.solid.faces[rests[i].face()];
                    (walls[i], sense[i]) = (f.surface, f.sense);
                }
                Some(e) => {
                    let table = table.get_or_insert_with(|| self.solid.clone());
                    table.surfaces.push(record("", "tube", self.tube(e)?));
                    (walls[i], sense[i]) = (table.surfaces.len() - 1, -self.convex);
                }
            }
        }
        let solid: &'a Solid = match table {
            None => self.solid,
            Some(t) => {
                let free = self.tables.iter().find(|c| c.get().is_none());
                let Some(free) = free else {
                    return self.lost(*seed);
                };
                free.get_or_init(|| t)
            }
        };
        let tube = [0, 1].map(|i| rests[i].edge().is_some());
        let r = self.radius.v;
        let centres = |i: usize| {
            let s = &solid.surfaces[walls[i]].shape;
            match tube[i] {
                true => Ok(s.clone()),
                false => s.offset(&(-sense[i] * self.convex * r)),
            }
        };
        let on = [centres(0)?, centres(1)?];
        let what = "the blend is too large for its edge";
        let lost = || Error::Touching { what, at: *seed };
        let centre = settle(&on[0], &on[1], *seed, seed, way).ok_or_else(lost)?;
        let own = solid.edge_bounds(&[vec![Coedge {
            edge,
            forward: true,
        }]]);
        let path = rolling_path(on, centre, way, own, r, false, &[])?.ok_or_else(lost)?;
        let mut core = (0.0, path.length());
        if let Some(v) = solid.edges[edge].ends {
            let from = path.nearest(&centre)?;
            let beside = |v: usize| path.beside(from, &solid.vertices[v].p, 0.125 * r);
            let (p, q) = (beside(v[0])?, beside(v[1])?);
            core = (p.min(q), p.max(q));
        }
        Ok(Rail {
            solid,
            edge,
            walls,
            sense,
            tube,
            convex: self.convex,
            shape: self.shape,
            growth: None,
            pins: [None; 2],
            parted: vec![],
            path,
            core,
            closed: false,
            count: solid.parameters().max(self.shape.parameters()),
        })
    }

    /// Whether the ball at a length still touches a support where that is.
    fn holds(&self, rail: &Rail, rest: &Rest, side: usize, s: f64) -> Result<bool> {
        let p = rail.contact(side, s)?;
        let Some(edge) = rest.edge() else {
            return self.solid.is_within(&self.solid.faces[rest.face()], &p);
        };
        let e = &self.solid.edges[edge];
        let near = 1e-7 * self.solid.bounds.diagonal();
        if self.solid.nearest_on(e, &p, near)?.is_none() {
            return Ok(false);
        }
        Ok(self.leans(rail, rest, side, s)?.iter().all(|x| *x <= 0.0))
    }

    /// How far a ball on an edge leans over the faces there: the nearer one first.
    /// It touches a face when that gets to zero.
    fn leans(&self, rail: &Rail, rest: &Rest, side: usize, s: f64) -> Result<[f64; 2]> {
        let edge = rest.edge().unwrap();
        let p = rail.contact(side, s)?;
        let e = &self.solid.edges[edge];
        let size = self.solid.bounds.diagonal();
        let Some((t, _)) = self.solid.nearest_on(e, &p, 1e-6 * size)? else {
            return self.lost(p);
        };
        let at = self.solid.sample(e, t)?;
        let to = unit(&sub(&rail.path.at(s)?.p, &at.p));
        let next = self.across(edge, rest.face());
        let next = next.ok_or(Error::Inconsistent("an edge has one face"))?;
        Ok([rest.face(), next].map(|f| dot(&to, &self.inwards(f, edge, &at))))
    }

    /// The first place from `s` on where the ball leaves a support before the end for
    /// that side, and the side.
    fn leaves(
        &self,
        rail: &Rail,
        rests: &[Rest; 2],
        s: f64,
        ends: [f64; 2],
        way: f64,
    ) -> Result<Option<(usize, f64)>> {
        // Both ends lie on edges, where a point can count as outside.
        let r = self.radius.v;
        let edge = |end: f64| way * 1e-6 * r.min((end - s).abs());
        let start = s + ends
            .map(edge)
            .into_iter()
            .fold(0.0, |a: f64, b| match way > 0.0 {
                true => a.max(b),
                false => a.min(b),
            });
        let ends = ends.map(|e| e - edge(e));
        let end = if (ends[1] - ends[0]) * way > 0.0 {
            ends[1]
        } else {
            ends[0]
        };
        if (end - start) * way <= 0.0 {
            return Ok(None);
        }
        let steps = ((end - start).abs() / (0.125 * r)).ceil().clamp(8.0, 400.0);
        let at = |k: f64| start + (end - start) * k / steps;
        let fine = |s: f64| -> Result<Option<usize>> {
            for i in 0..2 {
                if (ends[i] - s) * way >= 0.0 && !self.holds(rail, &rests[i], i, s)? {
                    return Ok(Some(i));
                }
            }
            Ok(None)
        };
        if fine(start)?.is_some() {
            return self.lost(rail.path.at(start)?.p);
        }
        // Each side is looked at up to its own end.
        let mut stops: Vec<f64> = (1..=steps as usize).map(|k| at(k as f64)).collect();
        stops.extend(ends.into_iter().filter(|e| (e - start) * way > 0.0));
        stops.sort_by(|a, b| (a * way).total_cmp(&(b * way)));
        let mut last = start;
        for s in stops {
            let Some(mut side) = fine(s)? else {
                last = s;
                continue;
            };
            let (mut a, mut b) = (last, s);
            for _ in 0..50 {
                let m = 0.5 * (a + b);
                match fine(m)? {
                    Some(i) => (b, side) = (m, i),
                    None => a = m,
                }
            }
            return Ok(Some((side, 0.5 * (a + b))));
        }
        Ok(None)
    }

    /// The faces at a vertex that an edge does not run beside.
    fn faces_at(&self, edge: usize, v: usize) -> Vec<usize> {
        let solid = self.solid;
        let meets = |c: &Coedge| solid.edges[c.edge].ends.is_some_and(|w| w.contains(&v));
        let all = |f: &usize| solid.faces[*f].loops.iter().flatten();
        let here = |f: &usize| all(f).any(meets) && !all(f).any(|c| c.edge == edge);
        (0..solid.faces.len()).filter(here).collect()
    }

    /// How far each contact goes towards a vertex at the end of the edge: up to the face
    /// there.
    fn limits(&self, rail: &Rail, v: usize, end: f64, way: f64) -> Result<[f64; 2]> {
        let mut out = [end; 2];
        if let Some(across) = self.mitre(rail.edge, v)? {
            for side in [0, 1] {
                if let Some(s) = rail.meets(side, end, &across.value(), |_| Ok(true))? {
                    out[side] = s;
                }
            }
        } else if let [f] = self.faces_at(rail.edge, v)[..] {
            if self.goes_on(rail, v, f, way)? {
                return Ok(out);
            }
            let wall = &self.solid.surfaces[self.solid.faces[f].surface].shape;
            for side in [0, 1] {
                if let Some(s) = rail.meets(side, end, wall, |_| Ok(true))? {
                    out[side] = s;
                }
            }
        }
        Ok(out)
    }

    /// Whether a blend goes on past the end of its edge, along a face that is almost
    /// straight ahead there and comes back to the blend further on.
    fn goes_on(&self, rail: &Rail, v: usize, face: usize, way: f64) -> Result<bool> {
        let corner = self.solid.vertices[v].p;
        let beside = if way > 0.0 { rail.core.1 } else { rail.core.0 };
        let ahead = scale(&rail.path.at(beside)?.tangent, &way);
        let lean = self.convex * dot(&self.normal(face, &corner), &ahead);
        if !(-SHALLOW.sin()..1e-3).contains(&lean) {
            return Ok(false);
        }
        let wall = &self.solid.surfaces[self.solid.faces[face].surface].shape;
        let clear = 1e-6 * self.solid.bounds.diagonal();
        for side in [0, 1] {
            let on = |p: &P| Ok(dot(&sub(p, &corner), &ahead) > clear);
            if rail.meets(side, beside, wall, on)?.is_some() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The supports after a ball has left one. `None` where it cannot go on.
    fn next_rest(&self, rail: &Rail, rest: &Rest, side: usize, s: f64) -> Result<Option<Rest>> {
        let mut next = rest.clone();
        if let Some(edge) = rest.edge() {
            let e = &self.solid.edges[edge];
            let p = rail.contact(side, s)?;
            let near = 1e-7 * self.solid.bounds.diagonal();
            if self.solid.nearest_on(e, &p, near)?.is_none() {
                return Ok(None);
            }
            let [back, on] = self.leans(rail, rest, side, s)?;
            if back > on {
                next.over.pop();
            } else {
                let face = self.across(edge, rest.face());
                next.faces.push(face.unwrap());
            }
            return Ok(Some(next));
        }
        let face = rest.face();
        let p = rail.contact(side, s)?;
        let Some(edge) = self.edge_at(face, &p)? else {
            return Ok(None);
        };
        self.over(rest, edge, &p, false)
    }

    /// The edge of a face at a point.
    fn edge_at(&self, face: usize, p: &P) -> Result<Option<usize>> {
        let near = 1e-6 * self.solid.bounds.diagonal();
        let mut best: Option<(f64, usize)> = None;
        for c in self.solid.faces[face].loops.iter().flatten() {
            let found = self.solid.nearest_on(&self.solid.edges[c.edge], p, near)?;
            if let Some((_, d)) = found {
                if best.is_none_or(|b| d < b.0) {
                    best = Some((d, c.edge));
                }
            }
        }
        Ok(best.map(|b| b.1))
    }

    /// The support beyond an edge at the end of a face. With `sharp`, the ball may also
    /// go to a face that turns away from it at an angle.
    fn over(&self, rest: &Rest, edge: usize, p: &P, sharp: bool) -> Result<Option<Rest>> {
        let mut next = rest.clone();
        if rest.over.last() == Some(&edge) && rest.faces.len() > 1 {
            // Back over the edge that it came from.
            let came = next.faces.pop().unwrap();
            if self.smooth(came, next.face(), p) {
                next.over.pop();
                return Ok(Some(next));
            }
            let turns = self.solid.sticks_out(edge)? != (self.convex > 0.0);
            return Ok(turns.then_some(next));
        }
        let Some(face) = self.across(edge, rest.face()) else {
            return Ok(None);
        };
        next.over.push(edge);
        if self.smooth(rest.face(), face, p) {
            next.faces.push(face);
            return Ok(Some(next));
        }
        if self.solid.sticks_out(edge)? != (self.convex > 0.0) {
            return Ok(Some(next));
        }
        if sharp {
            next.faces.push(face);
            return Ok(Some(next));
        }
        Ok(None)
    }

    fn smooth(&self, a: usize, b: usize, p: &P) -> bool {
        let [a, b] = [a, b].map(|f| self.normal(f, p));
        norm(&cross(&a, &b)) < SMOOTH && dot(&a, &b) > 0.0
    }

    /// The rail and its supports at one place along an edge, where the walls beside the edge
    /// may be too narrow for the ball.
    fn start(&self, edge: usize, part: f64) -> Result<(Rail<'a>, [Rest; 2], f64)> {
        let solid = self.solid;
        let mut rail = Rail::new(solid, edge, self.shape)?;
        rail.closed = false;
        let faces = self.beside_edge(edge);
        if faces[0] == faces[1] {
            return self.lost(rail.path.at(rail.core.0)?.p);
        }
        let mut rests = faces.map(|f| Rest {
            faces: vec![f],
            over: vec![],
        });
        let e = &solid.edges[edge];
        let foot = solid.sample(e, e.range.0 + part * (e.range.1 - e.range.0))?;
        let mut s = rail.nearest_to_core(&foot.p)?;
        for _ in 0..6 {
            let mut bad = None;
            for side in [0, 1] {
                if !self.holds(&rail, &rests[side], side, s)? {
                    bad = Some(side);
                    break;
                }
            }
            let Some(side) = bad else {
                return Ok((rail, rests, s));
            };
            let p = rail.contact(side, s)?;
            let next = match rests[side].edge() {
                Some(_) => self.next_rest(&rail, &rests[side], side, s)?,
                None => {
                    // The first edge on the way from the edge to the contact.
                    let last = rests[side].over.last();
                    let from = match last {
                        None => foot.p,
                        Some(&g) => match self.beside(g, &p)? {
                            Some((_, x)) => x.p,
                            None => return self.lost(p),
                        },
                    };
                    let face = rests[side].face();
                    let shape = &solid.surfaces[solid.faces[face].surface].shape;
                    let at = |t: f64| {
                        let q = along(&from, t, &sub(&p, &from));
                        let foot = shape.project(&q);
                        along(&q, -foot.distance, &foot.normal)
                    };
                    let inside = |t: f64| solid.is_within(&solid.faces[face], &at(t));
                    let steps = 64;
                    let (mut a, mut b) = (1e-6, 1.0);
                    if !inside(a)? {
                        return self.lost(p);
                    }
                    for k in 1..=steps {
                        let t = k as f64 / steps as f64;
                        if inside(t)? {
                            a = t;
                        } else {
                            b = t;
                            break;
                        }
                    }
                    for _ in 0..50 {
                        let m = 0.5 * (a + b);
                        if inside(m)? {
                            a = m;
                        } else {
                            b = m;
                        }
                    }
                    let q = at(0.5 * (a + b));
                    match self.edge_at(face, &q)? {
                        Some(g) if g != edge => self.over(&rests[side], g, &q, true)?,
                        _ => None,
                    }
                }
            };
            let c = rail.path.at(s)?;
            let Some(next) = next else {
                return self.lost(p);
            };
            rests[side] = next;
            rail = self.rail(edge, &rests, &c.p, &foot.tangent)?;
            s = rail.nearest_to_core(&c.p)?;
        }
        self.lost(foot.p)
    }

    /// Follow the ball from the middle of an edge, one way.
    fn follow(
        &self,
        first: &std::rc::Rc<Rail<'a>>,
        rests: &[Rest; 2],
        start: f64,
        way: f64,
    ) -> Result<(Vec<Stretch<'a>>, bool)> {
        let solid = self.solid;
        let edge = first.edge;
        let closed = solid.edges[edge].ends.is_none();
        let mut out: Vec<Stretch> = Vec::new();
        let (mut rail, mut rests, mut s) = (first.clone(), rests.clone(), start);
        let home = rests.clone();
        let mut stop: Option<Stop> = None;
        let hi = (way > 0.0) as usize;
        for _ in 0..64 {
            let last = solid.edges[edge].ends.map(|v| v[(way > 0.0) as usize]);
            let end = match (closed, way > 0.0) {
                (true, _) => {
                    if std::rc::Rc::ptr_eq(&rail, first) && !out.is_empty() {
                        start + way * rail.path.length()
                    } else {
                        s + way * rail.path.length()
                    }
                }
                (false, true) => rail.core.1,
                (false, false) => rail.core.0,
            };
            // In a corner of three blends the ball ends on all three walls.
            let corner = last.map(|v| self.corner(v)).transpose()?.flatten();
            let ball = match &corner {
                Some(c) => self.ends_in(c, &rail, &rests, (s, way))?,
                None => None,
            };
            let end = ball.unwrap_or(end);
            let limits = match last {
                Some(v) if ball.is_none() => self.limits(&rail, v, end, way)?,
                _ => [end; 2],
            };
            let event = self.leaves(&rail, &rests, s, limits, way)?;
            let mut stretch = Stretch {
                rail: rail.clone(),
                edge,
                rests: rests.clone(),
                span: [s; 2],
                stops: [Stop::Beyond, Stop::Beyond],
                off: event.is_some(),
            };
            if let Some(stop) = stop.take() {
                stretch.stops[1 - hi] = stop;
            }
            stretch.span[hi] = end;
            let next = match event {
                None => None,
                Some((side, at)) => self
                    .next_rest(&rail, &rests[side], side, at)?
                    .map(|n| (side, at, n)),
            };
            let Some((side, at, next)) = next else {
                if closed
                    && !(out.is_empty() || event.is_none() && std::rc::Rc::ptr_eq(&rail, first))
                {
                    return self.lost(rail.path.at(s)?.p);
                }
                if let Some(c) = &corner {
                    if ball.is_none() {
                        return self.lost(solid.vertices[c.vertex].p);
                    }
                    stretch.stops[hi] = Stop::Cut(self.level(&rail, end, &c.ball)?.into());
                } else if let Some(v) = last {
                    stretch.stops[hi] = self.end(edge, v, &rail, way)?;
                }
                out.push(stretch);
                return Ok((out, closed));
            };
            let mut later = rests.clone();
            later[side] = next;
            let x = rail.path.at(at)?;
            let other = if later == home && closed {
                first.clone()
            } else {
                std::rc::Rc::new(self.rail(edge, &later, &x.p, &x.tangent)?)
            };
            // The rail whose ball leaves a face there tells the place exactly.
            let (known, near) = match rests[side].edge() {
                None => (&rail, at),
                Some(_) => (&other, other.path.nearest(&x.p)?),
            };
            let over = [&rests[side], &later[side]]
                .into_iter()
                .flat_map(|r| r.over.last())
                .copied()
                .find(|g| {
                    let faces = &solid.faces[if rests[side].edge().is_none() {
                        rests[side].face()
                    } else {
                        later[side].face()
                    }];
                    let mut walks = faces.loops.iter().flatten();
                    walks.any(|c| c.edge == *g)
                        && solid
                            .nearest_on(
                                &solid.edges[*g],
                                &known.contact(side, near).unwrap_or(x.p),
                                1e-5 * solid.bounds.diagonal(),
                            )
                            .is_ok_and(|f| f.is_some())
                });
            let Some(over) = over else {
                return self.lost(x.p);
            };
            let exact = known.reach(side, near, over)?;
            let plane = known.cut_at(exact, side, over)?;
            let centre = known.path.at(exact)?.p;
            let place = |r: &std::rc::Rc<Rail>, near: f64| -> Result<f64> {
                let mut t = r.path.nearest(&centre)?;
                if r.path.curve.closed {
                    t += r.path.length() * ((near - t) / r.path.length()).round();
                }
                Ok(t)
            };
            stretch.span[hi] = place(&rail, at)?;
            stretch.stops[hi] = Stop::Cut(plane.clone().into());
            stretch.off = false;
            out.push(stretch);
            stop = Some(Stop::Cut(plane.into()));
            let near = if !closed {
                0.5 * (other.core.0 + other.core.1)
            } else if std::rc::Rc::ptr_eq(&other, first) {
                start + 0.5 * way * other.path.length()
            } else {
                0.5 * other.path.length()
            };
            s = place(&other, near)?;
            (rail, rests) = (other, later);
        }
        self.lost(first.path.at(start)?.p)
    }

    /// The plane across the path that keeps going through a point.
    fn level(&self, rail: &Rail, s: f64, by: &V3<Var>) -> Result<Surface<Var>> {
        let (_, mut z) = rail.section_through(s, by)?;
        if dot(&plain(&z), &rail.path.at(s)?.tangent) < 0.0 {
            z = z.map(|v| -v);
        }
        plane(by.clone(), z)
    }

    /// The edges that end at a vertex.
    fn at_vertex(&self, v: usize) -> Vec<usize> {
        let edges = self.solid.edges.iter().enumerate();
        let here = edges.filter(|(_, e)| e.ends.is_some_and(|w| w.contains(&v)));
        here.map(|(i, _)| i).collect()
    }

    /// The direction of an edge away from a vertex at its end.
    fn leaving(&self, edge: usize, v: usize) -> Result<P> {
        let e = &self.solid.edges[edge];
        let last = e.ends.unwrap()[1] == v;
        let at = [e.range.0, e.range.1][last as usize];
        let way = [1.0, -1.0][last as usize];
        Ok(scale(&self.solid.sample(e, at)?.tangent, &way))
    }

    /// The ball at a vertex where three rounded edges meet.
    fn corner(&self, v: usize) -> Result<Option<Corner>> {
        let solid = self.solid;
        let here = self.at_vertex(v);
        if !matches!(self.shape, Shape::Round(_)) {
            return Ok(None);
        }
        let [a, b, c] = here[..] else {
            return Ok(None);
        };
        if !here.iter().all(|e| self.edges.contains(e)) {
            return Ok(None);
        }
        let edges = [a, b, c].map(|e| (e, self.beside_edge(e)));
        let mut faces: Vec<usize> = edges.iter().flat_map(|e| e.1).collect();
        faces.sort_unstable();
        faces.dedup();
        let p = solid.vertices[v].p;
        let Ok(faces) = <[usize; 3]>::try_from(faces) else {
            return self.lost(p);
        };
        let by = faces.map(|f| -solid.faces[f].sense * self.convex);
        let on = |i: usize| solid.faces[faces[i]].surface;
        let moved = |i: usize| {
            let shape = &solid.surfaces[on(i)].shape;
            shape.offset(&(by[i] * self.radius.v))
        };
        let centre = meet([&moved(0)?, &moved(1)?, &moved(2)?], p)?;
        let with = [0, 1, 2].map(|i| (on(i), self.radius.clone() * Var::from(by[i])));
        let count = solid.parameters().max(self.shape.parameters());
        Ok(Some(Corner {
            vertex: v,
            edges,
            faces,
            ball: solid.common_var(with, &centre, count)?,
        }))
    }

    fn corner_name(&self, corner: &Corner) -> String {
        let names = corner.edges.iter().map(|e| self.solid.edge_name(e.0));
        let mut names: Vec<String> = names.collect();
        names.sort();
        names.join("+")
    }

    /// Where along its path the ball gets to that of a corner, if it rests on the walls
    /// there.
    fn ends_in(
        &self,
        corner: &Corner,
        rail: &Rail,
        rests: &[Rest; 2],
        (from, way): (f64, f64),
    ) -> Result<Option<f64>> {
        let plain_wall = |r: &Rest| r.over.is_empty() && r.faces.len() == 1;
        if !rests.iter().all(plain_wall) {
            return Ok(None);
        }
        let centre = plain(&corner.ball);
        let s = rail.nearest_to_core(&centre)?;
        let near = 1e-7 * self.solid.bounds.diagonal();
        let there = dist(&rail.path.at(s)?.p, &centre) < near;
        Ok((there && (s - from) * way > 0.0).then_some(s))
    }

    /// The plane in which two blends meet at a vertex whose third edge goes in while they
    /// stick out, or the other way round. It lies halfway between their own walls.
    fn mitre(&self, edge: usize, v: usize) -> Result<Option<Surface<Var>>> {
        let solid = self.solid;
        let here = self.at_vertex(v);
        let (with, apart): (Vec<usize>, Vec<usize>) =
            here.iter().partition(|e| self.edges.contains(e));
        let (&[a, b], &[third]) = (&with[..], &apart[..]) else {
            return Ok(None);
        };
        if solid.sticks_out(third)? == (self.convex > 0.0) {
            return Ok(None);
        }
        let ways = [self.leaving(a, v)?, self.leaving(b, v)?];
        if norm(&cross(&ways[0], &ways[1])) < SMOOTH {
            return Ok(None);
        }
        let p = solid.vertices[v].p;
        let other = if a == edge { b } else { a };
        let [own, next] = [edge, other].map(|e| self.beside_edge(e));
        let Some(floor) = own.into_iter().find(|f| next.contains(f)) else {
            return self.lost(p);
        };
        let wall = |faces: [usize; 2]| faces[(faces[0] == floor) as usize];
        let sides = [floor, wall(own), wall(next)].map(|f| &solid.faces[f]);
        let flat = |f: &&Face| solid.surfaces[f.surface].source.kind == Kind::Plane;
        if !sides.iter().all(flat) {
            return self.lost(p);
        }
        let [up, m, n] = sides.map(|f| {
            let z = &solid.surfaces[f.surface].source.z;
            scale(z, &Var::from(f.sense))
        });
        let across = sub(&m, &n);
        // The blends mirror each other if the shared face does.
        if !stays_zero(&dot(&across, &up)) {
            return self.lost(p);
        }
        let on = sides.map(|f| (f.surface, Var::from(0.0)));
        let count = solid.parameters().max(self.shape.parameters());
        let at = solid.common_var(on, &p, count)?;
        plane(at, direction(&across)?).map(Some)
    }

    /// What ends the blend at a vertex of its edge.
    fn end(&self, edge: usize, v: usize, rail: &Rail, way: f64) -> Result<Stop> {
        let solid = self.solid;
        let p = solid.vertices[v].p;
        let e = &solid.edges[edge];
        let at = [e.range.0, e.range.1][(e.ends.unwrap()[1] == v) as usize];
        let tangent = solid.sample(e, at)?.tangent;
        let beside = if way > 0.0 { rail.core.1 } else { rail.core.0 };
        let along_path = rail.path.at(beside)?.tangent;
        let ahead = scale(&tangent, &(way * dot(&tangent, &along_path).signum()));
        if let Some(across) = self.mitre(edge, v)? {
            return Ok(Stop::Mitre(across.into()));
        }
        for &other in self.edges.iter().filter(|x| **x != edge) {
            let e = &solid.edges[other];
            let Some(end) = e.ends.and_then(|w| w.iter().position(|w| *w == v)) else {
                continue;
            };
            let next = solid.sample(e, [e.range.0, e.range.1][end])?.tangent;
            if norm(&cross(&next, &tangent)) > SMOOTH {
                if self.at_vertex(v).len() != 3 {
                    return self.lost(p);
                }
                // It goes on to the wall beside the other edge.
                continue;
            }
            let vertex = &solid.vertices[v];
            if vertex.on.len() < 3 {
                return self.lost(p);
            }
            let on = [0, 1, 2].map(|k| (vertex.on[k], Var::from(0.0)));
            let at = solid.common_var(on, &p, rail.count)?;
            return Ok(Stop::Cut(self.level(rail, beside, &at)?.into()));
        }
        let found = self.faces_at(edge, v);
        // Another face on a wall of the blend goes on along it.
        let own = |i: &&usize| e.between.contains(&solid.faces[**i].surface);
        let faces: Vec<(usize, f64)> = found
            .iter()
            .filter(|i| !own(i))
            .map(|&i| (i, self.convex * dot(&self.normal(i, &p), &ahead)))
            .collect();
        // Past a face that the edge leaves the solid at, there is nothing to change.
        if faces.iter().all(|f| f.1 > 1e-3) {
            return Ok(Stop::Beyond);
        }
        match faces[..] {
            [(i, _)] if self.goes_on(rail, v, i, way)? => Ok(Stop::Beyond),
            _ => {
                let mut facing = faces.iter().filter(|f| f.1 < -1e-3);
                match (facing.next(), facing.next()) {
                    (Some((i, _)), None) => Ok(Stop::Wall(solid.faces[*i].surface)),
                    _ => self.lost(p),
                }
            }
        }
    }

    /// The one stretch of a blend with a straight section, which goes straight past the
    /// ends of its walls. Somewhere along the edge it has to start on both.
    fn straight(&self, edge: usize) -> Result<Vec<Stretch<'a>>> {
        let rail = Rail::new(self.solid, edge, self.shape)?;
        let Some(ends) = self.solid.edges[edge].ends else {
            return self.lost(rail.path.at(0.0)?.p);
        };
        let rests = self.beside_edge(edge).map(|f| Rest {
            faces: vec![f],
            over: vec![],
        });
        let (lo, hi) = rail.core;
        let steps = 16;
        let mut good = false;
        for k in 1..steps {
            let s = lo + (hi - lo) * k as f64 / steps as f64;
            good = good
                || self.holds(&rail, &rests[0], 0, s)? && self.holds(&rail, &rests[1], 1, s)?;
        }
        if !good {
            let what = "a blend is larger than the face beside it";
            return refuse(what, rail.contact(0, 0.5 * (lo + hi))?);
        }
        let stops = [
            self.end(edge, ends[0], &rail, -1.0)?,
            self.end(edge, ends[1], &rail, 1.0)?,
        ];
        Ok(vec![Stretch {
            span: [lo, hi],
            rail: std::rc::Rc::new(rail),
            edge,
            rests,
            stops,
            off: false,
        }])
    }

    fn beside_edge(&self, edge: usize) -> [usize; 2] {
        self.solid.faces_beside(edge)
    }

    /// What a blend takes off, or fills in, at an edge that bends more than the blend: an
    /// arc between a flat face and a cylinder whose radius is not larger than the blend.
    /// The section turns around the axis of the cylinder and goes no further than that.
    /// `None` for other edges.
    fn wedge(&self, edge: usize, name: &str) -> Result<Option<Solid>> {
        let solid = self.solid;
        let e = &solid.edges[edge];
        let (Some(ends), Shape::Round(r) | Shape::Flat(r)) = (e.ends, self.shape) else {
            return Ok(None);
        };
        let mut faces = self.beside_edge(edge).map(|f| &solid.faces[f]);
        let source = |f: &Face| &solid.surfaces[f.surface].source;
        if source(faces[0]).kind == Kind::Cylinder {
            faces.reverse();
        }
        let [flat, pipe] = faces.map(source);
        if (flat.kind, pipe.kind) != (Kind::Plane, Kind::Cylinder)
            || !super::still(&cross(&flat.z, &pipe.z), 1.0)
            || faces[1].sense != self.convex
        {
            return Ok(None);
        }
        let big = pipe.a.clone();
        let left = big.clone() - r.clone();
        let same = left.v.abs() < 1e-9 * r.v;
        if left.v > 0.0 && !same {
            return Ok(None);
        }
        let mid = solid.sample(e, 0.5 * (e.range.0 + e.range.1))?;
        if same && left.d.iter().any(|d| d.abs() > 1e-9) {
            return self.lost(mid.p);
        }
        let zero = || Var::from(0.0);
        // Into the cell from the flat face.
        let by = Var::from(-self.convex * faces[0].sense);
        let down = scale(&flat.z, &by);
        let slope = dot(&pipe.z, &flat.z);
        let up = dot(&sub(&flat.origin, &pipe.origin), &flat.z) / slope;
        let top = add(&pipe.origin, &scale(&pipe.z, &up));
        let count = solid.parameters().max(self.shape.parameters());
        let mut ways = Vec::new();
        for v in ends {
            let v = &solid.vertices[v];
            if v.on.len() < 3 {
                return self.lost(v.p);
            }
            let on = [0, 1, 2].map(|k| (v.on[k], zero()));
            let p = solid.common_var(on, &v.p, count)?;
            ways.push(direction(&sub(&p, &top))?);
        }
        let mut angle = dot(&cross(&down, &ways[0]), &ways[1]).atan2(dot(&ways[0], &ways[1]));
        // The edge lies halfway.
        let out = sub(&mid.p, &plain(&top));
        let [x, y, z] = [&ways[0], &cross(&down, &ways[0]), &down].map(plain);
        let half = dot(&out, &y).atan2(dot(&out, &x));
        if half * angle.v < 0.0 {
            let turn = std::f64::consts::TAU * -angle.v.signum();
            angle = angle + Var::from(turn);
        }
        let _ = z;
        let side = |start: [Var; 2], arc: Option<([Var; 2], bool)>| crate::sketch::Side {
            start,
            arc,
            spline: None,
        };
        let (low, tip) = match self.shape {
            Shape::Round(_) => {
                let high = (r.clone() * r.clone() - left.clone() * left.clone()).sqrt();
                (Some(([left.clone(), r.clone()], false)), r.clone() - high)
            }
            _ => (None, -left.clone()),
        };
        let mut ring = vec![
            side([zero(), zero()], None),
            side([big.clone(), zero()], None),
            side([big, r.clone()], low),
        ];
        if !same {
            ring.push(side([zero(), tip], None));
        }
        let frame = crate::sketch::Frame {
            origin: top.clone(),
            x: ways[0].clone(),
            y: down.clone(),
        };
        let mut made = crate::revolve::revolve(name, &frame, &ring, &top, &down, &angle)?;
        for s in &mut made.surfaces {
            if s.name == format!("{name}/side2") {
                s.name = format!("{name}/blend");
            }
        }
        Ok(Some(made))
    }

    /// The stretches of the blend along one edge.
    fn stretches(&self, edge: usize) -> Result<Vec<Stretch<'a>>> {
        if self.shape.ball().is_none() {
            return self.straight(edge);
        }
        // Where the ball leaves a wall just there, another place does.
        let mut found = self.stretches_from(edge, 0.5);
        for part in [0.37, 0.71] {
            if found.is_err() {
                found = self.stretches_from(edge, part);
            }
        }
        found
    }

    /// Two stretches that go once around together, instead of one.
    fn halves(&self, whole: Stretch<'a>) -> Result<Vec<Stretch<'a>>> {
        let rail = whole.rail.clone();
        let len = rail.path.length();
        let from = whole.span[0];
        let mut middle = from + 0.5 * len;
        for part in [0.5, 0.4, 0.6, 0.3, 0.7] {
            let s = from + part * len;
            let rests = |i: usize| self.holds(&rail, &whole.rests[i], i, s);
            if rests(0)? && rests(1)? {
                middle = s;
                break;
            }
        }
        let cut = |s: f64| -> Result<Stop> {
            let by = fixed(&rail.path.at(s)?.p);
            Ok(Stop::Cut(self.level(&rail, s, &by)?.into()))
        };
        let (a, b) = (cut(from)?, cut(middle)?);
        let part = |span: [f64; 2], stops: [Stop; 2]| Stretch {
            rail: rail.clone(),
            edge: whole.edge,
            rests: whole.rests.clone(),
            span,
            stops,
            off: whole.off,
        };
        Ok(vec![
            part([from, middle], [a.clone(), b.clone()]),
            part([middle, from + len], [b, a]),
        ])
    }

    /// The stretches of a round blend, found from one place on the edge.
    fn stretches_from(&self, edge: usize, part: f64) -> Result<Vec<Stretch<'a>>> {
        let (rail, rests, s) = self.start(edge, part)?;
        let rail = std::rc::Rc::new(rail);
        let (mut ahead, closed) = self.follow(&rail, &rests, s, 1.0)?;
        if closed {
            if ahead.len() < 2 {
                return self.halves(ahead.remove(0));
            }
            // The last stretch goes on into the first.
            let last = ahead.pop().unwrap();
            let len = rail.path.length();
            let first = &mut ahead[0];
            first.span[0] = last.span[0] - len;
            first.stops[0] = last.stops[0].clone();
            return Ok(ahead);
        }
        let (mut back, _) = self.follow(&rail, &rests, s, -1.0)?;
        let start = back.remove(0);
        ahead[0].span[0] = start.span[0];
        ahead[0].stops[0] = start.stops[0].clone();
        back.reverse();
        back.extend(ahead);
        Ok(back)
    }
}

impl Path {
    /// The length nearest to `from` at which a point lies straight beside the path. A
    /// path that turns back passes a point more than once.
    pub(super) fn beside(&self, from: f64, p: &P, step: f64) -> Result<f64> {
        let ahead = |s: f64| -> Result<f64> {
            let x = self.at(s)?;
            Ok(dot(&sub(p, &x.p), &x.tangent))
        };
        let way = ahead(from)?.signum();
        let len = self.length();
        let end = |s: f64| match self.curve.closed {
            true => s,
            false => s.clamp(0.0, len),
        };
        let mut a = from;
        while (a - from).abs() < len {
            let mut b = end(a + way * step);
            if a == b {
                return Ok(a);
            }
            if ahead(b)? * way <= 0.0 {
                for _ in 0..60 {
                    let m = 0.5 * (a + b);
                    if ahead(m)? * way > 0.0 {
                        a = m;
                    } else {
                        b = m;
                    }
                }
                return Ok(0.5 * (a + b));
            }
            a = b;
        }
        self.nearest(p)
    }
}

impl Rail<'_> {
    /// The length at which the path passes nearest to a point. On a closed path it is the
    /// one beside the edge.
    fn nearest_to_core(&self, p: &P) -> Result<f64> {
        let s = self.path.nearest(p)?;
        let len = self.path.length();
        let middle = 0.5 * (self.core.0 + self.core.1);
        Ok(match self.path.curve.closed {
            true if self.solid.edges[self.edge].ends.is_some() => {
                s + len * ((middle - s) / len).round()
            }
            _ => s,
        })
    }

    /// The plane across the path where the blend's contact with a face crosses an edge
    /// of that face. It keeps going through the crossing as that moves.
    fn cut_at(&self, s: f64, side: usize, edge: usize) -> Result<Surface<Var>> {
        let solid = self.solid;
        let e = &solid.edges[edge];
        let at = self.contact(side, s)?;
        let own = solid.surfaces[self.walls[side]].shape.project(&at).normal;
        let level = |s: usize| dot(&solid.surfaces[s].shape.project(&at).normal, &own).abs();
        let target = e.on[(level(e.on[1]) < level(e.on[0])) as usize];
        let (n, moved) = solid.normal_rate_in(target, &at, self.count);
        let x = self.path.at(s)?;
        let still = self.sideways(&x)?;
        let look = |slide: &[f64]| -> Result<Section> {
            let with = still.iter().zip(slide);
            let rates: Vec<P> = with.map(|(r, w)| along(r, *w, &x.tangent)).collect();
            self.section_at(s, &x, &rates)
        };
        let off = |section: &Section| -> Vec<f64> {
            let p = &section.ends[side];
            let rates = |k: usize| std::array::from_fn(|i| rate(&p[i], k));
            (0..self.count)
                .map(|k| dot(&n, &rates(k)) - moved[k])
                .collect()
        };
        let a = off(&look(&vec![0.0; self.count])?);
        let b = off(&look(&vec![1.0; self.count])?);
        let slide: Vec<f64> = a.iter().zip(&b).map(|(a, b)| a / (a - b)).collect();
        if slide.iter().any(|x| !x.is_finite()) {
            return Err(Error::Tangent { at });
        }
        let section = look(&slide)?;
        let mut way = direction(&cross(&section.out[0], &section.out[1]))?;
        if dot(&plain(&way), &x.tangent) < 0.0 {
            way = way.map(|v| -v);
        }
        let (centre, _) = section.ball.ok_or(Error::Inconsistent("no ball"))?;
        plane(centre, way)
    }
}

/// The line around which surfaces are turned, whatever the design parameters: a point,
/// a direction square to it, and its own.
pub(super) fn turning_axis(walls: [&Surface<Var>; 2], size: f64) -> Option<[V3<Var>; 3]> {
    let main = walls
        .iter()
        .find(|s| matches!(s.kind, Kind::Cylinder | Kind::Cone | Kind::Torus))?;
    let fits = walls.iter().all(|s| {
        let level = still(&cross(&s.z, &main.z), 1.0);
        let w = sub(&s.origin, &main.origin);
        let centred = still(&cross(&w, &main.z), size);
        match s.kind {
            Kind::Plane => level,
            Kind::Cylinder | Kind::Cone | Kind::Torus => level && centred,
            Kind::Sphere => centred,
            Kind::Helix | Kind::Spline => false,
        }
    });
    fits.then(|| [&main.origin, &main.x, &main.z].map(Clone::clone))
}

/// The surfaces, edges and faces of a cell while it is put together.
struct Cell<'a> {
    from: &'a Solid,
    out: Solid,
    /// Where surfaces of the part are in the cell's table.
    known: HashMap<usize, usize>,
    size: f64,
}

impl Cell<'_> {
    fn bring(&mut self, s: usize) -> usize {
        let (from, out) = (self.from, &mut self.out);
        *self.known.entry(s).or_insert_with(|| {
            out.surfaces.push(from.surfaces[s].clone());
            out.surfaces.len() - 1
        })
    }
    fn put(&mut self, name: String, s: SurfaceRecord) -> usize {
        self.out.surfaces.push(SurfaceRecord { name, ..s });
        self.out.surfaces.len() - 1
    }
    /// A vertex near a point, or one that is already there.
    fn vertex(&mut self, on: Vec<usize>, near: P) -> Result<usize> {
        let normals = on
            .iter()
            .map(|s| self.out.surfaces[*s].shape.project(&near).normal);
        let normals: Vec<P> = normals.collect();
        let Some(best) = crate::boolean::steadiest(&normals) else {
            return Err(Error::Tangent { at: near });
        };
        let p = meet(best.map(|k| &self.out.surfaces[on[k]].shape), near)?;
        if dist(&p, &near) > 1e-6 * self.size {
            return Err(Error::Inconsistent("a blend's corner moved"));
        }
        let first = best.map(|k| on[k]);
        let rest = on.iter().copied().filter(|s| !first.contains(s));
        let on: Vec<usize> = first.into_iter().chain(rest).collect();
        for (i, v) in self.out.vertices.iter_mut().enumerate() {
            if dist(&v.p, &p) < 1e-8 * self.size {
                for s in on {
                    if !v.on.contains(&s) {
                        v.on.push(s);
                    }
                }
                return Ok(i);
            }
        }
        self.out.vertices.push(Vertex { p, on });
        Ok(self.out.vertices.len() - 1)
    }
    fn edge(
        &mut self,
        on: [usize; 2],
        between: [usize; 2],
        curve: Arc<Curve>,
        range: (f64, f64),
        ends: [usize; 2],
    ) -> usize {
        self.out.edges.push(Edge {
            on,
            between,
            curve,
            range,
            ends: Some(ends),
        });
        self.out.edges.len() - 1
    }
}

/// Part of a curve between two crossings with other surfaces.
struct Course {
    curve: Arc<Curve>,
    range: (f64, f64),
}

impl Roller<'_> {
    /// An edge of the part, or the curve that continues it, from one stop to the other.
    /// It leaves the first one in about the direction `way`.
    fn course(&self, edge: usize, stops: [&Surface; 2], near: [P; 2], way: &P) -> Result<Course> {
        let solid = self.solid;
        let e = &solid.edges[edge];
        let [a, b] = e.on.map(|s| &solid.surfaces[s].shape);
        let size = solid.bounds.diagonal();
        // Where the curve crosses a stop, beside a point.
        let cross = |c: &Curve, stop: &Surface, p: &P| -> Result<Option<f64>> {
            let within = 8.0 * self.radius.v + dist(p, &near[0]).max(dist(p, &near[1]));
            let Some((mut t, _)) = c.nearest(a, b, p, within)? else {
                return Ok(None);
            };
            for _ in 0..30 {
                let x = c.eval(a, b, t)?;
                let q = stop.project(&x.p);
                let slope = dot(&q.normal, &x.tangent) * x.speed;
                let step = (-q.distance / slope).clamp(-self.radius.v, self.radius.v);
                if !step.is_finite() {
                    return Ok(None);
                }
                t += step;
                if !c.closed && (t < -1e-9 * size || t > c.length() + 1e-9 * size) {
                    return Ok(None);
                }
                if step.abs() < 1e-14 * size {
                    break;
                }
            }
            let t = if c.closed {
                t
            } else {
                t.clamp(0.0, c.length())
            };
            let off = stop.project(&c.eval(a, b, t)?.p).distance.abs();
            Ok((off < 1e-9 * size).then_some(t))
        };
        let both = |c: &Curve| -> Result<Option<[f64; 2]>> {
            let (s, t) = (cross(c, stops[0], &near[0])?, cross(c, stops[1], &near[1])?);
            Ok(s.zip(t).map(|(s, t)| [s, t]))
        };
        let mut curve = (*e.curve).clone();
        let mut found = both(&curve)?;
        if found.is_none() {
            let mut room = solid.edge_bounds(&[vec![Coedge {
                edge,
                forward: true,
            }]]);
            near.iter()
                .for_each(|p| room.include(p, 2.0 * self.radius.v));
            let seed = solid.sample(e, 0.5 * (e.range.0 + e.range.1))?.p;
            curve = Curve::trace(a, b, seed, &room, CURVE_TOL * size)?;
            found = both(&curve)?;
        }
        let Some([mut s, mut t]) = found else {
            return self.lost(near[0]);
        };
        let len = curve.length();
        if curve.closed {
            if dot(&curve.eval(a, b, s)?.tangent, way) < 0.0 {
                curve = curve.reversed();
                (s, t) = (len - s, len - t);
            }
            s = s.rem_euclid(len);
            t = t.rem_euclid(len);
            if t <= s {
                t += len;
            }
        } else if t < s {
            curve = curve.reversed();
            (s, t) = (len - s, len - t);
        }
        if t - s < 1e-9 * size {
            return self.lost(near[0]);
        }
        Ok(Course {
            curve: Arc::new(curve),
            range: (s, t),
        })
    }

    /// The solid between the walls and one stretch of the blend. Where it ends beyond
    /// the part, it goes on by `longer` times its width.
    fn cell(&self, x: &Stretch, name: &str, longer: f64) -> Result<Solid> {
        let rail = &*x.rail;
        let size = self.solid.bounds.diagonal();
        let mut span = x.span;
        let width = {
            let s = 0.5 * (span[0] + span[1]);
            dist(&rail.contact(0, s)?, &rail.contact(1, s)?).max(self.radius.v)
        };
        for (k, stop) in x.stops.iter().enumerate() {
            if matches!(stop, Stop::Beyond) {
                span[k] += [-1.0, 1.0][k] * longer * width;
                let room = [0.0, rail.path.length()];
                if !rail.path.curve.closed {
                    span[k] = span[k].clamp(room[0], room[1]);
                }
            }
        }
        // Where each contact ends. A wall at the end can lie at an angle.
        let mut ends = [[span[0]; 2], [span[1]; 2]];
        for (k, stop) in x.stops.iter().enumerate() {
            let across = match stop {
                Stop::Wall(w) => Some(self.solid.surfaces[*w].shape.clone()),
                Stop::Mitre(p) => Some(p.value()),
                _ => None,
            };
            if let Some(across) = &across {
                for side in [0, 1] {
                    let found = rail.meets(side, span[k], across, |_| Ok(true))?;
                    let Some(s) = found else {
                        return self.lost(rail.contact(side, span[k])?);
                    };
                    ends[k][side] = s;
                }
            }
        }
        let reach = [ends[0][0].min(ends[0][1]), ends[1][0].max(ends[1][1])];
        if reach[1] - reach[0] < 1e-7 * size {
            return self.lost(rail.contact(0, span[0])?);
        }
        let made = rail.surfaces(reach[0], reach[1])?;
        let mut cell = Cell::new(self.solid, size);
        // The sides, in order around the path: out along one wall and back on the other.
        let mut ribs: Vec<Rib> = Vec::new();
        let mut sides: Vec<(usize, f64)> = Vec::new();
        for (side, rest) in x.rests.iter().enumerate() {
            let mut some: Vec<Rib> = rest.over.iter().map(|g| Rib::Edge(*g)).collect();
            if rest.edge().is_none() {
                some.push(Rib::Contact(side));
            }
            let mut faces: Vec<(usize, f64)> = Vec::new();
            for f in &rest.faces {
                let f = &self.solid.faces[*f];
                faces.push((cell.bring(f.surface), self.convex * f.sense));
            }
            if side == 0 {
                some.reverse();
                faces.reverse();
                ribs.extend(some);
                ribs.push(Rib::Edge(x.edge));
            } else {
                ribs.extend(some);
            }
            sides.extend(faces);
        }
        let blend = cell.put(format!("{name}/blend"), made.blend);
        let [f, g] = made.fences;
        let fences = [
            cell.put(format!("{name}/fence0"), f),
            cell.put(format!("{name}/fence1"), g),
        ];
        sides.push((blend, -self.convex * made.sense));
        let count = ribs.len();
        let mut stops = [0; 2];
        let mut senses = [-1.0, 1.0];
        for k in [0, 1] {
            stops[k] = match &x.stops[k] {
                Stop::Cut(p) => cell.put(format!("{name}/cut{k}"), record("", "", (**p).clone())),
                stop @ (Stop::Wall(_) | Stop::Mitre(_)) => {
                    let w = match stop {
                        Stop::Wall(w) => cell.bring(*w),
                        Stop::Mitre(p) => {
                            let across = record("", "", (**p).clone());
                            cell.put(format!("{name}/mitre{k}"), across)
                        }
                        _ => unreachable!(),
                    };
                    let s = 0.5 * (ends[k][0] + ends[k][1]);
                    let at = rail.path.at(s)?;
                    let n = cell.out.surfaces[w].shape.project(&at.p).normal;
                    senses[k] *= dot(&n, &at.tangent).signum();
                    w
                }
                Stop::Beyond => {
                    let at = rail.path.at(span[k])?;
                    let far = plane(fixed(&at.p), fixed(&at.tangent))?;
                    cell.put(format!("{name}/beyond{k}"), record("", "", far))
                }
            };
        }
        // Lines along the cell, from the first stop to the last.
        let start = rail.path.at(ends[0][0])?.tangent;
        let mut lines: Vec<(usize, [usize; 2])> = Vec::new();
        for (i, rib) in ribs.iter().enumerate() {
            let between = [sides[(i + count - 1) % count].0, sides[i].0];
            let line = match rib {
                Rib::Contact(side) => {
                    let wall = if *side == 0 { between[1] } else { between[0] };
                    let on = [wall, fences[*side]];
                    let mut v = [0; 2];
                    for k in [0, 1] {
                        let p = rail.contact(*side, ends[k][*side])?;
                        v[k] = cell.vertex(vec![wall, fences[*side], stops[k], blend], p)?;
                    }
                    let [a, b] = on.map(|s| &cell.out.surfaces[s].shape);
                    let curve = if a.kind == Kind::Plane && b.kind == Kind::Plane {
                        let [p, q] = v.map(|v| cell.out.vertices[v].p);
                        Curve::line(a, b, p, q)
                    } else {
                        let at = |s: f64| Ok((rail.contact(*side, s)?, rail.path.at(s)?.tangent));
                        let (from, to) = (ends[0][*side], ends[1][*side]);
                        let part = |k: usize| from + (to - from) * k as f64 / 8.0;
                        let spans: Vec<f64> = (0..=8).map(part).collect();
                        Curve::fitted(a, b, &at, &spans, false, CURVE_TOL * size)?
                    };
                    let range = (0.0, curve.length());
                    (cell.edge(on, between, Arc::new(curve), range, v), v)
                }
                Rib::Edge(g) => {
                    let near = [rail.path.at(ends[0][0])?.p, rail.path.at(ends[1][0])?.p];
                    let shapes = stops.map(|s| cell.out.surfaces[s].shape.clone());
                    let c = self.course(*g, [&shapes[0], &shapes[1]], near, &start)?;
                    let on = self.solid.edges[*g].on.map(|s| cell.bring(s));
                    let mut v = [0; 2];
                    for (k, t) in [c.range.0, c.range.1].into_iter().enumerate() {
                        let [a, b] = on.map(|s| &cell.out.surfaces[s].shape);
                        let p = c.curve.eval(a, b, t)?.p;
                        let mut all = vec![on[0], on[1], stops[k]];
                        all.extend(between.iter().filter(|s| !on.contains(s)));
                        v[k] = cell.vertex(all, p)?;
                    }
                    (cell.edge(on, between, c.curve, c.range, v), v)
                }
            };
            if line.1[0] == line.1[1] {
                return self.lost(cell.out.vertices[line.1[0]].p);
            }
            lines.push(line);
        }
        // Lines across the cell at its stops.
        let mut across: Vec<[Option<usize>; 2]> = vec![[None; 2]; count];
        for i in 0..count {
            for k in [0, 1] {
                let v = [lines[i].1[k], lines[(i + 1) % count].1[k]];
                if v[0] == v[1] {
                    continue;
                }
                let on = [sides[i].0, stops[k]];
                let flat = on
                    .iter()
                    .all(|s| cell.out.surfaces[*s].shape.kind == Kind::Plane);
                let (curve, range) = if i + 1 == count && !flat {
                    // The blend, from the contact on the second side back to the first.
                    let shapes = on.map(|s| cell.out.surfaces[s].shape.clone());
                    let curve = match x.stops[k] {
                        Stop::Wall(_) | Stop::Mitre(_) => {
                            rail.runs_into(&shapes[0], &shapes[1], ends[k], CURVE_TOL * size)?
                        }
                        _ => rail.arc_at(ends[k][0], [&shapes[0], &shapes[1]], size)?,
                    };
                    let curve = curve.reversed();
                    let range = (0.0, curve.length());
                    (curve, range)
                } else {
                    let mut room = Bounds::empty();
                    v.iter().for_each(|v| {
                        room.include(&cell.out.vertices[*v].p, width + self.radius.v)
                    });
                    let (_, curve, range) = joint(&cell.out, on, v, &room, size)?;
                    (curve, range)
                };
                across[i][k] = Some(cell.edge(on, on, Arc::new(curve), range, v));
            }
        }
        // Whether the loops of the sides run along the path on their first line.
        let first = {
            let s = 0.5 * (reach[0] + reach[1]);
            let at = rail.section(s)?;
            let p = plain(&rail.across(&at, 0.5));
            let ahead = sub(&plain(&at.ends[0]), &plain(&at.ends[1]));
            let n = cell.out.surfaces[blend].shape.project(&p).normal;
            let out = scale(&n, &sides[count - 1].1);
            dot(&cross(&out, &rail.path.at(s)?.tangent), &ahead) > 0.0
        };
        let go = |edge: usize, forward: bool| Coedge { edge, forward };
        for i in 0..count {
            let mut ring = vec![go(lines[i].0, true)];
            ring.extend(across[i][1].map(|e| go(e, true)));
            ring.push(go(lines[(i + 1) % count].0, false));
            ring.extend(across[i][0].map(|e| go(e, false)));
            cell.close(
                sides[i],
                ring,
                !first,
                (i + 1 == count).then_some(made.bounds),
            )?;
        }
        for k in [0, 1] {
            let ring = across.iter().filter_map(|a| a[k]).map(|e| go(e, k == 0));
            let mut ring: Vec<Coedge> = ring.collect();
            if k == 1 {
                ring.reverse();
            }
            cell.close((stops[k], senses[k]), ring, !first, None)?;
        }
        cell.finish()
    }
}

impl Roller<'_> {
    /// The solid between the walls at a corner and the ball that rests on them.
    fn corner_cell(&self, corner: &Corner, name: &str) -> Result<Solid> {
        let solid = self.solid;
        let size = solid.bounds.diagonal();
        let r = self.radius.v;
        let tip = solid.vertices[corner.vertex].p;
        let centre = plain(&corner.ball);
        let mut cell = Cell::new(solid, size);
        let walls = corner.faces.map(|f| cell.bring(solid.faces[f].surface));
        let mut cuts = Vec::new();
        let mut ball = None;
        for (edge, _) in corner.edges {
            let rail = Rail::new(solid, edge, self.shape)?;
            let s = rail.path.nearest(&centre)?;
            let (section, z) = rail.section_through(s, &corner.ball)?;
            ball.get_or_insert_with(|| {
                let x = section.out[0].clone();
                framed(Kind::Sphere, corner.ball.clone(), x, z, self.radius.clone())
            });
            let cut = self.level(&rail, s, &corner.ball)?;
            cuts.push(cell.put(format!("{name}/cut"), record("", "", cut)));
        }
        let ball = record("", "", ball.unwrap());
        let ball = cell.put(format!("{name}/blend"), ball);
        let place = |f: usize| corner.faces.iter().position(|g| *g == f).unwrap();
        let shape = |cell: &Cell, s: usize| cell.out.surfaces[s].shape.clone();
        // Where the ball touches each wall.
        let mut contacts = [0; 3];
        for (i, &f) in corner.faces.iter().enumerate() {
            let foot = shape(&cell, walls[i]).project(&centre);
            let p = along(&centre, -foot.distance, &foot.normal);
            if !solid.is_within(&solid.faces[f], &p)? {
                return self.lost(p);
            }
            let beside = corner.edges.iter().zip(&cuts);
            let beside = beside.filter(|(e, _)| e.1.contains(&f)).map(|(_, c)| *c);
            let on = [walls[i]].into_iter().chain(beside).chain([ball]);
            contacts[i] = cell.vertex(on.collect(), p)?;
        }
        let tip = cell.vertex(walls.to_vec(), tip)?;
        // The edges, each from its cut to the corner, and the outline of each cut.
        let mut feet = [0; 3];
        let mut ribs = [0; 3];
        let mut sides = [[0; 2]; 3];
        let mut arcs = [0; 3];
        for (k, (edge, faces)) in corner.edges.iter().enumerate() {
            let on = faces.map(|f| walls[place(f)]);
            let far = walls.into_iter().find(|w| !on.contains(w)).unwrap();
            let stops = [shape(&cell, cuts[k]), shape(&cell, far)];
            let e = &solid.edges[*edge];
            let end = cell.out.vertices[tip].p;
            let Some((t, _)) = solid.nearest_on(e, &centre, 8.0 * r)? else {
                return self.lost(end);
            };
            let near = [solid.sample(e, t)?.p, end];
            let way = scale(&self.leaving(*edge, corner.vertex)?, &-1.0);
            let course = self.course(*edge, [&stops[0], &stops[1]], near, &way)?;
            let own = e.on.map(|s| cell.bring(s));
            let [a, b] = own.map(|s| shape(&cell, s));
            let p = course.curve.eval(&a, &b, course.range.0)?.p;
            feet[k] = cell.vertex(vec![own[0], own[1], cuts[k]], p)?;
            ribs[k] = cell.edge(own, on, course.curve, course.range, [feet[k], tip]);
            let mut room = Bounds::empty();
            for v in &cell.out.vertices {
                room.include(&v.p, r);
            }
            let mut draw = |on: [usize; 2], v: [usize; 2]| -> Result<usize> {
                let (_, curve, range) = joint(&cell.out, on, v, &room, size)?;
                Ok(cell.edge(on, on, Arc::new(curve), range, v))
            };
            let ends = faces.map(|f| contacts[place(f)]);
            for i in 0..2 {
                sides[k][i] = draw([on[i], cuts[k]], [feet[k], ends[i]])?;
            }
            arcs[k] = draw([ball, cuts[k]], ends)?;
        }
        let go = |edge: usize, forward: bool| Coedge { edge, forward };
        for (i, &f) in corner.faces.iter().enumerate() {
            let beside: Vec<(usize, usize)> = (0..3)
                .filter_map(|k| Some((k, corner.edges[k].1.iter().position(|g| *g == f)?)))
                .collect();
            let [(k, a), (l, b)] = beside[..] else {
                return self.lost(cell.out.vertices[tip].p);
            };
            let ring = vec![
                go(ribs[k], false),
                go(sides[k][a], true),
                go(sides[l][b], false),
                go(ribs[l], true),
            ];
            cell.around((walls[i], self.convex * solid.faces[f].sense), ring, None)?;
        }
        for k in 0..3 {
            let ring = vec![
                go(sides[k][0], true),
                go(arcs[k], true),
                go(sides[k][1], false),
            ];
            let away = sub(&centre, &cell.out.vertices[tip].p);
            let z = cell.out.surfaces[cuts[k]].shape.z;
            // The corner is on the other side of a cut than the rest of the edge.
            let back = self.leaving(corner.edges[k].0, corner.vertex)?;
            let sense = dot(&z, &back).signum();
            if dot(&z, &away) * sense <= 0.0 {
                return self.lost(centre);
            }
            cell.around((cuts[k], sense), ring, None)?;
        }
        let mut ring = vec![go(arcs[0], true)];
        while ring.len() < 3 {
            let last = ring[ring.len() - 1];
            let ends = |e: usize| cell.out.edges[e].ends.unwrap();
            let v = ends(last.edge)[last.forward as usize];
            let next = arcs
                .iter()
                .find(|e| **e != last.edge && ends(**e).contains(&v));
            let Some(&next) = next else {
                return self.lost(centre);
            };
            ring.push(go(next, ends(next)[0] == v));
        }
        let bounds = ball::cap_bounds(&centre, r, contacts.map(|v| cell.out.vertices[v].p));
        cell.around((ball, -1.0), ring, Some(bounds))?;
        cell.finish()
    }
}

impl<'a> Cell<'a> {
    fn new(from: &'a Solid, size: f64) -> Self {
        Cell {
            from,
            out: Solid {
                surfaces: vec![],
                vertices: vec![],
                edges: vec![],
                faces: vec![],
                bounds: Bounds::empty(),
                kinks: vec![],
                history: None,
                fit: crate::fit::now(),
                near_misses: crate::fit::missed(),
            },
            known: HashMap::new(),
            size,
        }
    }

    /// Add a face whose loop has the corners of a flat or slightly bent polygon.
    fn around(
        &mut self,
        side: (usize, f64),
        ring: Vec<Coedge>,
        bounds: Option<Bounds>,
    ) -> Result<()> {
        let starts = ring.iter().map(|c| {
            let ends = self.out.edges[c.edge].ends.unwrap();
            self.out.vertices[ends[!c.forward as usize]].p
        });
        let p: Vec<P> = starts.collect();
        let mut area = [0.0; 3];
        for i in 1..p.len() - 1 {
            area = add(&area, &cross(&sub(&p[i], &p[0]), &sub(&p[i + 1], &p[0])));
        }
        let middle = scale(
            &p.iter().fold([0.0; 3], |a, b| add(&a, b)),
            &(1.0 / p.len() as f64),
        );
        let out = scale(
            &self.out.surfaces[side.0].shape.project(&middle).normal,
            &side.1,
        );
        self.close(side, ring, dot(&area, &out) < 0.0, bounds)
    }

    fn finish(self) -> Result<Solid> {
        let mut out = self.out;
        let faces = out.faces.iter();
        out.bounds = faces.fold(Bounds::empty(), |b, f| b.union(&f.bounds));
        crate::boolean::compact(&mut out);
        out.clear_poles()?;
        for i in 0..out.faces.len() {
            out.faces[i].base = out.base_of(&out.faces[i])?;
        }
        out.check()?;
        Ok(out)
    }
}

impl Cell<'_> {
    /// Add a face with one loop, walked the other way with `back`.
    fn close(
        &mut self,
        (surface, sense): (usize, f64),
        mut ring: Vec<Coedge>,
        back: bool,
        bounds: Option<Bounds>,
    ) -> Result<()> {
        if back {
            ring.reverse();
            ring.iter_mut().for_each(|c| c.forward = !c.forward);
        }
        let loops = vec![ring];
        let mut own = self.out.edge_bounds(&loops);
        if self.out.surfaces[surface].shape.kind != Kind::Plane {
            let pad = 0.25 * own.diagonal();
            for p in [own.lo, own.hi] {
                own.include(&p, pad);
            }
        }
        let new = Face {
            sense,
            ..face(surface, loops, bounds.unwrap_or(own))
        };
        self.out.faces.push(new);
        Ok(())
    }
}

impl Rail<'_> {
    /// The arc of the blend at a length, from the first contact to the second.
    fn arc_at(&self, s: f64, on: [&Surface; 2], size: f64) -> Result<Curve> {
        let x = self.section(s)?;
        let at = |v: f64| {
            let p = plain(&self.across(&x, v));
            let ahead = plain(&self.across(&x, v + 1e-3));
            Ok((p, unit(&sub(&ahead, &p))))
        };
        let spans = [0.0, 0.25, 0.5, 0.75, 1.0];
        Curve::fitted(on[0], on[1], &at, &spans, false, CURVE_TOL * size)
    }
}

/// The name of a blend's surface.
fn blend_name(feature: &str, k: usize, edge: &str) -> String {
    format!("{feature}/{k}({edge})/blend")
}

impl Solid {
    /// Fillets along edges whose walls may end before the ball does.
    /// The cells between them and the walls of this solid are taken off `start`, or
    /// added to it.
    pub(super) fn rolled(
        &self,
        start: &Solid,
        edges: &[usize],
        shape: &Shape,
        feature: &str,
    ) -> Result<Solid> {
        let tables: Vec<OnceCell<Solid>> = (0..256).map(|_| OnceCell::new()).collect();
        if matches!(shape, Shape::Varying(..)) {
            let what = "a blend whose radius varies runs past its walls";
            return Err(Error::InvalidInput(what));
        }
        let radius = shape.size();
        let mut solid = start.clone();
        // The names of surfaces that each blend meets only along edges of its cell.
        let mut kin: HashMap<String, Vec<String>> = HashMap::new();
        let mut corners: Vec<(Corner, f64)> = Vec::new();
        let mut wedges: Vec<(usize, Solid, Op)> = Vec::new();
        for &edge in edges {
            let convex = if self.sticks_out(edge)? { 1.0 } else { -1.0 };
            let roller = Roller {
                solid: self,
                tables: &tables,
                shape,
                radius,
                edges,
                convex,
            };
            let op = match convex > 0.0 {
                true => Op::Difference,
                false => Op::Union,
            };
            let name = self.edge_name(edge);
            let called = |f: &usize| self.surfaces[self.faces[*f].surface].name.clone();
            if let Some(wedge) = roller.wedge(edge, &format!("{feature}/0({name})"))? {
                wedges.push((edge, wedge, op));
                continue;
            }
            let all = roller.stretches(edge)?;
            // A blend touches the walls of its cell only along the edges of that, and the
            // blends before and after it only where they join.
            for (k, x) in all.iter().enumerate() {
                let mut near: Vec<String> = Vec::new();
                for r in &x.rests {
                    near.extend(r.faces.iter().map(called));
                }
                for l in 0..all.len() {
                    if k.abs_diff(l) == 1 || k.abs_diff(l) + 1 == all.len() {
                        near.push(blend_name(feature, l, &name));
                    }
                }
                // It goes on smoothly in the blends of the next edges.
                near.extend(self.goes_on_in(edge, edges)?);
                kin.insert(blend_name(feature, k, &name), near);
            }
            // Those that end on one ball touch each other only there.
            for v in self.edges[edge].ends.into_iter().flatten() {
                let corner = roller.corner(v)?;
                let here = roller.at_vertex(v);
                if corner.is_none() && here.iter().filter(|e| edges.contains(e)).count() > 2 {
                    // Such a corner has a face of its own, which no cell here makes.
                    return refuse(NOT_YET, self.vertices[v].p);
                }
                if let Some(c) = corner {
                    let own = blend_name(feature, 0, &roller.corner_name(&c));
                    let ends = [0, all.len() - 1].map(|k| blend_name(feature, k, &name));
                    let near = kin.entry(own.clone()).or_default();
                    near.extend(ends.iter().cloned());
                    let before = near.clone();
                    if !corners.iter().any(|(d, _)| d.vertex == v) {
                        near.extend(c.faces.iter().map(called));
                        corners.push((c, convex));
                    }
                    for e in ends {
                        kin.entry(e).or_default().extend(before.iter().cloned());
                    }
                }
            }
            let fit = |a: &Solid, b: &Solid, i: usize, j: usize| -> bool {
                let [p, q] = [(a, i), (b, j)].map(|(s, f)| &s.surfaces[s.faces[f].surface].name);
                let knows = |p: &String, q: &String| {
                    kin.get(p).is_some_and(|k| k.iter().any(|n| q.ends_with(n)))
                };
                // A chamfer that is there already crosses the walls of the next cell.
                let made = shape.ball().is_some() || q.ends_with(")/blend");
                made && knows(p, q) || knows(q, p)
            };
            let fits = |s: &[Solid; 2], [i, j]: [usize; 2]| fit(&s[0], &s[1], i, j);
            let lumps = |made: &Solid, cell: &Solid| -> Result<usize> {
                let piece = match op {
                    Op::Union => {
                        let fits = |s: &[Solid; 2], [i, j]: [usize; 2]| fit(&s[1], &s[0], j, i);
                        boolean_knowing(cell, made, Op::Difference, &fits)?
                    }
                    _ => boolean_knowing(made, cell, Op::Intersection, &fits)?,
                };
                Ok(piece.lumps())
            };
            let mut done = None;
            let open = all
                .iter()
                .any(|x| x.stops.iter().any(|s| matches!(s, Stop::Beyond)));
            for longer in [0.5, 1.0, 2.0, 6.0] {
                let mut made = solid.clone();
                for (k, x) in all.iter().enumerate() {
                    let cell = roller.cell(x, &format!("{feature}/{k}({name})"), longer);
                    let cell = cell?;
                    let ends = x.stops.iter().any(|s| matches!(s, Stop::Beyond));
                    if (ends || x.off) && lumps(&made, &cell)? != 1 {
                        // It reaches another part of the solid behind its end.
                        return refuse(NOT_YET, x.rail.path.at(x.span[0])?.p);
                    }
                    made = boolean_knowing(&made, &cell, op, &fits)?;
                }
                let start = format!("{feature}/");
                let new = |f: &Face| made.surfaces[f.surface].name.strip_prefix(&start);
                let beyond = made
                    .faces
                    .iter()
                    .filter_map(new)
                    .any(|r| r.contains(")/beyond"));
                if !(open && beyond) {
                    done = Some(made);
                    break;
                }
            }
            let Some(made) = done else {
                let e = &self.edges[edge];
                return refuse(NOT_YET, self.sample(e, e.range.0)?.p);
            };
            solid = made;
        }
        for (corner, convex) in &corners {
            let roller = Roller {
                solid: self,
                tables: &tables,
                shape,
                radius,
                edges,
                convex: *convex,
            };
            let op = match *convex > 0.0 {
                true => Op::Difference,
                false => Op::Union,
            };
            let name = roller.corner_name(corner);
            let cell = roller.corner_cell(corner, &format!("{feature}/0({name})"))?;
            let fits = |s: &[Solid; 2], [i, j]: [usize; 2]| {
                let [p, q] =
                    [(0, i), (1, j)].map(|(k, f)| &s[k].surfaces[s[k].faces[f].surface].name);
                let knows = |p: &String, q: &String| {
                    kin.get(p).is_some_and(|k| k.iter().any(|n| q.ends_with(n)))
                };
                knows(p, q) || knows(q, p)
            };
            solid = boolean_knowing(&solid, &cell, op, &fits)?;
        }
        for (edge, wedge, op) in wedges {
            // It touches the walls beside the edge, and the blends that it continues.
            let own = self.edge_name(edge);
            let mut near = vec![];
            for f in self.faces_beside(edge) {
                near.push(self.surfaces[self.faces[f].surface].name.clone());
            }
            near.extend(self.goes_on_in(edge, edges)?);
            let own = blend_name(feature, 0, &own);
            let fits = |s: &[Solid; 2], [i, j]: [usize; 2]| {
                let [p, q] =
                    [(0, i), (1, j)].map(|(k, f)| &s[k].surfaces[s[k].faces[f].surface].name);
                *q == own && near.iter().any(|n| p.ends_with(n))
            };
            solid = boolean_knowing(&solid, &wedge, op, &fits)?;
        }
        solid.only_blends_are_new(start, feature)?;
        if solid.lumps() > start.lumps() {
            let e = &self.edges[edges[0]];
            return refuse(
                "a blend cuts through the part",
                self.sample(e, e.range.0)?.p,
            );
        }
        Ok(solid)
    }

    /// How the names of the blends end that continue the one along an edge.
    fn goes_on_in(&self, edge: usize, edges: &[usize]) -> Result<Vec<String>> {
        let mut out = Vec::new();
        for v in self.edges[edge].ends.into_iter().flatten() {
            let way = |e: usize| -> Result<Option<P>> {
                let e = &self.edges[e];
                let Some(k) = e.ends.and_then(|w| w.iter().position(|w| *w == v)) else {
                    return Ok(None);
                };
                Ok(Some(self.sample(e, [e.range.0, e.range.1][k])?.tangent))
            };
            let own = way(edge)?.unwrap();
            for &e in edges.iter().filter(|e| **e != edge) {
                if way(e)?.is_some_and(|t| norm(&cross(&t, &own)) < SMOOTH) {
                    out.push(format!("({})/blend", self.edge_name(e)));
                }
            }
        }
        Ok(out)
    }

    /// The faces beside an edge: first the one to its left.
    fn faces_beside(&self, edge: usize) -> [usize; 2] {
        let mut faces = [usize::MAX; 2];
        for (i, f) in self.faces.iter().enumerate() {
            for c in f.loops.iter().flatten().filter(|c| c.edge == edge) {
                faces[!c.forward as usize] = i;
            }
        }
        faces
    }

    /// Check that cells left nothing behind but blends: no wall of a cell, and no wall
    /// of the part seen from its other side.
    fn only_blends_are_new(&self, old: &Solid, feature: &str) -> Result<()> {
        let start = format!("{feature}/");
        let lost = |f: &Face| {
            let e = &self.edges[f.loops[0][0].edge];
            refuse(NOT_YET, self.sample(e, 0.5 * (e.range.0 + e.range.1))?.p)
        };
        for f in &self.faces {
            let name = &self.surfaces[f.surface].name;
            if let Some(role) = name.strip_prefix(&start) {
                let before = |s: &SurfaceRecord| s.name == *name;
                if !role.ends_with(")/blend") && !old.surfaces.iter().any(before) {
                    return lost(f);
                }
                continue;
            }
            let shape = &self.surfaces[f.surface].shape;
            let e = &self.edges[f.loops[0][0].edge];
            let p = self.sample(e, 0.5 * (e.range.0 + e.range.1))?.p;
            let n = self.outward(f, &p);
            let near = 1e-7 * self.bounds.diagonal();
            // It faces as a face of the part on the same surface did.
            let same = |g: &&Face| {
                let s = &old.surfaces[g.surface];
                let q = s.shape.project(&p);
                s.shape.kind == shape.kind
                    && q.distance.abs() < near
                    && dot(&q.normal, &n) * g.sense > 0.9
            };
            if !old.faces.iter().any(|g| same(&g)) {
                return lost(f);
            }
        }
        Ok(())
    }
}
