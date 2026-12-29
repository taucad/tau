//! From a study to the engine and back: the drawn part as a closed surface in metres, the places of a study as
//! surfaces of their own, and values at the nodes of the grid as values at the points of the drawing.

use std::collections::HashMap;

use super::{StudyFault, StudyInside, StudyPlace, StudySide, StudySpot};
use crate::PartMesh;
use crate::analysis::{Fill, Grid, Mesh, Refusal, Share, near, spread};

/// Millimetres in a metre.
const MM: f64 = 1e3;
/// What is nearer than this touches, in metres: a pad, a gap that paint fills.
const TOUCHES: f64 = 0.2e-3;
/// How far beside the other part a place may be and still touch it, for what a round part drawn with flat faces leaves
/// out. If this were as much as the gap, a peg of 3 mm would stand on a third more than it does.
const BESIDE: f64 = 0.01e-3;

/// A placed part of the drawing, in metres of the model.
#[derive(Clone, Debug, Default)]
pub struct StudyShape {
    /// Its closed surface. The points are those of the drawing, in its order.
    pub surface: Mesh,
    /// The direction of the surface at each point, outwards and of length 1.
    pub facing: Vec<[f64; 3]>,
}

/// What a name in a study stands for.
#[derive(Clone, Copy)]
pub enum StudyNamed<'a> {
    /// A face: triangles of the shape itself.
    Face(&'a [u32]),
    /// Another part. The place is where the two touch.
    Part(&'a StudyShape),
}

type Triangle = [[f64; 3]; 3];

impl StudyShape {
    /// `transform` places it in the model: column-major 4 by 4, as in [`crate::Instance`].
    pub fn new(mesh: &PartMesh, transform: &[f32]) -> Self {
        let number = |bytes: &[u8]| f64::from(f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
        let m: [f64; 16] = std::array::from_fn(|i| transform.get(i).map_or(if i % 5 == 0 { 1.0 } else { 0.0 }, |v| f64::from(*v)));
        let turned = |v: [f64; 3]| -> [f64; 3] { std::array::from_fn(|row| (0..3).map(|c| m[c * 4 + row] * v[c]).sum()) };
        let columns: [[f64; 3]; 3] = std::array::from_fn(|c| [m[c * 4], m[c * 4 + 1], m[c * 4 + 2]]);
        let is_mirrored = dot(cross(columns[0], columns[1]), columns[2]) < 0.0;
        let (mut points, mut facing) = (vec![], vec![]);
        for vertex in mesh.vertices.chunks_exact(24) {
            let v: [f64; 6] = std::array::from_fn(|i| number(&vertex[i * 4..]));
            let at = turned([v[0], v[1], v[2]]);
            points.push(std::array::from_fn(|x| (at[x] + m[12 + x]) / MM));
            // Right for turning and moving, and near enough where a part is stretched.
            facing.push(unit(turned([v[3], v[4], v[5]])));
        }
        let index = |bytes: &[u8]| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
        let triangles = mesh.indices.chunks_exact(12).map(|t| {
            let [a, b, c] = [index(t), index(&t[4..]), index(&t[8..])];
            if is_mirrored { [a, c, b] } else { [a, b, c] }
        });
        Self { surface: Mesh { points, triangles: triangles.collect() }, facing }
    }

    fn corners(&self, triangle: [u32; 3]) -> Triangle {
        triangle.map(|c| self.surface.points[c as usize])
    }

    /// The lowest and the highest corner of a box round it.
    pub fn bounds(&self) -> [[f64; 3]; 2] {
        bounds(self.surface.points.iter())
    }
}

/// Finds each place of a study on a shape, as a surface with triangles of its own, so that a place may end in the
/// middle of a large flat face. `finest` is how exactly, in metres; the side of a cube is right.
///
/// [`StudyPlace::All`] is the surface that no other place in the list takes. A place where nothing is is a fault, in a
/// sentence with the name that `called` gives it.
pub fn study_places<'a>(
    shape: &StudyShape,
    places: &[&StudyPlace],
    named: &dyn Fn(&str) -> Option<StudyNamed<'a>>,
    called: &dyn Fn(usize) -> String,
    finest: f64,
) -> Result<Vec<Mesh>, StudyFault> {
    Ok(study_surface(shape, places, named, called, finest)?.places(places.len()))
}

/// The same as one surface: all of the part's, cut where a place ends, and for each triangle the places that take it.
/// Where one side of a cut is halved and the other is not, their triangles do not meet corner to corner.
pub fn study_surface<'a>(
    shape: &StudyShape,
    places: &[&StudyPlace],
    named: &dyn Fn(&str) -> Option<StudyNamed<'a>>,
    called: &dyn Fn(usize) -> String,
    finest: f64,
) -> Result<StudySurfaceCut, StudyFault> {
    let (cut, mut problems) = places_on(shape, shape.bounds(), places, named, &[], called, finest);
    if problems.is_empty() {
        problems = empty_places(places, &cut.places(places.len()), called);
    }
    if problems.is_empty() { Ok(cut) } else { Err(StudyFault::Problems { problems }) }
}

