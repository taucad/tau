//! Whether a mesh stands for the formula it was made from, step by step as `specs/geometry/Match.lean` proves it. Space is cut
//! into cells, and round each one looks at a room. Where no triangle enters the room and the formula has one sign in it, both
//! have to be the same there. Where both surfaces lie between two planes that are close together, below has to be material in
//! both, and above air. In what is left four places close by are enough: material and air of the mesh and of the formula.
//!
//! Proved in `specs/geometry/Match.lean`, and compared by the example `follows`.

use super::bounds::{Bounds, root};
use super::form::{self, Step, Tape};
use super::promise::{Model, Region};
use super::slopes::{Slope, Sloped, follow};
use super::triangles::{Evidence, Mesh, P, Zone, dot, shows};

/// A kilometre each way, in ticks.
pub const EVERYWHERE: Cell = Cell { lo: [-(1 << 38); 3], hi: [1 << 38; 3] };
/// Parts of a number in a tick.
pub const PARTS: i64 = 1 << 14;

/// A box in ticks, its skin included.
#[derive(Clone, Copy, Debug)]
pub struct Cell {
    pub lo: P,
    pub hi: P,
}

impl Cell {
    fn below(mut self, axis: usize, at: i64) -> Self {
        self.hi[axis] = at.min(self.hi[axis]);
        self
    }

    fn above(mut self, axis: usize, at: i64) -> Self {
        self.lo[axis] = at.max(self.lo[axis]);
        self
    }

    fn wider(&self, by: i64) -> Self {
        Self { lo: self.lo.map(|x| x - by), hi: self.hi.map(|x| x + by) }
    }

    /// What two boxes share.
    pub fn within(&self, other: &Self) -> Self {
        Self { lo: std::array::from_fn(|axis| self.lo[axis].max(other.lo[axis])), hi: std::array::from_fn(|axis| self.hi[axis].min(other.hi[axis])) }
    }

    /// One tick larger all round.
    pub fn grown(&self) -> Zone {
        Zone { round: [false; 3], lo: self.lo.map(|x| x - 1), hi: self.hi.map(|x| x + 1), r: 0 }
    }

    pub fn has(&self, p: P) -> bool {
        (0..3).all(|axis| self.lo[axis] <= p[axis] && p[axis] <= self.hi[axis])
    }

    /// Seen across `n`, all of it lies between the two.
    fn ends(&self, n: P) -> (i128, i128) {
        (0..3).fold((0, 0), |(least, most), axis| {
            let (a, b) = (i128::from(n[axis]) * i128::from(self.lo[axis]), i128::from(n[axis]) * i128::from(self.hi[axis]));
            (least + a.min(b), most + a.max(b))
        })
    }

    /// The square of the distance to its farthest point.
    pub fn far(&self, p: P) -> i128 {
        let along = |axis: usize| i128::from((p[axis] - self.lo[axis]).abs().max((p[axis] - self.hi[axis]).abs()));
        (0..3).map(|axis| along(axis) * along(axis)).sum()
    }
}

/// A model that is a formula, with every slider at one position.
pub struct Formula {
    /// The box it is cut off at, the formula, and the greater of the two. Each is below zero inside.
    tape: Tape,
}

/// What a formula is in a box.
#[derive(Clone, Copy, Debug)]
pub enum Form {
    /// All of the box is material, or all of it is air.
    One(bool),
    /// Its surface lies between two planes across `n`: `n` times a place in parts is at least `low` and at most `high` there.
    /// Below is material and above is air.
    Sheet { n: P, low: i128, high: i128 },
    Unknown,
}

impl Formula {
    pub fn new(form: &mut form::Form, model: Model) -> Self {
        let edge = Region::Box(model.bounds).form(form);
        let both = form.put(Step::Max(edge, model.field));
        Self { tape: Tape::new(form, &[edge, model.field, both]) }
    }

    pub fn tape(&self) -> &Tape {
        &self.tape
    }

