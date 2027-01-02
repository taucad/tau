// Changed for Rev0, as README.md beside `src` says.
//! Rates to either side of a shape whose faces line up.
//!
//! Where faces of two solids lie on one surface, moving them apart leaves a thin
//! layer that belongs to the result or not, depending on which face gets ahead.
//! So growing and shrinking a dimension can give different rates, and neither
//! follows from the result alone. The solids it was made from do tell.
//!
//! Each surface on which faces meet is divided along every curve where one of
//! those solids changes. Within a part, the solids are half spaces stacked along
//! the normal, and their order while they move says which one bounds the result.
//! Its rate is then integrated over the part. Along each curve, area also changes
//! by the length that the faces around it gain or lose in the plane across it.
//!
//! Nothing here is probed by building the solid again. Anything that does not
//! add up is given up, and the rate stays withheld.

use crate::boolean::reach_out;
use crate::boolean::{
    add_point, contacts, crossed, lies_in, starting_on, starts, stretches, strikes, wedges,
    Carrier, Op, Ray,
};
use crate::curve::{Curve, Sample};
use crate::error::{Error, Result};
use crate::fit;
use crate::intersect::{intersect_where, Bound, Near};
use crate::measure::{gauss, strip, Row, Sums, OUTPUTS, PAIRS};
use crate::primitive::CURVE_TOL;
use crate::scalar::Var;
use crate::solid::{Edge, Kink, Place, Solid, SurfaceRecord, Tolerance};
use crate::surface::{u_rate, Placement, Surface};
use crate::touch::contact;
use crate::vec3::{add, along, cross, dist, dot, norm, scale, sub, unit, Bounds, P};
use std::collections::HashMap;
use std::f64::consts::TAU;
use std::rc::Rc;
use std::sync::{Arc, OnceLock};

mod meeting;
mod shifting;
mod sweep;

use sweep::{halving, start};

/// How a solid was made from solids whose own rates all exist.
#[derive(Clone, Debug)]
pub(crate) struct History {
    tree: Arc<Tree>,
    notes: Notes,
    /// Every surface and edge of the solids at the ends of the tree, once they are needed.
    table: OnceLock<Solid>,
}

/// What to look at again when faces part, or a further solid comes.
#[derive(Clone, Debug, Default)]
pub(crate) struct Notes {
    pub spots: Vec<Spot>,
    pub contacts: Vec<Contact>,
}

impl Notes {
    pub fn inherit(&mut self, s: &Solid) {
        if let Some(h) = &s.history {
            self.spots.extend(&h.notes.spots);
            self.contacts.extend(h.notes.contacts.iter().cloned());
        }
    }
}

#[derive(Debug)]
enum Tree {
    Leaf(Arc<Solid>),
    Node(Op, [Arc<Tree>; 2]),
}

/// A point where area may change at different rates.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Spot {
    pub at: P,
    /// Whether two surfaces may be tangent there. If they part, area can change
    /// faster than any rate.
    pub tangent: bool,
    /// Whether it stands for a curve through it along which surfaces cross.
    pub line: bool,
}

/// A point on a line where two surfaces touch and only one of them runs on, with
/// the parameters that part them.
#[derive(Clone, Debug)]
pub(crate) struct Contact {
    pub at: P,
    pub normal: P,
    pub kinks: Vec<Kink>,
}

impl History {
    pub fn joined(op: Op, a: &Solid, b: &Solid, notes: Notes) -> Self {
        let trees = [a, b].map(|s| match &s.history {
            Some(h) => h.tree.clone(),
            None => Arc::new(Tree::Leaf(Arc::new(s.clone()))),
        });
        History {
            tree: Arc::new(Tree::Node(op, trees)),
            notes,
            table: OnceLock::new(),
        }
    }

    pub fn placed(&self, m: &Placement) -> Self {
        let to = m.value();
        let mut notes = self.notes.clone();
        for s in &mut notes.spots {
            s.at = to.point(&s.at);
        }
        for c in &mut notes.contacts {
            c.at = to.point(&c.at);
            c.normal = to.turned(&c.normal);
        }
        History {
            tree: Arc::new(self.tree.placed(m)),
            notes,
            table: OnceLock::new(),
        }
    }

    /// Every surface and edge of the solids at the ends of the tree, and nothing else.
    fn table(&self) -> &Solid {
        self.table.get_or_init(|| {
            let mut leaves = Vec::new();
            self.tree.leaves(&mut leaves);
            let mut out = Solid {
                surfaces: vec![],
                vertices: vec![],
                edges: vec![],
                faces: vec![],
                bounds: Bounds::empty(),
                kinks: vec![],
                history: None,
                fit: fit::now(),
                near_misses: fit::missed(),
            };
            for s in leaves {
                let n = out.surfaces.len();
                out.surfaces.extend(s.surfaces.iter().cloned());
                out.edges.extend(s.edges.iter().map(|e| Edge {
                    on: e.on.map(|s| s + n),
                    between: e.between.map(|s| s + n),
                    ..e.clone()
                }));
                out.bounds = out.bounds.union(&s.bounds);
            }
            // Where that fails, faces that line up are told apart, or nothing is said.
            let tol = Tolerance::for_size(out.bounds.diagonal());
            let _ = reach_out(&mut out, tol);
            out
        })
    }
}

impl Tree {
    fn placed(&self, m: &Placement) -> Tree {
        match self {
            Tree::Leaf(s) => Tree::Leaf(Arc::new(s.placed(m))),
            Tree::Node(op, parts) => {
                let parts = parts.each_ref().map(|p| Arc::new(p.placed(m)));
                Tree::Node(*op, parts)
            }
        }
    }

    fn leaves<'a>(&'a self, out: &mut Vec<&'a Solid>) {
        match self {
            Tree::Leaf(s) => out.push(s),
            Tree::Node(_, parts) => parts.iter().for_each(|p| p.leaves(out)),
        }
    }

    /// Whether the result holds a point, from whether each leaf does.
    fn holds(&self, leaves: &mut impl Iterator<Item = bool>) -> bool {
        match self {
            Tree::Leaf(_) => leaves.next().unwrap(),
            Tree::Node(op, [a, b]) => {
                let (a, b) = (a.holds(leaves), b.holds(leaves));
                op.apply(a, b)
            }
        }
    }

    fn state(&self, leaves: &[bool]) -> bool {
        self.holds(&mut leaves.iter().copied())
    }

    /// What is left to ask once the state of some leaves is known.
    fn given(&self, leaves: &mut impl Iterator<Item = (usize, Option<bool>)>) -> Rest {
        match self {
            Tree::Leaf(_) => match leaves.next().unwrap() {
                (_, Some(state)) => Rest::Known(state),
                (leaf, None) => Rest::Leaf(leaf),
            },
            Tree::Node(op, [a, b]) => {
                let (a, b) = (a.given(leaves), b.given(leaves));
                let with = |x: &Rest, state: bool| match x {
                    Rest::Known(x) => *x,
                    _ => state,
                };
                let all = [(false, false), (false, true), (true, false), (true, true)];
                let all = all.map(|(x, y)| op.apply(with(&a, x), with(&b, y)));
                if all.iter().all(|x| *x == all[0]) {
                    Rest::Known(all[0])
                } else {
                    match (&a, &b) {
                        (_, Rest::Known(_)) => a,
                        (Rest::Known(_), _) if *op != Op::Difference => b,
                        _ => Rest::Node(*op, Box::new([a, b])),
                    }
                }
            }
        }
    }
}

/// A tree without the leaves whose state is known or does not matter.
enum Rest {
    Known(bool),
    Leaf(usize),
    Node(Op, Box<[Rest; 2]>),
}

impl Rest {
    fn state(&self, leaf: &dyn Fn(usize) -> bool) -> bool {
        match self {
            Rest::Known(state) => *state,
            Rest::Leaf(i) => leaf(*i),
            Rest::Node(op, parts) => op.apply(parts[0].state(leaf), parts[1].state(leaf)),
        }
    }

    fn leaves(&self, out: &mut Vec<usize>) {
        match self {
            Rest::Known(_) => {}
            Rest::Leaf(i) => out.push(*i),
            Rest::Node(_, parts) => parts.iter().for_each(|p| p.leaves(out)),
        }
    }
}