#[derive(Clone, Debug, Default)]
pub struct StudySurfaceCut {
    pub surface: Mesh,
    /// For each triangle, places by their number in the list.
    pub taken: Vec<Vec<usize>>,
}

impl StudySurfaceCut {
    /// A surface for each of `many` places.
    pub fn places(&self, many: usize) -> Vec<Mesh> {
        let mut out = vec![Mesh::default(); many];
        for (triangle, taken) in self.surface.triangles.iter().zip(&self.taken) {
            for place in taken {
                let mesh = &mut out[*place];
                let first = mesh.points.len() as u32;
                mesh.points.extend(triangle.map(|c| self.surface.points[c as usize]));
                mesh.triangles.push([first, first + 1, first + 2]);
            }
        }
        out
    }
}

/// The same for one part of several, whose box is `whole`. What touches one of `hidden` or lies inside it is no surface at
/// all, so parts that reach into each other count as one piece. Where two of them end flush, the one whose `hidden` says so
/// leaves that face to the other.
pub(super) fn places_on<'a>(
    shape: &StudyShape,
    whole: [[f64; 3]; 2],
    places: &[&StudyPlace],
    named: &dyn Fn(&str) -> Option<StudyNamed<'a>>,
    hidden: &[(&StudyShape, bool)],
    called: &dyn Fn(usize) -> String,
    finest: f64,
) -> (StudySurfaceCut, Vec<String>) {
    let mut problems = vec![];
    let touching = |other: &StudyShape| Look::Touches(Box::new(Close::new(other, shape.bounds())));
    let mut looks: Vec<Option<Look>> = places
        .iter()
        .enumerate()
        .map(|(i, place)| match place {
            StudyPlace::All => None,
            StudyPlace::Near { x, y, z, within } => Some(Look::Near([x / MM, y / MM, z / MM], within / MM)),
            StudyPlace::Side { side } => Some(Look::side(whole, *side)),
            StudyPlace::Named { name } => match named(name) {
                Some(StudyNamed::Face(triangles)) => Some(Look::Face(triangles.to_vec())),
                Some(StudyNamed::Part(other)) => Some(touching(other)),
                None => {
                    problems.push(format!("{}: the model has no part or face called “{name}”.", called(i)));
                    None
                }
            },
        })
        .collect();
    looks.extend(hidden.iter().map(|(other, is_first)| {
        Some(Look::Hidden(Box::new((Close::new(other, shape.bounds()), Inside::new(other, shape.bounds()), *is_first))))
    }));
    let mut out = StudySurfaceCut::default();
    if problems.is_empty() {
        for (number, triangle) in shape.surface.triangles.iter().enumerate() {
            let corners = shape.corners(*triangle);
            let facing = unit(cross(minus(corners[1], corners[0]), minus(corners[2], corners[0])));
            if facing != [0.0; 3] {
                share_out(corners, facing, number as u32, (&looks, places.len()), finest, &mut out);
            }
        }
    }
    (out, problems)
}

/// A sentence for each place with nothing in it. Everything may be taken by others, and then there is no rest to speak of.
pub(super) fn empty_places(places: &[&StudyPlace], found: &[Mesh], called: &dyn Fn(usize) -> String) -> Vec<String> {
    let is_empty = |i: &usize| found[*i].triangles.is_empty() && *places[*i] != StudyPlace::All;
    (0..found.len()).filter(is_empty).map(|i| format!("{}: nothing of the part's surface is there.", called(i))).collect()
}