    pub fn form(&self, cell: &Cell, work: &mut Work) -> Form {
        let over: [Bounds; 3] = std::array::from_fn(|axis| Bounds { lo: cell.lo[axis] * PARTS, hi: cell.hi[axis] * PARTS });
        let middle = follow(&self.tape, &over, work);
        let [edge, field, both] = [0, 1, 2].map(|root| work[self.tape.roots[root]]);
        let is_above = |b: Option<Sloped>| b.is_some_and(|b| b.range.lo > 0);
        if is_above(edge) || is_above(field) || is_above(both) {
            return Form::One(false);
        }
        let Some(both) = both else { return Form::Unknown };
        if both.range.hi < 0 {
            return Form::One(true);
        }
        let Slope { n, rest } = both.slope;
        let from = dot(n, middle.at);
        Form::Sheet { n, low: from - (i128::from(rest.hi) << 32), high: from - (i128::from(rest.lo) << 32) }
    }

    /// All of the cell is material, or all of it is air. `None` when neither is certain.
    pub fn side(&self, cell: &Cell, work: &mut Work) -> Option<bool> {
        if let Form::One(side) = self.form(cell, work) { Some(side) } else { None }
    }
}

pub type Work = Vec<Option<Sloped>>;

/// What is known of a cell that is not cut further, from the triangles that enter its room.
#[derive(Clone, Copy, Debug)]
pub enum State {
    /// None does. The formula has one sign in it, if that is certain.
    Free(Option<bool>),
    /// Between two planes, closer together than the distance, lie all of them and the surface of the formula.
    Sheet { n: P, low: i128, high: i128 },
    Crossed,
}

#[derive(Clone, Copy, Debug)]
pub struct Leaf {
    pub cell: Cell,
    /// What was looked at: the cell, or as much more all round as the distance.
    pub room: Cell,
    pub state: State,
}

impl Leaf {
    /// Whether a place is in the open part of the room below the sheet, or above it. Without a sheet it is all one.
    fn holds(&self, is_above: bool, p: P) -> bool {
        self.room.grown().holds(p)
            && match self.state {
                State::Free(_) => !is_above,
                State::Sheet { n, low, high } => {
                    let at = dot(n, p) * i128::from(PARTS);
                    if is_above { at > high } else { at < low }
                }
                State::Crossed => false,
            }
    }
}

/// Part of a leaf that no triangle enters: all of it, or what is below or above its sheet.
pub type Open = (usize, bool);
/// A place whose side of the mesh can be told.
#[derive(Clone, Copy, Debug)]
pub enum Known {
    /// In an open part that is known.
    In(Open, P),
    /// A ray from it can be counted.
    Seen { from: P, ray: P },
}

/// Four places near a cell: material and air of the mesh, and material and air of the formula.
#[derive(Clone, Copy, Debug)]
pub struct Near {
    pub full: Known,
    pub air: Known,
    pub filled: P,
    pub empty: P,
}

/// On which side of the mesh an open part is.
#[derive(Clone, Copy, Debug)]
pub enum Pass {
    /// From a place in it, a ray along `ray` is counted.
    Look { open: Open, from: P, ray: P },
    /// The second shares a place with the first, which is known.
    Over { from: Open, to: Open, at: P },
}

/// What a leaf's two parts are known to count.
pub type Sides = [Option<i64>; 2];

/// Decides how space is cut. What passes is true whatever it says.
pub trait Guide {
    /// How much larger all round the room of a cell is: what is tried first, and what is tried if that shows nothing.
    fn margins(&self, cell: &Cell) -> [i64; 2];
    /// Whether it is worth looking at the cell before it is cut, when so many triangles are near.
    fn looks(&self, cell: &Cell, count: usize) -> bool;
    /// A plane that might part a triangle from a cell.
    fn plane(&self, zone: &Zone, face: [P; 3]) -> Option<P>;
    /// Where to cut a cell, across which axis. `None` to leave it as it is.
    fn cut(&mut self, leaf: &Leaf) -> Option<(usize, i64)>;
    /// It takes too long.
    fn is_over(&self) -> bool;
}