/// Where a leaf is beside a point of a shared surface.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Beside {
    Outside,
    Inside,
    /// It ends there with this surface, and lies on the side that the shared
    /// normal points away from, or on the other.
    Ends(usize, bool),
}

/// Faces that lie on one surface, in any of the leaves.
struct Sheet {
    /// The surfaces that coincide. The first stands for all.
    members: Vec<usize>,
    room: Bounds,
    /// For each way of moving, whether it parts them.
    parted: Vec<bool>,
}

/// Part of a curve on a sheet along which nothing changes.
struct Seam {
    edge: Edge,
    /// What lies to its left and right.
    beside: [usize; 2],
}

/// A sheet divided along its seams.
struct Mosaic {
    sheet: usize,
    /// The same surface with coordinates that suit the seams.
    chart: Surface,
    seams: Vec<Seam>,
    /// Stretches of `u` where `v` runs to its far end, or starts over, and the
    /// part of the sheet that holds that place.
    tops: Vec<((f64, f64), usize)>,
    /// Every combination of leaves that was found.
    kinds: Vec<Vec<Beside>>,
}

impl Mosaic {
    /// The index of a combination of leaves.
    fn kind(&mut self, kind: Vec<Beside>) -> usize {
        let known = self.kinds.iter().position(|k| *k == kind);
        known.unwrap_or_else(|| {
            self.kinds.push(kind);
            self.kinds.len() - 1
        })
    }
}

/// Which leaves come first along the normal. Those in one group stay together.
type Order = Vec<Vec<usize>>;

/// The faces that bound the result in a part of a sheet, and whether each has
/// material below it. More than were there before means that area jumps.
struct Layers {
    faces: Vec<(usize, bool)>,
    jumps: bool,
    /// Whether a face was there before.
    covered: bool,
}

/// A leaf seen in the plane across a curve, by the surfaces that bound it there.
struct Wedge {
    /// With the sign of each surface's normal that points out.
    faces: Vec<(usize, f64)>,
    rays: [Ray; 2],
    /// The surface that says where two faces pass into each other smoothly.
    turn: Option<usize>,
    /// Whether the leaf lies behind both surfaces, or behind any of them.
    all: bool,
}

/// A line in the plane across a curve, where a face of a leaf crosses it.
struct Line {
    leaf: usize,
    normal: [f64; 2],
    speeds: Vec<f64>,
}

/// The sine of the angle from one direction to another.
fn turn(a: &[f64; 2], b: &[f64; 2]) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}

/// Everything around a curve that shapes the result there.
struct Around {
    /// The leaves that have a say, and how the result follows from them.
    wedges: Vec<Wedge>,
    rest: Rest,
    /// Per way, whether tangent faces may part here without adding area at once.
    calm: Vec<bool>,
}

struct Work<'a> {
    tree: &'a Tree,
    leaves: Vec<&'a Solid>,
    /// Every surface and edge of the leaves, and nothing else.
    table: &'a Solid,
    /// Where each leaf's surfaces start in the table.
    first: Vec<usize>,
    /// Per surface, per surface parameter: its rate for each way of moving.
    drive: Vec<Vec<Vec<f64>>>,
    drift: Vec<f64>,
    /// The ways of moving the parameters.
    paths: Vec<Vec<f64>>,
    adrift: Placement,
    ways: usize,
    size: f64,
    tol: Tolerance,
}

const LOST: Error = Error::Inconsistent("faces that line up could not be told apart");

/// How far from a curve to look at what lies beside it, as a share of the size.
const BESIDE: f64 = 0.01;

/// Whether rates differ by more than rounding.
fn differ(a: f64, b: f64) -> bool {
    (a - b).abs() > 1e-9 * (1.0 + a.abs().max(b.abs()))
}

impl Solid {
    /// The rates of all quantities as the parameters start to move in each of
    /// these `ways`.
    pub(crate) fn rates_along(
        &self,
        sums: &Sums,
        ways: &[Vec<f64>],
    ) -> Option<Vec<[Option<f64>; OUTPUTS]>> {
        let history = self.history.as_ref()?;
        // The solid is made, so nothing in it is in doubt any more.
        let _drawn = fit::as_drawn();
        let mut out = vec![[None; OUTPUTS]; ways.len()];
        let mut mosaics = HashMap::new();
        // What fails where some faces part says nothing about ways that keep them
        // together, so ways are only worked out together if they part the same.
        let mut groups: HashMap<Vec<bool>, Vec<usize>> = HashMap::new();
        let sheets = Work::new(history, ways, &vec![0.0; ways.len()]);
        let sheets = sheets.sheets().ok()?;
        for k in 0..ways.len() {
            let parted = sheets.iter().map(|s| s.parted[k]).collect();
            groups.entry(parted).or_default().push(k);
        }
        for group in groups.values() {
            // Each once more with the whole part adrift, which must not matter.
            let n = group.len();
            let ways: Vec<_> = (group.iter().chain(group))
                .map(|&k| ways[k].clone())
                .collect();
            let drift: Vec<f64> = (0..2 * n).map(|k| (k >= n) as u8 as f64).collect();
            let work = Work::new(history, &ways, &drift);
            let Ok(rates) = work.solve(self, history, sums, &ways, &mut mosaics) else {
                continue;
            };
            for (i, &k) in group.iter().enumerate() {
                let (still, adrift) = (&rates[i], &rates[n + i]);
                let same = |o: usize, unit: f64| match (still[o], adrift[o]) {
                    (Some(a), Some(b)) => (a - b).abs() < 1e-7 * (unit + a.abs()),
                    _ => false,
                };
                if same(0, work.size.powi(2)) {
                    out[k] = *still;
                    out[k][1] = still[1].filter(|_| same(1, work.size));
                }
            }
        }
        Some(out)
    }
}

impl<'a> Work<'a> {
    /// `drift` says for each way how fast everything also moves as one.
    fn new(history: &'a History, ways: &[Vec<f64>], drift: &[f64]) -> Self {
        let mut leaves = Vec::new();
        history.tree.leaves(&mut leaves);
        let mut first = vec![0];
        for s in &leaves {
            first.push(first[first.len() - 1] + s.surfaces.len());
        }
        first.pop();
        let table = history.table();
        let size = table.bounds.diagonal();
        let count = leaves.iter().map(|s| s.parameters()).max().unwrap_or(0);
        let adrift = drifting(&table.bounds.center(), size, count);
        let drives = |s: &SurfaceRecord| drive(s, ways, drift, &adrift);
        let drive = table.surfaces.iter().map(drives).collect();
        Work {
            tree: &history.tree,
            leaves,
            table,
            first,
            drive,
            drift: drift.to_vec(),
            paths: ways.to_vec(),
            adrift,
            ways: ways.len(),
            size,
            tol: Tolerance::for_size(size),
        }
    }

    fn driven(&self, s: &SurfaceRecord, ways: &[Vec<f64>]) -> Vec<Vec<f64>> {
        drive(s, ways, &self.drift, &self.adrift)
    }

    fn shape(&self, s: usize) -> &Surface {
        &self.table.surfaces[s].shape
    }

    /// The normal of a surface beside `p`, and its speed along it for each way.
    fn speed(&self, s: usize, p: &P) -> (P, Vec<f64>) {
        let shape = self.shape(s);
        let q = shape.project(p);
        let mut out = vec![0.0; self.ways];
        shape.position_rates(q.u, q.v, |param, dp| {
            let w = dot(&q.normal, &dp);
            let rates = &self.drive[s][param];
            rates.iter().zip(&mut out).for_each(|(d, o)| *o += w * d);
        });
        (q.normal, out)
    }