/// Shares a place out among the nodes of the grid, see [`spread`].
pub fn study_shares(place: &Mesh, grid: &Grid, fill: &Fill) -> Result<Vec<Share>, Refusal> {
    spread(place, &(0..place.triangles.len() as u32).collect::<Vec<_>>(), grid, fill)
}

/// Halves a triangle until each part of it is wholly in or out of every place, or too small to matter. What is taken by a
/// look after the first `many` is dropped.
fn share_out(corners: Triangle, facing: [f64; 3], number: u32, (looks, many): (&[Option<Look>], usize), finest: f64, out: &mut StudySurfaceCut) {
    let is_small = longest(corners).1 <= finest;
    let mut taken = vec![];
    for (i, look) in looks.iter().enumerate() {
        match look.as_ref().map(|look| look.has(corners, facing, number, is_small)) {
            Some(Has::Whole) => taken.push(i),
            Some(Has::Part) => {
                let (at, _) = longest(corners);
                let (p, q, r) = (corners[at], corners[(at + 1) % 3], corners[(at + 2) % 3]);
                let middle = std::array::from_fn(|x| (p[x] + q[x]) / 2.0);
                share_out([p, middle, r], facing, number, (looks, many), finest, out);
                share_out([middle, q, r], facing, number, (looks, many), finest, out);
                return;
            }
            Some(Has::Nothing) | None => {}
        }
    }
    if taken.iter().any(|i| *i >= many) {
        return;
    }
    if taken.is_empty() {
        taken = (0..looks.len()).filter(|i| looks[*i].is_none()).collect();
    }
    let first = out.surface.points.len() as u32;
    out.surface.points.extend(corners);
    out.surface.triangles.push([first, first + 1, first + 2]);
    out.taken.push(taken);
}

/// How much of a triangle a place takes.
#[derive(PartialEq)]
enum Has {
    Whole,
    Nothing,
    Part,
}

enum Look {
    Near([f64; 3], f64),
    /// An axis, the way along it, and where the part ends that way.
    Side(usize, f64, f64),
    Face(Vec<u32>),
    Touches(Box<Close>),
    /// Another part, and whether a face that both have counts as its own.
    Hidden(Box<(Close, Inside, bool)>),
}

impl Look {
    fn side(whole: [[f64; 3]; 2], side: StudySide) -> Self {
        let (axis, way) = match side {
            StudySide::Left => (0, -1.0),
            StudySide::Right => (0, 1.0),
            StudySide::Front => (1, -1.0),
            StudySide::Back => (1, 1.0),
            StudySide::Bottom => (2, -1.0),
            StudySide::Top => (2, 1.0),
        };
        Self::Side(axis, way, whole[usize::from(way > 0.0)][axis])
    }

    fn has(&self, corners: Triangle, facing: [f64; 3], number: u32, is_small: bool) -> Has {
        let when = |is: bool| if is { Has::Whole } else { Has::Nothing };
        let middle = middle(corners);
        match self {
            Self::Near(at, within) => {
                let far = |p: [f64; 3]| length(minus(p, *at));
                if corners.iter().all(|c| far(*c) <= *within) {
                    Has::Whole
                } else if length(minus(nearest(corners, *at), *at)) > *within {
                    Has::Nothing
                } else if is_small {
                    when(far(middle) <= *within)
                } else {
                    Has::Part
                }
            }
            // Flat but for what a drawing in single precision rounds.
            Self::Side(axis, way, end) => when(facing[*axis] * way > 0.999 && corners.iter().all(|c| (c[*axis] - end).abs() < 1e-5)),
            Self::Face(triangles) => when(triangles.contains(&number)),
            Self::Touches(other) if !other.may_reach(corners) => Has::Nothing,
            Self::Touches(other) if is_small => when(other.touches(middle, facing)),
            Self::Hidden(other) if !other.0.may_reach(corners) => Has::Nothing,
            Self::Hidden(other) if is_small => {
                let (close, inside, is_first) = &**other;
                // A little ahead, where it is clear on which side of a shared face it is.
                let ahead = std::array::from_fn(|x| middle[x] + BESIDE * facing[x]);
                when(close.touches(middle, facing) || inside.has(ahead) || (*is_first && close.is_flush(middle, facing)))
            }
            Self::Touches(_) | Self::Hidden(_) => Has::Part,
        }
    }
}