/// Seen across `n`, what a triangle has of a box lies between the two: what its corners say, and what its own plane says, which
/// is about across `flat`.
pub fn across(n: P, corners: [P; 3], flat: P, over: &Cell) -> (i128, i128) {
    let ends = |n: P| {
        let at = corners.map(|corner| dot(n, corner));
        (at[0].min(at[1]).min(at[2]), at[0].max(at[1]).max(at[2]))
    };
    let own = ends(n);
    let long = dot(flat, flat);
    if long == 0 {
        return own;
    }
    // As much of `flat` as `n` has, in parts of 2^-20.
    let share = (dot(n, flat) << 20).div_euclid(long);
    if share.abs() > 1 << 40 {
        return own;
    }
    let (mut least, mut most) = ends(flat);
    (least, most) = if share < 0 { (most * share, least * share) } else { (least * share, most * share) };
    for axis in 0..3 {
        let left = (i128::from(n[axis]) << 20) - share * i128::from(flat[axis]);
        let (a, b) = (left * i128::from(over.lo[axis]), left * i128::from(over.hi[axis]));
        (least, most) = (least + a.min(b), most + a.max(b));
    }
    (own.0.max(least >> 20), own.1.min(-(-most >> 20)))
}

/// About across a triangle. Nothing rests on how it is rounded.
pub fn normal([a, b, c]: [P; 3]) -> P {
    let side = |to: P| [0, 1, 2].map(|axis| (to[axis] - a[axis]) as f64);
    let (u, v) = (side(b), side(c));
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    let most = n.iter().fold(0.0_f64, |most, x| most.max(x.abs()));
    if most > 0.0 { n.map(|x| (x / most * f64::from(1 << 26)).round() as i64) } else { [0; 3] }
}

/// What the triangles and the formula are in a room.
pub fn state(mesh: &Mesh, formula: &Formula, faces: &[u32], room: &Cell, margin: i64, work: &mut Work) -> State {
    let form = formula.form(room, work);
    if faces.is_empty() {
        return State::Free(if let Form::One(side) = form { Some(side) } else { None });
    }
    let Form::Sheet { n, mut low, mut high } = form else { return State::Crossed };
    if !EVERYWHERE.has(room.lo) || !EVERYWHERE.has(room.hi) {
        return State::Crossed;
    }
    // An open part goes one tick beyond the room.
    let over = room.wider(1);
    for face in faces {
        let corners = mesh.corners_of(mesh.faces[*face as usize]);
        let (least, most) = across(n, corners, normal(corners), &over);
        (low, high) = (low.min(least * i128::from(PARTS)), high.max(most * i128::from(PARTS)));
    }
    if high - low < i128::from(root(dot(n, n))) * i128::from(margin) * i128::from(PARTS) { State::Sheet { n, low, high } } else { State::Crossed }
}

/// A triangle lies all on one side of a box, across an axis.
fn is_beyond(zone: &Zone, face: [P; 3]) -> bool {
    (0..3).any(|axis| face.iter().all(|p| p[axis] >= zone.hi[axis]) || face.iter().all(|p| p[axis] <= zone.lo[axis]))
}