    fn solve(
        &self,
        whole: &Solid,
        history: &History,
        sums: &Sums,
        ways: &[Vec<f64>],
        made: &mut HashMap<usize, Option<Rc<Mosaic>>>,
    ) -> Result<Vec<[Option<f64>; OUTPUTS]>> {
        // Whether volume, and area, can be told for each way.
        let mut known = vec![[true; 2]; self.ways];
        for k in self.leaves.iter().flat_map(|s| &s.kinks) {
            for (known, way) in known.iter_mut().zip(ways) {
                if way.get(k.parameter).is_some_and(|w| *w != 0.0) {
                    *known = [known[0] && !k.volume, false];
                }
            }
        }
        let sheets = self.sheets()?;
        // Faces that were taken for one when the solid was made have to be here too.
        let named = |name: &String, s: &Sheet| {
            let mut names = s.members.iter().map(|&m| &self.table.surfaces[m].name);
            names.any(|n| n == name)
        };
        for k in whole.kinks.iter().filter(|k| k.volume) {
            let one = |s: &Sheet| k.between.iter().all(|name| named(name, s));
            if sheets.iter().any(one) {
                continue;
            }
            for (known, way) in known.iter_mut().zip(ways) {
                if way.get(k.parameter).is_some_and(|w| *w != 0.0) {
                    *known = [false; 2];
                }
            }
        }
        let parted = |s: &Sheet| s.parted.iter().any(|p| *p);
        let mut open: Vec<bool> = sheets.iter().map(parted).collect();
        let mut gains = vec![[0.0; OUTPUTS]; self.ways];
        self.look_at_spots(history, &sheets, &mut open, &mut gains, &mut known)?;
        let mut mosaics = Vec::new();
        let on: Vec<Option<usize>> = (0..whole.surfaces.len())
            .map(|s| self.sheet_of(&sheets, &probes(whole, s)?))
            .collect::<Result<_>>()?;
        for (i, _) in open.iter().enumerate().filter(|x| *x.1) {
            let area = whole.faces.iter().zip(&sums.areas);
            let area = area.filter(|(f, _)| on[f.surface] == Some(i));
            let make = || self.mosaic(&sheets, i, area.map(|x| x.1).sum()).ok();
            match made.entry(i).or_insert_with(|| make().map(Rc::new)) {
                Some(m) => mosaics.push(m.clone()),
                None => {
                    for (known, parted) in known.iter_mut().zip(&sheets[i].parted) {
                        *known = [known[0] && !parted, false];
                    }
                }
            }
        }
        // What the result's own faces say, where nothing parts.
        let solved = |s: usize| mosaics.iter().any(|m| m.sheet == s);
        let driven = whole.surfaces.iter().map(|s| self.driven(s, ways));
        let driven: Vec<Vec<Vec<f64>>> = driven.collect();
        for (i, driven) in driven.iter().enumerate() {
            if on[i].is_some_and(solved) {
                continue;
            }
            for (row, rates) in sums.adjoint[i].iter().zip(driven) {
                for (g, rate) in gains.iter_mut().zip(rates) {
                    (0..OUTPUTS).for_each(|o| g[o] += rate * row[o]);
                }
            }
        }
        for (e, slides) in whole.edges.iter().zip(&sums.slides) {
            let (mut kept, mut covered) = (true, false);
            for m in &mosaics {
                if self.runs_on(whole, e, &sheets[m.sheet])? {
                    kept = false;
                    let p = whole.sample(e, 0.5 * (e.range.0 + e.range.1))?.p;
                    covered |= self.covers(m, &p)?;
                }
            }
            let crowded = match (kept, covered) {
                (true, _) => self.crowded(whole, e, &on, &sheets)?,
                (_, true) => 0.0,
                // Another face touches a sheet here, and nothing on the sheet changes.
                _ => 1.0,
            };
            if crowded > 0.0 {
                // More faces than the edge's own may trim it once they move.
                let middle = whole.sample(e, 0.5 * (e.range.0 + e.range.1))?;
                let sum = self.around(&middle, &sheets).and_then(|around| {
                    let mut grow = |x: &Sample| match crowded {
                        1.0 => self.lengthening(&around, x),
                        // They leave it on the way.
                        _ => match self.around(x, &sheets) {
                            Ok(around) => self.lengthening(&around, x),
                            Err(_) => vec![f64::NAN; self.ways],
                        },
                    };
                    self.along(whole, e, &mut grow)
                });
                match sum {
                    Ok(sum) => {
                        for ((g, known), sum) in gains.iter_mut().zip(&mut known).zip(sum) {
                            g[1] += sum;
                            known[1] &= sum.is_finite();
                        }
                    }
                    Err(_) => known.iter_mut().for_each(|k| k[1] = false),
                }
                continue;
            }
            for (s, slide) in e.on.iter().zip(slides).filter(|_| kept) {
                for (w, rates) in slide.iter().zip(&driven[*s]) {
                    gains.iter_mut().zip(rates).for_each(|(g, r)| g[1] += r * w);
                }
            }
        }
        for (i, m) in mosaics.iter().enumerate() {
            self.sweep(m, &sums.center, &mut gains, &mut known)?;
            self.slide(&mosaics[..i], m, &sheets, &mut gains, &mut known)?;
        }
        let rows = gains.iter().zip(&known).map(|(g, known)| {
            let rates = sums.about_middle(g);
            let sure = |o: usize| known[(o == 1) as usize];
            std::array::from_fn(|o| (sure(o) && rates[o].is_finite()).then_some(rates[o]))
        });
        Ok(rows.collect())
    }

    /// The share of an edge of the result along which a leaf has a face that
    /// lies on neither of the edge's own two sheets.
    fn crowded(
        &self,
        whole: &Solid,
        e: &Edge,
        on: &[Option<usize>],
        sheets: &[Sheet],
    ) -> Result<f64> {
        const LOOKS: usize = 16;
        let own = e.between.map(|s| on[s]);
        let mut held = [false; LOOKS];
        for (k, held) in held.iter_mut().enumerate() {
            let k = (k as f64 + 0.43) / LOOKS as f64;
            let p = whole.sample(e, e.range.0 + k * (e.range.1 - e.range.0))?.p;
            for (leaf, first) in self.leaves.iter().zip(&self.first) {
                for (i, f) in leaf.faces.iter().enumerate() {
                    let s = first + f.surface;
                    let home = || sheets.iter().position(|x| x.members.contains(&s));
                    *held |= f.bounds.touches_ball(&p, self.tol.clear)
                        && self.shape(s).project(&p).distance.abs() <= self.tol.on
                        && !own.contains(&home())
                        && leaf.place_on_face(i, &p, self.tol)? != Place::Outside;
                }
            }
        }
        Ok(held.iter().filter(|h| **h).count() as f64 / LOOKS as f64)
    }