/// The surface of another part, sorted by place so that what is near a point is found at once.
struct Close {
    bounds: [[f64; 3]; 2],
    side: f64,
    cells: HashMap<[i64; 3], Vec<(Triangle, [f64; 3])>>,
}

impl Close {
    /// Only what is near `round` counts.
    fn new(other: &StudyShape, round: [[f64; 3]; 2]) -> Self {
        let [low, high] = other.bounds();
        let size = (0..3).map(|x| high[x] - low[x]).fold(0.0, f64::max);
        let side = (size / 32.0).max(2.0 * TOUCHES);
        let mut cells: HashMap<[i64; 3], Vec<(Triangle, [f64; 3])>> = HashMap::new();
        for triangle in &other.surface.triangles {
            let corners = other.corners(*triangle);
            let facing = unit(cross(minus(corners[1], corners[0]), minus(corners[2], corners[0])));
            let [from, to] = bounds(corners.iter());
            if (0..3).any(|x| from[x] > round[1][x] + TOUCHES || to[x] < round[0][x] - TOUCHES) {
                continue;
            }
            // In every cell that its box reaches.
            let [from, to] = [from.map(|v| ((v - TOUCHES) / side).floor() as i64), to.map(|v| ((v + TOUCHES) / side).floor() as i64)];
            for i in from[0]..=to[0] {
                for j in from[1]..=to[1] {
                    for k in from[2]..=to[2] {
                        cells.entry([i, j, k]).or_default().push((corners, facing));
                    }
                }
            }
        }
        Self { bounds: [low, high], side, cells }
    }

    fn may_reach(&self, corners: Triangle) -> bool {
        let [low, high] = bounds(corners.iter());
        (0..3).all(|x| low[x] <= self.bounds[1][x] + TOUCHES && high[x] >= self.bounds[0][x] - TOUCHES)
    }

    /// Whether the other part is here, and faces this one.
    fn touches(&self, at: [f64; 3], facing: [f64; 3]) -> bool {
        let cell = at.map(|v| (v / self.side).floor() as i64);
        let is_here = |(corners, other): &(Triangle, [f64; 3])| {
            let gap = minus(nearest(*corners, at), at);
            let ahead = dot(gap, facing);
            // Between two slanted faces the way over leans as much as they do.
            let leans = ahead.abs() * length(cross(*other, facing));
            dot(*other, facing) < -0.5 && length(gap) <= TOUCHES && length(std::array::from_fn(|x| gap[x] - ahead * facing[x])) <= BESIDE + 2.0 * leans
        };
        self.cells.get(&cell).is_some_and(|all| all.iter().any(is_here))
    }

    /// Whether the other part has a face in this very place that looks the same way.
    fn is_flush(&self, at: [f64; 3], facing: [f64; 3]) -> bool {
        let cell = at.map(|v| (v / self.side).floor() as i64);
        let is_same = |(corners, other): &(Triangle, [f64; 3])| dot(*other, facing) > 0.99 && length(minus(nearest(*corners, at), at)) <= BESIDE;
        self.cells.get(&cell).is_some_and(|all| all.iter().any(is_same))
    }
}

/// The inside of another part: a line straight up from a place in it leaves its surface an odd number of times.
struct Inside {
    bounds: [[f64; 3]; 2],
    side: f64,
    /// By where a triangle is seen from above.
    cells: HashMap<[i64; 2], Vec<Triangle>>,
}