/// The cells that a box is cut into, in order. `None` when it takes too long.
fn leaves(mesh: &Mesh, formula: &Formula, over: Cell, within: i64, guide: &mut impl Guide) -> Option<Vec<Leaf>> {
    let mut work = Vec::new();
    let mut leaves = Vec::new();
    let mut near = Vec::new();
    // Each with a room, and the triangles that may enter that room.
    let mut left = vec![(over, over.wider(within), (0..mesh.faces.len() as u32).collect::<Vec<_>>())];
    while let Some((cell, kept, mut faces)) = left.pop() {
        if guide.is_over() {
            return None;
        }
        let margins = guide.margins(&cell).map(|margin| margin.clamp(0, within));
        let most = cell.wider(margins[0].max(margins[1])).within(&kept);
        faces.retain(|face| !is_beyond(&most.grown(), mesh.corners_of(mesh.faces[*face as usize])));
        let mut leaf = Leaf { cell, room: cell, state: State::Crossed };
        if guide.looks(&cell, faces.len()) {
            for margin in margins {
                leaf.room = cell.wider(margin);
                if !matches!(leaf.state, State::Crossed) || !most.has(leaf.room.lo) || !most.has(leaf.room.hi) {
                    break;
                }
                let zone = leaf.room.grown();
                near.clear();
                near.extend(faces.iter().filter(|face| {
                    let corners = mesh.corners_of(mesh.faces[**face as usize]);
                    guide.plane(&zone, corners).is_none_or(|plane| !zone.is_parted(plane, corners))
                }));
                leaf.state = state(mesh, formula, &near, &leaf.room, margin, &mut work);
                if margins[0] == margins[1] || !matches!(leaf.state, State::Crossed) {
                    break;
                }
            }
        }
        match guide.cut(&leaf) {
            None => leaves.push(leaf),
            Some((axis, at)) => {
                left.push((cell.above(axis, at), most, faces.clone()));
                left.push((cell.below(axis, at), most, faces));
            }
        }
    }
    Some(leaves)
}

pub fn holds(leaves: &[Leaf], (leaf, is_above): Open, at: P) -> bool {
    leaves.get(leaf).is_some_and(|leaf| leaf.holds(is_above, at))
}

/// What was shown so far. When every cell is settled, the mesh stands for the formula in all of the box.
pub struct Matching<'a> {
    mesh: &'a Mesh,
    formula: &'a Formula,
    within: i64,
    leaves: Vec<Leaf>,
    known: Vec<Sides>,
    /// How many cells are settled, one after another.
    settled: usize,
    work: Work,
}

impl<'a> Matching<'a> {
    /// The mesh has to be closed. `None` when it takes too long, or when the box or the mesh is too large.
    pub fn new(mesh: &'a Mesh, formula: &'a Formula, over: Cell, within: i64, guide: &mut impl Guide) -> Option<Self> {
        let is_real = within >= 0
            && EVERYWHERE.has(over.lo)
            && EVERYWHERE.has(over.hi)
            && mesh.faces.iter().all(|face| mesh.corners_of(*face).into_iter().all(|corner| EVERYWHERE.has(corner)));
        let leaves = if is_real { leaves(mesh, formula, over, within, guide)? } else { return None };
        Some(Self { mesh, formula, within, known: vec![[None; 2]; leaves.len()], leaves, settled: 0, work: Vec::new() })
    }

    pub fn leaves(&self) -> &[Leaf] {
        &self.leaves
    }

    /// What a ray counts from an open part, if that is known.
    pub fn known(&self, (leaf, is_above): Open) -> Option<i64> {
        self.known.get(leaf).and_then(|sides| sides[usize::from(is_above)])
    }

    /// Follows one step from one open part to another: `told` in Lean. `false` when it shows nothing.
    pub fn tell(&mut self, pass: Pass) -> bool {
        let ((leaf, is_above), winds) = match pass {
            Pass::Look { open, from, ray } if holds(&self.leaves, open, from) => (open, self.mesh.winds(ray, from)),
            Pass::Over { from, to, at } if holds(&self.leaves, from, at) && holds(&self.leaves, to, at) => (to, self.known(from)),
            _ => return false,
        };
        if let (Some(winds), Some(known)) = (winds, self.known.get_mut(leaf)) {
            known[usize::from(is_above)] = Some(winds);
            return true;
        }
        false
    }