    /// Whether an edge of a solid runs along a sheet.
    fn runs_on(&self, s: &Solid, e: &Edge, sheet: &Sheet) -> Result<bool> {
        let shape = self.shape(sheet.members[0]);
        for k in [0.5, 0.12, 0.83] {
            let p = s.sample(e, e.range.0 + k * (e.range.1 - e.range.0))?.p;
            if shape.project(&p).distance.abs() > self.tol.on {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// The sheet that holds all these points, with their normals.
    fn sheet_of(&self, sheets: &[Sheet], points: &[(P, P)]) -> Result<Option<usize>> {
        let holds = |s: &Sheet| self.agrees(s.members[0], points);
        Ok((sheets.iter().position(holds)).filter(|_| !points.is_empty()))
    }

    fn agrees(&self, s: usize, points: &[(P, P)]) -> bool {
        points.iter().all(|(p, n)| {
            let q = self.shape(s).project(p);
            q.distance.abs() <= self.tol.on && dot(&q.normal, n).abs() > 1.0 - fit::turned()
        })
    }

    /// Group the surfaces of all leaves' faces by where they lie.
    fn sheets(&self) -> Result<Vec<Sheet>> {
        let mut out: Vec<Sheet> = Vec::new();
        for (leaf, first) in self.leaves.iter().zip(&self.first) {
            for i in 0..leaf.surfaces.len() {
                let points = probes(leaf, i)?;
                if points.is_empty() {
                    continue;
                }
                let mut room = Bounds::empty();
                for f in leaf.faces.iter().filter(|f| f.surface == i) {
                    room = room.union(&f.bounds);
                }
                let Some(k) = self.sheet_of(&out, &points)? else {
                    out.push(Sheet {
                        members: vec![first + i],
                        room,
                        parted: vec![false; self.ways],
                    });
                    continue;
                };
                let sheet = &mut out[k];
                for (p, _) in &points {
                    let (n, a) = self.speed(sheet.members[0], p);
                    let (m, b) = self.speed(first + i, p);
                    let flip = dot(&n, &m).signum();
                    for (x, (a, b)) in sheet.parted.iter_mut().zip(a.iter().zip(&b)) {
                        *x |= differ(*a, flip * b);
                    }
                }
                sheet.members.push(first + i);
                sheet.room = sheet.room.union(&room);
            }
        }
        Ok(out)
    }

    /// Find the sheets through curves where area may change at two rates, the area
    /// gained around points where faces touch, and the ways for which area changes
    /// at no rate.
    fn look_at_spots(
        &self,
        history: &History,
        sheets: &[Sheet],
        open: &mut [bool],
        gains: &mut [Row],
        known: &mut [[bool; 2]],
    ) -> Result<()> {
        let mut seen: Vec<Spot> = Vec::new();
        let mut lines = Vec::new();
        for spot in &history.notes.spots {
            let p = &spot.at;
            let same = |s: &Spot| {
                dist(&s.at, p) <= self.tol.on && (s.tangent, s.line) == (spot.tangent, spot.line)
            };
            if seen.iter().any(same) {
                continue;
            }
            seen.push(*spot);
            // The faces there, unless a solid farther up covers the place.
            let mut faces = Vec::new();
            let mut fixed = Vec::new();
            for (leaf, first) in self.leaves.iter().zip(&self.first) {
                match leaf.locate(p, self.tol)? {
                    Place::Inside => fixed.push(Some(true)),
                    Place::Outside => fixed.push(Some(false)),
                    _ => {
                        fixed.push(None);
                        for (i, f) in leaf.faces.iter().enumerate() {
                            let near = leaf.surfaces[f.surface].shape.project(p).distance.abs();
                            if near <= self.tol.on
                                && leaf.place_on_face(i, p, self.tol)? != Place::Outside
                            {
                                faces.push(first + f.surface);
                            }
                        }
                    }
                }
            }
            if !self.matters(&fixed) {
                continue;
            }
            if spot.tangent {
                let mut grown = self.parting(sheets, p);
                if let (false, Ok(grown)) = (spot.line, &mut grown) {
                    let more = self.shift(sheets, p, &mut lines);
                    let more = more.unwrap_or_else(|_| vec![f64::NAN; self.ways]);
                    grown.iter_mut().zip(more).for_each(|(g, m)| *g += m);
                }
                for (k, (known, gain)) in known.iter_mut().zip(gains.iter_mut()).enumerate() {
                    // Along a curve there is either none of it or no end to it.
                    let gained = grown.as_ref().map_or(f64::NAN, |g| g[k]);
                    let gained = if spot.line && gained != 0.0 {
                        f64::NAN
                    } else {
                        gained
                    };
                    known[1] &= gained.is_finite();
                    gain[1] += if gained.is_finite() { gained } else { 0.0 };
                }
            }
            let home = |s: &usize| sheets.iter().position(|x| x.members.contains(s));
            let homes: Vec<usize> = faces.iter().filter_map(home).collect();
            if spot.line && !homes.iter().any(|h| open[*h]) {
                match homes.first() {
                    Some(h) => open[*h] = true,
                    None => known.iter_mut().for_each(|k| k[1] = false),
                }
            }
        }
        Ok(())
    }

    /// Whether the leaves without a fixed state can change the result.
    fn matters(&self, fixed: &[Option<bool>]) -> bool {
        let free: Vec<usize> = (0..fixed.len()).filter(|&i| fixed[i].is_none()).collect();
        if free.len() > 12 {
            return true;
        }
        let place = |i: usize| free.iter().position(|&f| f == i).unwrap_or(0);
        let mut leaves = fixed.iter().enumerate().map(|(i, f)| (place(i), *f));
        let rest = self.tree.given(&mut leaves);
        let state = |bits: usize| rest.state(&|k| bits >> k & 1 == 1);
        (1..1usize << free.len()).any(|bits| state(bits) != state(0))
    }

    /// Divide a sheet along every curve where a leaf changes. `area` is what the
    /// result's faces cover of it.
    fn mosaic(&self, sheets: &[Sheet], id: usize, area: f64) -> Result<Mosaic> {
        let sheet = &sheets[id];
        let rep = sheet.members[0];
        let (mut carriers, mut points) = self.curves(sheet)?;
        self.cross(sheet, &carriers, &mut points)?;
        for c in &mut carriers {
            self.mark(c, &points)?;
        }
        let mut out = Mosaic {
            sheet: id,
            chart: self.shape(rep).clone(),
            seams: vec![],
            tops: vec![],
            kinds: vec![],
        };
        for c in &carriers {
            'next: for s in stretches(c, self.tol) {
                let edge = Edge {
                    on: c.on,
                    between: c.on,
                    curve: c.curve.clone(),
                    range: s.range,
                    ends: None,
                };
                let at = |k: f64| {
                    let t = s.range.0 + k * (s.range.1 - s.range.0);
                    self.table.sample(&edge, t)
                };
                let ends = match s.ends {
                    [Some(a), Some(b)] => Some([a, b]),
                    _ => None,
                };
                if ends.is_none() && (s.ends != [None; 2] || !c.curve.closed) {
                    // The curve runs on past its faces. If anything changes there,
                    // another curve in the same place says so.
                    continue;
                }
                for other in &out.seams {
                    let same = match (other.edge.ends, ends) {
                        (Some([a, b]), Some([c, d])) => (a, b) == (c, d) || (a, b) == (d, c),
                        (None, None) => true,
                        _ => false,
                    };
                    let mut covers = same;
                    for k in [0.5, 0.37, 0.71] {
                        let near = || (self.table).nearest_on(&other.edge, &at(k)?.p, self.tol.on);
                        covers = covers && near()?.is_some();
                    }
                    if covers {
                        continue 'next;
                    }
                }
                let mut beside = None;
                for k in [0.5, 0.21, 0.83] {
                    let x = at(k)?;
                    let two = self.beside(sheets, id, &carriers, &x, s.range.1 - s.range.0)?;
                    if *beside.get_or_insert(two.clone()) != two {
                        return Err(LOST);
                    }
                }
                let [a, b] = beside.unwrap();
                let beside = [a, b].map(|kind| out.kind(kind));
                out.seams.push(Seam {
                    edge: Edge { ends, ..edge },
                    beside,
                });
            }
        }
        self.lay_out(sheet, &mut out)?;
        self.balanced(&out, area)?;
        Ok(out)
    }

    /// Choose coordinates that start and end clear of the seams, and find what lies
    /// there.
    fn lay_out(&self, sheet: &Sheet, m: &mut Mosaic) -> Result<()> {
        let shape = m.chart.clone();
        let (_, Some(top)) = start(&shape) else {
            return Ok(());
        };
        let mut along: Vec<Sample> = Vec::new();
        for s in m.seams.iter().filter(|s| s.beside[0] != s.beside[1]) {
            for w in Solid::spans(&s.edge).windows(2) {
                for k in 0..6 {
                    let t = w[0] + (w[1] - w[0]) * k as f64 / 5.0;
                    along.push(self.table.sample(&s.edge, t)?);
                }
            }
        }
        m.chart = shape.clear_of(&along);
        let at_top = |m: &mut Mosaic, u: f64, v: f64| -> Result<usize> {
            let p = m.chart.point(u, v);
            let kind = self.kind_at(sheet, &p, &m.chart.project(&p).normal, self.tol)?;
            Ok(m.kind(kind))
        };
        if !shape.is_tube() {
            let kind = at_top(m, 0.0, top - 1e-3)?;
            m.tops.push(((0.2345, 0.2345 + TAU), kind));
            return Ok(());
        }
        // Where seams cross the line at which `v` starts over.
        let mut stops = Vec::new();
        for s in m.seams.iter().filter(|s| s.beside[0] != s.beside[1]) {
            let spans = self.table.spans_on(&s.edge, &m.chart)?;
            let count = spans.len() - 1;
            let step = |i: usize| 1e-6 * (spans[i + 1] - spans[i]);
            for i in 0..count {
                let before = match (i, s.edge.ends) {
                    (0, Some(_)) => continue,
                    (0, None) => spans[count] - step(count - 1),
                    _ => spans[i] - step(i - 1),
                };
                let place = |t: f64| -> Result<_> {
                    Ok(m.chart.project(&self.table.sample(&s.edge, t)?.p))
                };
                let (a, b) = (place(before)?, place(spans[i] + step(i))?);
                if (a.v - b.v).abs() > 0.5 * TAU {
                    stops.push(a.u + 0.5 * m.chart.u_delta(a.u, b.u));
                }
            }
        }
        stops.sort_by(f64::total_cmp);
        match (stops.first().copied(), m.chart.period()) {
            (Some(first), Some(period)) => stops.push(first + period),
            (None, Some(period)) => stops.extend([0.0, period].map(|u| u + 0.2345)),
            // Nothing lies beyond the ends of a thread.
            _ => {}
        }
        for w in stops.windows(2).filter(|w| w[1] > w[0]) {
            let kind = at_top(m, 0.5 * (w[0] + w[1]), m.chart.cut)?;
            m.tops.push(((w[0], w[1]), kind));
        }
        Ok(())
    }

    /// The curves on a sheet along which leaves change, and their known corners.
    fn curves(&self, sheet: &Sheet) -> Result<(Vec<Carrier>, Vec<P>)> {
        let rep = sheet.members[0];
        let shape = self.shape(rep);
        // `beside` looks this far past the faces.
        let pad = 2.0 * BESIDE * self.size;
        let wide = Bounds {
            lo: sheet.room.lo.map(|x| x - pad),
            hi: sheet.room.hi.map(|x| x + pad),
        };
        let mut carriers = Vec::new();
        let mut points = Vec::new();
        let carrier = |on: [usize; 2], curve, range| Carrier {
            between: None,
            on,
            curve,
            range,
            section: None,
            touching: false,
            marks: vec![],
        };
        for v in self.leaves.iter().flat_map(|s| &s.vertices) {
            if shape.project(&v.p).distance.abs() <= self.tol.on
                && sheet.room.touches_ball(&v.p, pad)
            {
                add_point(&mut points, v.p, self.tol)?;
            }
        }
        for e in &self.table.edges {
            let [a, b] = e.on.map(|s| self.shape(s));
            let curve = &e.curve;
            let path = Bound::new(curve, a, b);
            let bounds = curve.bounds(e.range);
            if bounds.overlap(&wide, self.tol.clear).is_none() {
                continue;
            }
            if lies_in(&path, e.range, shape, self.tol)? {
                carriers.push(carrier(e.on, e.curve.clone(), e.range));
                continue;
            }
            let mut known = points.clone();
            let room = &wide;
            let all = |_: &P| Ok(true);
            for p in strikes(&path, e, shape, room, &mut known, self.size, self.tol, &all)? {
                add_point(&mut points, p, self.tol)?;
            }
        }
        let empty = Solid {
            edges: vec![],
            ..self.table.clone()
        };
        let mut input = [self.table.clone(), empty];
        let along = starting_on(self.shape(rep), &starts(&input), self.tol);
        // Lines along which a face touches the sheet, where there is no edge.
        let mut lines: Vec<([usize; 2], Edge)> = Vec::new();
        for (leaf, first) in self.leaves.iter().zip(&self.first) {
            for (i, f) in leaf.faces.iter().enumerate() {
                let on = [rep, first + f.surface];
                let room = f.bounds.overlap(&sheet.room, pad);
                let Some(room) = room.filter(|_| !sheet.members.contains(&on[1])) else {
                    continue;
                };
                let (tol, size) = (CURVE_TOL * self.size, self.size);
                let reach = wide.union(&room);
                let other = self.shape(on[1]);
                let (found, met) = loop {
                    let seams = contacts(&input, &along, &lines, on, size, self.tol)?;
                    let matters = |c: &P, r: f64, sure: bool| {
                        for s in &seams {
                            let near = || input[0].nearest_on(&s.edge, c, s.reach - r);
                            if r < 0.5 * s.reach && near()?.is_some() {
                                return Ok(Near::Known);
                            }
                        }
                        let level = (0.002 * size / r).log2();
                        let more = !sure && (level < 0.0 || level.rem_euclid(3.0) >= 1.0)
                            || leaf.reaches(i, c, r)?;
                        Ok(if more { Near::More } else { Near::Nothing })
                    };
                    let known = crossed(&seams);
                    match intersect_where(shape, other, &room, size, tol, known, matters) {
                        Err(Error::Tangent { at }) if lines.len() < 100 => {
                            let (wall, curve) =
                                contact(shape, other, &at, &reach, size, tol).ok_or(LOST)?;
                            let near = |e: &Edge| e.curve.nearest(shape, &wall, &at, 1e-3 * size);
                            for (_, e) in lines.iter().filter(|l| l.0 == on) {
                                if near(e)?.is_some() {
                                    return Err(Error::Tangent { at });
                                }
                            }
                            let edge = Edge {
                                on: [rep, input[0].surfaces.len()],
                                between: on,
                                range: (0.0, curve.length()),
                                curve: Arc::new(curve),
                                ends: None,
                            };
                            // Only its shape is used.
                            input[0].surfaces.push(SurfaceRecord {
                                shape: wall,
                                ..self.table.surfaces[rep].clone()
                            });
                            lines.push((on, edge));
                        }
                        traced => break traced?,
                    }
                };
                for c in found {
                    let range = (0.0, c.length());
                    carriers.push(carrier(on, Arc::new(c), range));
                }
                for m in met.iter().filter(|m| !m.arms.is_empty()) {
                    add_point(&mut points, m.p, self.tol)?;
                }
            }
        }
        Ok((carriers, points))
    }

    /// Add the points where the curves on a sheet cross.
    fn cross(&self, sheet: &Sheet, carriers: &[Carrier], points: &mut Vec<P>) -> Result<()> {
        let boxes: Vec<Bounds> = carriers.iter().map(|c| around(c, self.tol.clear)).collect();
        for (i, c) in carriers.iter().enumerate() {
            let [a, b] = c.on.map(|s| self.shape(s));
            let curve = &c.curve;
            let path = Bound::new(curve, a, b);
            let whole = curve.closed && c.range.1 - c.range.0 >= curve.length() * (1.0 - 1e-12);
            let edge = Edge {
                on: c.on,
                between: c.on,
                curve: c.curve.clone(),
                range: c.range,
                // Only whether there are ends matters here.
                ends: (!whole).then_some([0, 0]),
            };
            let mut done: Vec<(usize, Bounds)> = Vec::new();
            for (j, d) in carriers.iter().enumerate().filter(|x| x.0 != i) {
                let Some(room) = boxes[i].overlap(&boxes[j], self.tol.clear) else {
                    continue;
                };
                for s in d.on.into_iter().filter(|s| !sheet.members.contains(s)) {
                    let covers = |b: &Bounds| b.contains(&room.lo) && b.contains(&room.hi);
                    if c.on.contains(&s) || done.iter().any(|x| x.0 == s && covers(&x.1)) {
                        continue;
                    }
                    done.push((s, room));
                    let other = self.shape(s);
                    if lies_in(&path, c.range, other, self.tol)? {
                        continue;
                    }
                    let mut known = points.clone();
                    let holds = |p: &P| {
                        let at = Edge {
                            on: d.on,
                            between: d.on,
                            curve: d.curve.clone(),
                            range: d.range,
                            ends: None,
                        };
                        Ok(self.table.nearest_on(&at, p, self.tol.clear)?.is_some())
                    };
                    let (size, tol) = (self.size, self.tol);
                    for p in strikes(&path, &edge, other, &room, &mut known, size, tol, &holds)? {
                        add_point(points, p, self.tol)?;
                    }
                }
            }
        }
        Ok(())
    }

    /// Find the points that lie on a curve.
    fn mark(&self, c: &mut Carrier, points: &[P]) -> Result<()> {
        let edge = Edge {
            on: c.on,
            between: c.on,
            curve: c.curve.clone(),
            range: c.range,
            ends: None,
        };
        for (i, p) in points.iter().enumerate() {
            let Some((t, _)) = self.table.nearest_on(&edge, p, self.tol.on)? else {
                continue;
            };
            c.marks.push((t, i));
            // A curve can come back to the point where it starts.
            for end in [c.range.0, c.range.1] {
                let far = (end - t).abs() > self.tol.clear && !c.curve.closed;
                if far && dist(&self.table.sample(&edge, end)?.p, p) <= self.tol.on {
                    c.marks.push((end, i));
                }
            }
        }
        c.marks.sort_by(|a, b| a.0.total_cmp(&b.0));
        Ok(())
    }

    /// What every leaf does to the left and right of a curve on a sheet.
    fn beside(
        &self,
        sheets: &[Sheet],
        id: usize,
        carriers: &[Carrier],
        x: &Sample,
        length: f64,
    ) -> Result<[Vec<Beside>; 2]> {
        let sheet = &sheets[id];
        let shape = self.shape(sheet.members[0]);
        // Stay closer than any other curve.
        let mut step = (BESIDE * self.size).min(0.1 * length);
        for c in carriers {
            let edge = Edge {
                on: c.on,
                between: c.on,
                curve: c.curve.clone(),
                range: c.range,
                ends: None,
            };
            if let Some((_, d)) = self.table.nearest_on(&edge, &x.p, 1.5 * step)? {
                if d > self.tol.on {
                    step = step.min(0.5 * d);
                }
            }
        }
        if step < 1e-3 * self.tol.on {
            return Err(LOST);
        }
        // Nothing is closer than the step, so less than that has to be clear.
        let tol = Tolerance {
            clear: self.tol.clear.min(0.1 * step),
            on: self.tol.on.min(0.05 * step),
        };
        let n = shape.project(&x.p).normal;
        let left = cross(&n, &x.tangent);
        let look = |way: f64| -> Result<Vec<Beside>> {
            let q = along(&x.p, way * step, &left);
            let foot = shape.project(&q);
            let q = along(&q, -foot.distance, &foot.normal);
            self.kind_at(sheet, &q, &foot.normal, tol)
        };
        Ok([look(1.0)?, look(-1.0)?])
    }

    /// What every leaf does at a point inside a part of a sheet.
    fn kind_at(&self, sheet: &Sheet, q: &P, normal: &P, tol: Tolerance) -> Result<Vec<Beside>> {
        let mut out = Vec::new();
        for (leaf, first) in self.leaves.iter().zip(&self.first) {
            // With a finer tolerance, a face of the sheet may no longer count as on it.
            let mut own = (0..leaf.surfaces.len()).map(|s| first + s);
            let off = |s: usize| self.shape(s).project(q).distance.abs();
            if own.any(|s| sheet.members.contains(&s) && off(s) > tol.on && off(s) <= self.tol.on) {
                return Err(LOST);
            }
            out.push(match leaf.locate(q, tol)? {
                Place::Inside => Beside::Inside,
                Place::Outside => Beside::Outside,
                Place::Face(i) if sheet.members.contains(&(first + leaf.faces[i].surface)) => {
                    let up = dot(&leaf.outward(&leaf.faces[i], q), normal) > 0.0;
                    Beside::Ends(first + leaf.faces[i].surface, up)
                }
                _ => return Err(LOST),
            });
        }
        Ok(out)
    }

    /// The faces of the result in a part of a sheet with this order.
    fn layers(&self, kind: &[Beside], order: &[Vec<usize>]) -> Layers {
        let mut leaves: Vec<bool> = kind
            .iter()
            .map(|b| matches!(b, Beside::Inside | Beside::Ends(_, true)))
            .collect();
        let below = self.tree.state(&leaves);
        let mut last = below;
        let mut faces = Vec::new();
        for group in order {
            for &i in group {
                leaves[i] = !leaves[i];
            }
            let now = self.tree.state(&leaves);
            if let (true, Some(Beside::Ends(s, _))) = (now != last, group.first().map(|&i| kind[i]))
            {
                faces.push((s, last));
            }
            last = now;
        }
        let covered = below != last;
        Layers {
            jumps: faces.len() > covered as usize,
            faces,
            covered,
        }
    }

    /// Check that the seams enclose every part, and that the result's own faces
    /// are where they say.
    fn balanced(&self, m: &Mosaic, area: f64) -> Result<()> {
        let shape = &m.chart;
        let (base, top) = start(shape);
        let covered: Vec<bool> = (m.kinds.iter())
            .map(|kind| {
                let all: Order = vec![(0..kind.len())
                    .filter(|&i| matches!(kind[i], Beside::Ends(..)))
                    .collect()];
                self.layers(kind, &all).covered
            })
            .collect();
        let mut ends: HashMap<(usize, usize), i32> = HashMap::new();
        let mut turns = vec![0.0; m.kinds.len()];
        let mut found = 0.0;
        for s in &m.seams {
            for (kind, way) in [(s.beside[0], 1), (s.beside[1], -1)] {
                if let Some([a, b]) = s.edge.ends {
                    *ends.entry((kind, a)).or_default() -= way;
                    *ends.entry((kind, b)).or_default() += way;
                }
            }
            if s.beside[0] == s.beside[1] {
                continue;
            }
            self.walk(shape, &s.edge, &mut |_, q, du| {
                turns[s.beside[0]] += du;
                turns[s.beside[1]] -= du;
                let mut flat = 0.0;
                down(shape, q[0], (base, q[1]), &mut |n, w| flat += w * norm(n));
                for (kind, way) in [(s.beside[0], 1.0), (s.beside[1], -1.0)] {
                    if covered[kind] {
                        found -= way * du * flat;
                    }
                }
                Ok(())
            })?;
        }
        for (range, _) in m.tops.iter().filter(|t| covered[t.1]) {
            let rule = gauss(24);
            let wide = rule.iter().map(|(x, w)| {
                let u = 0.5 * (range.0 + range.1) + 0.5 * (range.1 - range.0) * x;
                let mut flat = 0.0;
                let reach = (base, top.unwrap_or(base));
                down(shape, u, reach, &mut |n, w| flat += w * norm(n));
                0.5 * (range.1 - range.0) * w * flat
            });
            found += wide.sum::<f64>();
        }
        let counts = |kind: usize| {
            let ends = |b: &Beside| matches!(b, Beside::Ends(..));
            m.kinds[kind].iter().any(ends)
        };
        let shut = ends.iter().all(|((kind, _), n)| *n == 0 || !counts(*kind));
        // A part that goes all the way round has two ends, or runs to a point.
        let free = shape.period().is_none() || top.is_some() || shape.tip().is_some();
        let round = |k: usize| free || turns[k].abs() < 1e-6;
        let shut = shut && (0..turns.len()).all(|k| round(k) || !counts(k));
        if !shut || (found - area).abs() > 1e-8 * (self.size * self.size + area) {
            return Err(LOST);
        }
        Ok(())
    }

    /// Visit Gauss points along a seam with the sheet's coordinates there and
    /// the step in `u`.
    #[allow(clippy::type_complexity)]
    fn walk(
        &self,
        shape: &Surface,
        e: &Edge,
        visit: &mut dyn FnMut(&Sample, [f64; 2], f64) -> Result<()>,
    ) -> Result<()> {
        for w in self.table.spans_on(e, shape)?.windows(2) {
            let (mid, half) = (0.5 * (w[0] + w[1]), 0.5 * (w[1] - w[0]));
            for (x, wx) in gauss(8) {
                let at = self.table.sample(e, mid + half * x)?;
                let q = shape.project(&at.p);
                let (su, sv) = shape.tangents(q.u, q.v);
                let du = wx * half * at.speed * u_rate(&su, &sv, &at.tangent);
                visit(&at, [q.u, q.v], du)?;
            }
        }
        Ok(())
    }

    /// Whether a point lies on a seam.
    fn covers(&self, m: &Mosaic, p: &P) -> Result<bool> {
        for s in &m.seams {
            if self.table.nearest_on(&s.edge, p, self.tol.on)?.is_some() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Add the area that faces gain or lose around the seams of a sheet, apart
    /// from seams that lie on the sheets before it.
    fn slide(
        &self,
        before: &[Rc<Mosaic>],
        m: &Mosaic,
        sheets: &[Sheet],
        gains: &mut [Row],
        known: &mut [[bool; 2]],
    ) -> Result<()> {
        'seams: for s in &m.seams {
            let e = &s.edge;
            let at = |k: f64| {
                self.table
                    .sample(e, e.range.0 + k * (e.range.1 - e.range.0))
            };
            for b in before {
                let mut held = 0;
                for k in [0.5, 0.07, 0.26, 0.71, 0.94] {
                    held += self.covers(b, &at(k)?.p)? as usize;
                }
                match held {
                    0 => {}
                    5 => continue 'seams,
                    _ => known.iter_mut().for_each(|k| k[1] = false),
                }
            }
            let Ok(around) = self.around(&at(0.5)?, sheets) else {
                known.iter_mut().for_each(|k| k[1] = false);
                continue;
            };
            let sum = self.along(self.table, e, &mut |x| self.lengthening(&around, x))?;
            for ((g, known), sum) in gains.iter_mut().zip(known.iter_mut()).zip(sum) {
                g[1] += sum;
                known[1] &= sum.is_finite();
            }
        }
        Ok(())
    }

    /// The leaves in the plane across a curve.
    fn around(&self, x: &Sample, sheets: &[Sheet]) -> Result<Around> {
        let mut wedges_of = Vec::new();
        let mut whole = Vec::new();
        for (leaf, first) in self.leaves.iter().zip(&self.first) {
            let place = leaf.locate(&x.p, self.tol)?;
            let w = wedges(leaf, place, &x.p, &x.tangent, None, self.tol)?;
            let bound = |r: &Ray| {
                let own = leaf.surfaces[r.surface].shape.project(&x.p).normal;
                (first + r.surface, dot(&own, &r.normal).signum())
            };
            let wedge = match &w.rays[..] {
                [] => None,
                [a, b] if a.surface == b.surface => Some(Wedge {
                    faces: vec![bound(a)],
                    rays: [*a, *b],
                    turn: None,
                    all: true,
                }),
                [a, b] if a.material_after != b.material_after => {
                    let (a, b) = if a.material_after { (a, b) } else { (b, a) };
                    let width = (b.angle - a.angle).rem_euclid(TAU);
                    if width.min(TAU - width) < 1e-5 {
                        return Err(LOST);
                    }
                    let faces = vec![bound(a), bound(b)];
                    Some(Wedge {
                        turn: self.wall([faces[0].0, faces[1].0], &x.p)?,
                        faces,
                        rays: [*a, *b],
                        all: width < 0.5 * TAU,
                    })
                }
                _ => return Err(LOST),
            };
            whole.push((wedges_of.len(), wedge.is_none().then_some(w.full)));
            wedges_of.extend(wedge);
        }
        let rest = self.tree.given(&mut whole.into_iter());
        // Faces that part show where only one or none did. What that adds is counted
        // elsewhere, but not if there is no end to it.
        let faces: Vec<usize> = (wedges_of.iter().flat_map(|w| &w.faces))
            .map(|f| f.0)
            .collect();
        let normals = faces.iter().map(|s| self.shape(*s).project(&x.p).normal);
        let normals: Vec<P> = normals.collect();
        let level = |a: &P, b: &P| norm(&cross(a, b)) < 1e-6;
        let tangent = (0..normals.len()).any(|i| (0..i).any(|j| level(&normals[i], &normals[j])));
        let calm = match tangent.then(|| self.parting(sheets, &x.p)) {
            Some(Ok(gained)) => {
                let more = self.shifting(sheets, x);
                let more = more.unwrap_or_else(|_| vec![f64::NAN; self.ways]);
                let all = gained.iter().zip(more);
                all.map(|(g, m)| *g == 0.0 && m == 0.0).collect()
            }
            _ => vec![false; self.ways],
        };
        Ok(Around {
            wedges: wedges_of,
            rest,
            calm,
        })
    }

    /// The helper surface that defines an edge between two tangent surfaces.
    fn wall(&self, between: [usize; 2], p: &P) -> Result<Option<usize>> {
        for e in self.table.edges.iter().filter(|e| e.has_helper()) {
            if e.between.iter().all(|s| between.contains(s))
                && self.table.nearest_on(e, p, self.tol.on)?.is_some()
            {
                return Ok(e.on.into_iter().find(|s| !between.contains(s)));
            }
        }
        Ok(None)
    }

    /// How fast the outline of the result across a curve grows, for each way.
    /// Not a number where faces appear or vanish.
    fn lengthening(&self, around: &Around, x: &Sample) -> Vec<f64> {
        let one = |v: &P| {
            let side = [0, 1, 2].map(|i| (v[i].abs() < 0.6) as u8 as f64);
            unit(&cross(v, &side))
        };
        let right = one(&x.tangent);
        let up = cross(&x.tangent, &right);
        let flat = |v: &P| [&right, &up].map(|a| dot(v, a));
        // Lines, by leaf, with their normals and speeds.
        let mut lines: Vec<Line> = Vec::new();
        let mut turns: Vec<Line> = Vec::new();
        let mut matter = Vec::new();
        around.rest.leaves(&mut matter);
        for i in matter {
            let wedge = &around.wedges[i];
            for (s, sign) in &wedge.faces {
                let (n, speeds) = self.speed(*s, &x.p);
                lines.push(Line {
                    leaf: i,
                    normal: flat(&scale(&n, sign)),
                    speeds: speeds.iter().map(|v| sign * v).collect(),
                });
            }
            if let Some(wall) = wedge.turn {
                let (n, speeds) = self.speed(wall, &x.p);
                turns.push(Line {
                    leaf: i,
                    normal: flat(&n),
                    speeds,
                });
            }
        }
        let level = |w: &[Line]| turn(&w[0].normal, &w[1].normal).abs() < 1e-7;
        if turns.is_empty() && lines.windows(2).all(level) {
            return vec![0.0; self.ways];
        }
        let still = self.outline(around, [&lines, &turns], [&right, &up], &|_| 0.0);
        (0..self.ways)
            .map(|k| {
                let torn = (0..around.wedges.len()).any(|l| {
                    let mine: Vec<_> = lines.iter().filter(|x| x.leaf == l).collect();
                    matches!(mine[..], [a, b] if turn(&a.normal, &b.normal).abs() < 1e-7
                        && differ(a.speeds[k], b.speeds[k]))
                });
                let far = |l: &Line| l.speeds[k];
                match (
                    &still,
                    self.outline(around, [&lines, &turns], [&right, &up], &far),
                ) {
                    (Some((_, still)), Some((sum, rays)))
                        if !torn && (rays == *still || around.calm[k]) =>
                    {
                        sum
                    }
                    _ => f64::NAN,
                }
            })
            .collect()
    }

    /// How long the outline of the result is across a curve, with its lines as `far`
    /// from there as given, less what its rays had before. Also counts those rays.
    /// Faces that are tangent count as many times as they show, though no space is
    /// between them to first order.
    fn outline(
        &self,
        around: &Around,
        [lines, turns]: [&[Line]; 2],
        [right, up]: [&P; 2],
        far: &dyn Fn(&Line) -> f64,
    ) -> Option<(f64, usize)> {
        let (mut sum, mut rays) = (0.0, 0);
        for (j, own) in lines.iter().enumerate() {
            let n = own.normal;
            let parallel = |i: usize| turn(&lines[i].normal, &n).abs() < 1e-7;
            // `1` or `-1` if a line is this one, with the same normal or not.
            let same = |i: usize| -> f64 {
                let way = (lines[i].normal[0] * n[0] + lines[i].normal[1] * n[1]).signum();
                let one = parallel(i) && !differ(far(&lines[i]), way * far(own));
                if one {
                    way
                } else {
                    0.0
                }
            };
            if (0..j).any(|i| same(i) != 0.0) {
                continue;
            }
            let at = |s: f64| [n[0] * far(own) - n[1] * s, n[1] * far(own) + n[0] * s];
            let meets = |l: &Line| {
                let ([a, b], o) = (l.normal, at(0.0));
                (far(l) - a * o[0] - b * o[1]) / (b * n[0] - a * n[1])
            };
            // Where leaves pass from one face of this line to another.
            let here: Vec<(usize, f64)> = (turns.iter())
                .filter(|t| (0..lines.len()).any(|i| lines[i].leaf == t.leaf && same(i) != 0.0))
                .map(|t| (t.leaf, meets(t)))
                .collect();
            let mut cuts: Vec<f64> = (0..lines.len())
                .filter(|&i| !parallel(i))
                .map(|i| meets(&lines[i]))
                .chain(here.iter().map(|t| t.1))
                .collect();
            cuts.sort_by(f64::total_cmp);
            let shows = |s: f64| -> Option<usize> {
                let q = at(s);
                let state = |l: usize, side: f64| {
                    let behind = |i: usize| match same(i) {
                        0.0 => {
                            lines[i].normal[0] * q[0] + lines[i].normal[1] * q[1] < far(&lines[i])
                        }
                        way => way * side < 0.0,
                    };
                    let mut mine = (0..lines.len()).filter(|&i| lines[i].leaf == l);
                    if around.wedges[l].all {
                        mine.all(behind)
                    } else {
                        mine.any(behind)
                    }
                };
                // The leaves that end at this line, by how their faces bend away.
                let mut ends: Vec<(usize, f64, f64)> = Vec::new();
                for l in 0..around.wedges.len() {
                    if state(l, 1.0) == state(l, -1.0) {
                        continue;
                    }
                    let place = here.iter().find(|t| t.0 == l).map_or(0.0, |t| t.1);
                    let along = |r: &Ray| {
                        let d = [right, up].map(|a| dot(&r.dir, a));
                        d[1] * n[0] - d[0] * n[1]
                    };
                    let way = (s - place).signum();
                    // At a corner that has moved, the only face on this line may
                    // reach back past the curve.
                    let rays = around.wedges[l].rays.iter();
                    let ray = rays.max_by(|a, b| {
                        let fits = |r: &Ray| along(r).abs() + 0.5 * along(r) * way;
                        fits(a).total_cmp(&fits(b))
                    })?;
                    // It bends towards the side a quarter turn on from its direction.
                    ends.push((l, -along(ray) * ray.bend, ray.blur));
                }
                ends.sort_by(|a, b| a.1.total_cmp(&b.1));
                let mut held: Vec<bool> =
                    (0..around.wedges.len()).map(|l| state(l, -1.0)).collect();
                let mut last = around.rest.state(&|l| held[l]);
                let mut count = 0;
                for (i, (l, bend, blur)) in ends.iter().enumerate() {
                    held[*l] = !held[*l];
                    let together =
                        |x: &(usize, f64, f64)| x.1 - bend <= 1e-6 / self.size + 3.0 * (x.2 + blur);
                    if ends.get(i + 1).is_some_and(together) {
                        continue;
                    }
                    let now = around.rest.state(&|l| held[l]);
                    count += (now != last) as usize;
                    last = now;
                }
                Some(count)
            };
            for w in cuts.windows(2).filter(|w| w[1] > w[0]) {
                sum += shows(0.5 * (w[0] + w[1]))? as f64 * (w[1] - w[0]);
            }
            let first = cuts.first().copied().unwrap_or(0.0);
            let last = cuts.last().copied().unwrap_or(0.0);
            let past = 1.0 + (last - first);
            for (end, way) in [(first, -1.0), (last, 1.0)] {
                let count = shows(end + way * past)?;
                sum -= way * end * count as f64;
                rays += count;
            }
        }
        Some((sum, rays))
    }

    /// Integrate along an edge something that may change its slope suddenly.
    fn along(
        &self,
        home: &Solid,
        e: &Edge,
        f: &mut dyn FnMut(&Sample) -> Vec<f64>,
    ) -> Result<Vec<f64>> {
        let units = vec![self.size; self.ways];
        let sum = halving(&Solid::spans(e), &units, &mut |t| {
            let at = home.sample(e, t)?;
            Ok(f(&at).into_iter().map(|y| y * at.speed).collect())
        })?;
        Ok(sum.0)
    }
}

/// The rates of a surface's numbers for each way of moving the parameters.
fn drive(s: &SurfaceRecord, ways: &[Vec<f64>], drift: &[f64], adrift: &Placement) -> Vec<Vec<f64>> {
    let moved = s.source.placed(adrift);
    let rate = |i: usize, (way, drift): (&Vec<f64>, &f64)| -> f64 {
        let own = s.source.param(i).d.iter().zip(way).map(|(d, w)| d * w);
        // The turn is the last of the placement's parameters.
        let turned = moved.param(i).d.get(adrift.shift[0].d.len() - 1);
        own.sum::<f64>() + drift * turned.copied().unwrap_or(0.0)
    };
    (0..s.shape.size())
        .map(|i| ways.iter().zip(drift).map(|w| rate(i, w)).collect())
        .collect()
}

/// A slow turn about a point together with a shift, both in no special
/// direction, by one more parameter than `count`.
fn drifting(center: &P, size: f64, count: usize) -> Placement {
    let axis = unit(&[0.37, -0.61, 0.83]);
    let turn = 0.7 / size;
    let back = scale(&cross(&axis, center), &-turn);
    let shift = add(&back, &[0.53, 0.71, -0.29]);
    let slow = |rate: f64| {
        let mut d = vec![0.0; count + 1];
        d[count] = rate;
        Var::with_rates(0.0, d)
    };
    Placement::rotation(&axis.map(Var::from), &slow(turn), shift.map(slow))
}

/// Points of a surface at its faces' edges and away from them, with its normals
/// there. None if no face uses it. Two surfaces can touch all along an edge, so
/// points on edges alone would not tell them apart.
fn probes(s: &Solid, surface: usize) -> Result<Vec<(P, P)>> {
    let shape = &s.surfaces[surface].shape;
    let mut out = Vec::new();
    for f in s.faces.iter().filter(|f| f.surface == surface) {
        let mut last: Option<P> = None;
        for c in f.loops.iter().flatten().take(12) {
            let e = &s.edges[c.edge];
            for k in [0.03, 0.31, 0.67] {
                let p = s.sample(e, e.range.0 + k * (e.range.1 - e.range.0))?.p;
                let q = shape.project(&p);
                out.push((p, q.normal));
                let beside = match last.replace(p) {
                    // Between two edges, as a freeform surface may end at them.
                    Some(last) if shape.extent().is_some() => {
                        let q = shape.project(&scale(&add(&p, &last), &0.5));
                        shape.point(q.u, q.v)
                    }
                    None if shape.extent().is_some() => continue,
                    _ => shape.point(q.u + 0.1, shape.inward(q.v, 0.02 * s.bounds.diagonal())),
                };
                out.push((beside, shape.project(&beside).normal));
            }
        }
        if f.loops.is_empty() {
            for (u, v) in [(0.0, 0.0), (1.0, 0.7), (2.5, -0.4), (4.0, 1.1)] {
                let p = shape.point(u, v);
                out.push((p, shape.project(&p).normal));
            }
        }
    }
    Ok(out)
}

/// A box around a curve.
fn around(c: &Carrier, pad: f64) -> Bounds {
    let mut out = Bounds::empty();
    let nodes = &c.curve.nodes;
    for w in nodes.windows(2) {
        let bulge = if nodes.len() == 2 {
            0.0
        } else {
            0.3 * dist(&w[0].p, &w[1].p)
        };
        w.iter().for_each(|n| out.include(&n.p, bulge + pad));
    }
    out
}

/// Visit Gauss points along a line of constant `u`, with the area vector and the
/// step in `v`.
fn down(shape: &Surface, u: f64, reach: (f64, f64), visit: &mut dyn FnMut(&P, f64)) {
    let rule = gauss(shape.v_order());
    for w in strip(&shape.strips(1), reach.0, reach.1).windows(2) {
        let half = 0.5 * (w[1] - w[0]);
        for (y, wy) in &rule {
            let v = w[0] + half * (1.0 + y);
            let (su, sv) = shape.tangents(u, v);
            visit(&cross(&su, &sv), half * wy);
        }
    }
}

/// How fast area grows, as a share, when a surface moves along its area vector.
fn spreading(shape: &Surface, u: f64, v: f64, (a, b): (P, P), area: &P) -> f64 {
    let n = shape.normal_field(u, v);
    let flip = dot(&n.n, area).signum();
    let (e, f, g) = (dot(&a, &a), dot(&a, &b), dot(&b, &b));
    let mixed = dot(&n.nu, &b) + dot(&n.nv, &a);
    flip * (g * dot(&n.nu, &a) - f * mixed + e * dot(&n.nv, &b)) / (e * g - f * f)
}