impl Inside {
    /// Only for places in the box `round`.
    fn new(other: &StudyShape, round: [[f64; 3]; 2]) -> Self {
        let [low, high] = other.bounds();
        let side = ((high[0] - low[0]).max(high[1] - low[1]) / 32.0).max(TOUCHES);
        let mut cells: HashMap<[i64; 2], Vec<Triangle>> = HashMap::new();
        for triangle in &other.surface.triangles {
            let corners = other.corners(*triangle);
            let [from, to] = bounds(corners.iter());
            if to[2] < round[0][2] - TOUCHES || (0..2).any(|x| from[x] > round[1][x] + TOUCHES || to[x] < round[0][x] - TOUCHES) {
                continue;
            }
            let cell = |v: f64| (v / side).floor() as i64;
            for i in cell(from[0])..=cell(to[0]) {
                for j in cell(from[1])..=cell(to[1]) {
                    cells.entry([i, j]).or_default().push(corners);
                }
            }
        }
        Self { bounds: [low, high], side, cells }
    }

    fn has(&self, at: [f64; 3]) -> bool {
        if (0..3).any(|x| at[x] < self.bounds[0][x] || at[x] > self.bounds[1][x]) {
            return false;
        }
        let cell = [0, 1].map(|x: usize| (at[x] / self.side).floor() as i64);
        self.cells.get(&cell).is_some_and(|all| all.iter().filter(|corners| is_above(**corners, at)).count() % 2 == 1)
    }
}

/// Whether a line straight up from `at` goes through a triangle. Of two triangles that share an edge exactly one says yes
/// to a line through that edge, because both work the edge out from its same end.
fn is_above(corners: Triangle, at: [f64; 3]) -> bool {
    let crosses = |i: usize| {
        let (a, b) = (corners[i], corners[(i + 1) % 3]);
        let (a, b) = if (a[1], a[0]) <= (b[1], b[0]) { (a, b) } else { (b, a) };
        (a[1] > at[1]) != (b[1] > at[1]) && at[0] < a[0] + (at[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0])
    };
    if (0..3).filter(|i| crosses(*i)).count() % 2 == 0 {
        return false;
    }
    let facing = cross(minus(corners[1], corners[0]), minus(corners[2], corners[0]));
    let lifts = dot(minus(corners[0], at), facing);
    if facing[2] > 0.0 { lifts > 0.0 } else { lifts < 0.0 }
}

/// A place, to ask which points of the drawing are on it.
pub struct StudyOn(Close);

impl StudyOn {
    pub fn new(place: Mesh) -> Self {
        let round = bounds(place.points.iter());
        Self(Close::new(&StudyShape { surface: place, facing: vec![] }, round))
    }

    pub fn has(&self, at: [f64; 3], facing: [f64; 3]) -> bool {
        self.0.touches(at, facing.map(|v| -v))
    }
}

/// Which nodes each point of the drawing takes its value from, to be found once and used for one field after another.
pub struct StudyPoints(Vec<Option<[(usize, f64); 8]>>);

impl StudyPoints {
    /// `nodes` are those of the grid that have a value, in order.
    pub fn new(shape: &StudyShape, grid: &Grid, fill: &Fill, nodes: &[u32]) -> Self {
        let of = |(at, facing): (&[f64; 3], &[f64; 3])| -> Option<[(usize, f64); 8]> {
            let mut shares = [(0, 0.0); 8];
            for (slot, (node, share)) in shares.iter_mut().zip(near(grid, fill, *at, *facing)?) {
                *slot = (nodes.binary_search(&node).ok()?, share);
            }
            Some(shares)
        };
        Self(shape.surface.points.iter().zip(&shape.facing).map(of).collect())
    }

    /// One value for each point, from one for each node.
    pub fn values<'a>(&'a self, of: &'a [f64]) -> impl Iterator<Item = f64> + 'a {
        let sum = |shares: &[(usize, f64); 8]| shares.iter().map(|(node, share)| Some(share * of.get(*node)?)).sum::<Option<f64>>();
        self.0.iter().map(move |shares| shares.as_ref().and_then(sum).unwrap_or(f64::NAN))
    }
}

/// One value for each point of the drawing, from one for each of the grid's `nodes`, which are in order. [`study_bytes`]
/// makes of them what a [`super::StudyPartField`] holds.
pub fn study_on_points(shape: &StudyShape, grid: &Grid, fill: &Fill, nodes: &[u32], values: &[f64]) -> Vec<f64> {
    StudyPoints::new(shape, grid, fill, nodes).values(values).collect()
}