    fn passes(&mut self, own: usize, near: Option<&Near>) -> bool {
        let leaf = self.leaves[own];
        let (is_full, is_air) = (|winds: Option<i64>| winds.is_some_and(|winds| winds > 0), |winds: Option<i64>| winds.is_some_and(|winds| winds <= 0));
        let Some(&Near { full, air, filled, empty }) = near else {
            let [below, above] = self.known[own];
            return match leaf.state {
                State::Free(Some(true)) => is_full(below),
                State::Free(Some(false)) => is_air(below),
                State::Sheet { n, low, high } => {
                    // What the cell has none of needs no place either.
                    let (least, most) = leaf.cell.ends(n);
                    let (is_above, is_below) = (least * i128::from(PARTS) > high, most * i128::from(PARTS) < low);
                    (is_above || is_full(below)) && (is_below || is_air(above))
                }
                State::Free(None) | State::Crossed => false,
            };
        };
        let within = i128::from(self.within) * i128::from(self.within);
        let place = |known: Known| match known {
            Known::In(_, at) => at,
            Known::Seen { from, .. } => from,
        };
        let winds = |known: Known| match known {
            Known::In(open, at) => self.known(open).filter(|_| holds(&self.leaves, open, at)),
            Known::Seen { from, ray } => self.mesh.winds(ray, from),
        };
        [place(full), place(air), filled, empty].into_iter().all(|p| leaf.cell.far(p) <= within)
            && is_full(winds(full))
            && is_air(winds(air))
            && EVERYWHERE.has(filled)
            && self.formula.side(&round(filled, 0), &mut self.work) == Some(true)
            && self.formula.side(&round(empty, 0), &mut self.work) == Some(false)
    }

    /// Whether the mesh stands for the formula in all of a cell. With no places near it, what is known of its room has to be
    /// enough. Cells are settled in their order.
    pub fn settle(&mut self, own: usize, near: Option<&Near>) -> bool {
        let passes = own < self.leaves.len() && self.passes(own, near);
        self.settled += usize::from(passes && own == self.settled);
        passes
    }

    /// Whether the mesh stands for the formula in all of the box.
    pub fn is_shown(&self) -> bool {
        self.settled == self.leaves.len()
    }
}

/// How a mesh fails to stand for the formula: around a place the other one has nothing of the kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fault {
    /// Material of the mesh with no material of the formula near.
    Extra,
    /// Material of the formula with no material of the mesh near.
    Lacking,
    /// Air of the formula with nothing but material of the mesh near.
    Closed,
    /// Air of the mesh with nothing but material of the formula near.
    Hollow,
}

/// As far each way from a place.
pub fn round(p: P, by: i64) -> Cell {
    Cell { lo: p.map(|x| x - by), hi: p.map(|x| x + by) }
}

impl Fault {
    /// The room that no triangle may enter.
    pub fn room(self, at: P, within: i64) -> Zone {
        if self == Self::Hollow { round(at, 0).grown() } else { round(at, within).grown() }
    }

    /// Whether it is so at this place. The mesh has to be closed.
    pub fn is_at(self, mesh: &Mesh, formula: &Formula, within: i64, at: P, evidence: &Evidence, work: &mut Work) -> bool {
        let near = round(at, within);
        let looks = |is_full: bool| {
            let is_from_here = evidence.rays.len() == 1 && evidence.rays[0].0 == at;
            is_from_here && shows(mesh, &self.room(at, within), None, is_full, evidence)
        };
        let mut side = |cell: Cell| formula.side(&cell, work);
        let is_real = within >= 0 && EVERYWHERE.has(near.lo) && EVERYWHERE.has(near.hi);
        is_real
            && match self {
                Self::Extra => {
                    evidence.rays.first().is_some_and(|(from, along)| *from == at && mesh.winds(*along, at).is_some_and(|winds| winds > 0))
                        && side(near) == Some(false)
                }
                Self::Lacking => side(round(at, 0)) == Some(true) && looks(false),
                Self::Closed => side(round(at, 0)) == Some(false) && looks(true),
                Self::Hollow => side(near) == Some(true) && looks(false),
            }
    }
}