pub fn study_bytes(values: impl IntoIterator<Item = f64>) -> Vec<u8> {
    values.into_iter().flat_map(|v| (v as f32).to_le_bytes()).collect()
}

/// Values in the cubes, for a cut: the mean of each cube's corners.
pub fn study_inside(grid: &Grid, fill: &Fill, nodes: &[u32], values: &[f64]) -> StudyInside {
    let mut all = vec![f32::NAN; grid.cells.iter().map(|n| *n as usize).product()];
    for cube in &fill.cubes {
        let sum: Option<f64> = grid.corners(*cube).iter().map(|node| values.get(nodes.binary_search(node).ok()?).copied()).sum();
        all[*cube as usize] = sum.map_or(f32::NAN, |sum| (sum / 8.0) as f32);
    }
    let [across, deep, high] = grid.cells;
    let [x, y, z] = grid.origin.map(|v| v * MM);
    let values = all.into_iter().flat_map(f32::to_le_bytes).collect();
    StudyInside { across, deep, high, side: grid.side * MM, origin: StudySpot { x, y, z }, turn: None, values }
}

/// A place in metres as a result shows it.
pub fn study_spot(at: [f64; 3]) -> StudySpot {
    let [x, y, z] = at.map(|v| v * MM);
    StudySpot { x, y, z }
}

pub(super) fn bounds<'a>(points: impl Iterator<Item = &'a [f64; 3]>) -> [[f64; 3]; 2] {
    points.fold([[f64::INFINITY; 3], [f64::NEG_INFINITY; 3]], |[low, high], p| {
        [std::array::from_fn(|x| low[x].min(p[x])), std::array::from_fn(|x| high[x].max(p[x]))]
    })
}

fn longest(t: Triangle) -> (usize, f64) {
    let long = [0, 1, 2].map(|i| length(minus(t[(i + 1) % 3], t[i])));
    let most = (0..3).max_by(|a, b| long[*a].total_cmp(&long[*b])).unwrap_or(0);
    (most, long[most])
}

fn middle(t: Triangle) -> [f64; 3] {
    std::array::from_fn(|x| (t[0][x] + t[1][x] + t[2][x]) / 3.0)
}

/// The point of a triangle that is nearest to `p` (Ericson, Real-Time Collision Detection, 5.1.5).
fn nearest([a, b, c]: Triangle, p: [f64; 3]) -> [f64; 3] {
    let along = |from: [f64; 3], way: [f64; 3], t: f64| -> [f64; 3] { std::array::from_fn(|x| from[x] + t * way[x]) };
    let (ab, ac, ap) = (minus(b, a), minus(c, a), minus(p, a));
    let (d1, d2) = (dot(ab, ap), dot(ac, ap));
    if d1 <= 0.0 && d2 <= 0.0 {
        return a;
    }
    let bp = minus(p, b);
    let (d3, d4) = (dot(ab, bp), dot(ac, bp));
    if d3 >= 0.0 && d4 <= d3 {
        return b;
    }
    let vc = d1 * d4 - d3 * d2;
    if vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0 {
        return along(a, ab, d1 / (d1 - d3));
    }
    let cp = minus(p, c);
    let (d5, d6) = (dot(ab, cp), dot(ac, cp));
    if d6 >= 0.0 && d5 <= d6 {
        return c;
    }
    let vb = d5 * d2 - d1 * d6;
    if vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0 {
        return along(a, ac, d2 / (d2 - d6));
    }
    let va = d3 * d6 - d5 * d4;
    if va <= 0.0 && d4 - d3 >= 0.0 && d5 - d6 >= 0.0 {
        return along(b, minus(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6)));
    }
    let all = va + vb + vc;
    along(along(a, ab, vb / all), ac, vc / all)
}

fn minus(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|x| a[x] - b[x])
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|x| a[(x + 1) % 3] * b[(x + 2) % 3] - a[(x + 2) % 3] * b[(x + 1) % 3])
}

fn length(a: [f64; 3]) -> f64 {
    dot(a, a).sqrt()
}

fn unit(a: [f64; 3]) -> [f64; 3] {
    let long = length(a);
    a.map(|v| if long > 0.0 { v / long } else { 0.0 })
}
