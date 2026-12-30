//! Claims about what a model does and how it is made: a part that turns, slides or comes out, a tool that gets in, walls that
//! are thick enough and shapes that print without support. The model is laid so that the axis is the z axis, and the part that
//! moves is set to where it begins; then what is claimed is proved of the triangles as they lie there, in whole ticks.
//!
//! Nothing here decides: `moving.rs` and `made.rs` answer, by the proved checks. That a model is turned upright and rounded is trusted
//! (D526).

use super::ClaimAnswer;
use super::made::{Made, prints, thick};
use super::making::{Print, Square};
use super::moving::{Moved, Path, decide, gone_after};
use super::near::Tree;
use super::solid::read;
use super::space::{V, along, cross, inner, less, unit};
use super::triangles::{Mesh, P, TICKS};
use crate::inspect::Surface;
use crate::kernel::Stop;
use crate::names::written_number;
use crate::source::ParameterOverride;

/// The corners of a kernel are rounded, so a gap may be this much too small, in ticks.
const GIVE: i64 = 8;
/// A part that comes out begins this far off its seat, in millimetres, for there it touches.
pub(crate) const OFF_SEAT: f64 = 0.01;
/// Parts of an assembly that are taken apart.
const MOST_PARTS: usize = 60;
/// Flat pieces round a tool, which lie outside it, and how far its holder goes on.
const ROUND: usize = 48;
const HOLDER: f64 = 100.0;
/// A line goes through a wall when it is within 30 degrees of square to both sides.
const SQUARE: Square = Square { num: 3, den: 4 };
/// The first layer is pressed onto the bed, so what is this low lies on it.
const PRESSED: f64 = 0.02;

/// What came of it, and what else there is to say.
pub(super) type Done = (ClaimAnswer, String);

fn open(reason: impl Into<String>) -> Done {
    (ClaimAnswer::Open { reason: reason.into() }, String::new())
}

fn ticks(gap: f64) -> Result<i64, String> {
    if !(1e-3..=4_000.0).contains(&gap) {
        return Err("A gap has to be between a thousandth of a millimetre and four metres".to_owned());
    }
    Ok((gap * TICKS).round() as i64 - GIVE)
}

/// A place from which the model is seen: its middle, and what is along x, y and z there.
struct Frame {
    rows: [V; 3],
    at: V,
}

impl Frame {
    fn along_z(at: V, z: V) -> Option<Self> {
        let z = unit(z)?;
        // Along an axis nothing has to be rounded.
        let side = (0..3).min_by(|a, b| z[*a].abs().total_cmp(&z[*b].abs()))?;
        let x = unit(cross(std::array::from_fn(|axis| f64::from(axis == side)), z))?;
        Some(Self { rows: [x, cross(z, x), z], at })
    }

    fn laid(&self, p: V) -> V {
        let v = less(p, self.at);
        self.rows.map(|row| inner(row, v))
    }

    fn back(&self, p: V) -> V {
        self.rows.iter().zip(p).fold(self.at, |sum, (row, by)| along(sum, *row, by))
    }

    fn mesh(&self, surface: &Surface, moved: impl Fn(V) -> V) -> Result<Mesh, String> {
        // Only the corners that are used, for the others may be far away.
        let mut place = vec![u32::MAX; surface.verts.len()];
        let mut verts = Vec::new();
        let tris: Vec<[u32; 3]> = surface
            .tris
            .iter()
            .map(|tri| {
                tri.map(|corner| {
                    let own = &mut place[corner as usize];
                    if *own == u32::MAX {
                        *own = verts.len() as u32;
                        verts.push(moved(self.laid(surface.verts[corner as usize])));
                    }
                    *own
                })
            })
            .collect();
        read(&verts, &tris)
    }
}

/// The answer to a way that was looked at. `when` tells how far along it a share is.
fn told(moved: Moved, gap: f64, frame: &Frame, when: impl Fn(f64) -> (&'static str, String)) -> Done {
    match moved {
        Moved::Free => (ClaimAnswer::Kept, String::new()),
        Moved::Bump { at, close, share, .. } => {
            let (name, literal) = when(share);
            let values = vec![ParameterOverride { name: name.to_owned(), literal }];
            (ClaimAnswer::Broken { at: frame.back(at.map(|x| x / TICKS)).to_vec(), by: gap - close / TICKS, values }, String::new())
        }
        Moved::Open => open("It is too close to call"),
        Moved::Many => open("There is too much detail along the way"),
    }
}

fn rounded(value: f64) -> String {
    written_number((value * 1e3).round() / 1e3)
}

/// `b` turns about the line from `from` to `to`, seen along it as a screw goes in, from `start` to `end` degrees.
pub(super) fn hinge(a: &Surface, b: &Surface, [from, to]: [V; 2], [start, end]: [f64; 2], gap: f64, stop: &Stop, pieces: &mut usize) -> Result<Done, String> {
    let ticks = ticks(gap)?;
    if !(start.is_finite() && end.is_finite()) || (end - start).abs() < 1e-3 {
        return Err("It has to turn by some angle".to_owned());
    }
    let whole = (end - start).abs() >= 360.0;
    // A whole turn is half a turn each way.
    let ways = if whole { vec![180.0, -180.0] } else { vec![end - start] };
    for angle in ways {
        let axis = less(to, from).map(|x| x * f64::signum(angle));
        let frame = Frame::along_z(from, axis).ok_or("The two ends of the axis are in the same place")?;
        let first = (start * f64::signum(angle)).to_radians();
        let (sin, cos) = first.sin_cos();
        let still = Tree::new(frame.mesh(a, |p| p)?);
        let turned = Tree::new(frame.mesh(b, |p| if start == 0.0 { p } else { [cos * p[0] - sin * p[1], sin * p[0] + cos * p[1], p[2]] })?);
        let moved = decide(&still, &turned, ticks, Path::Turn { angle: angle.abs().to_radians(), back: false }, stop, pieces)?;
        let done = told(moved, gap, &frame, |share| ("the angle", format!("{}°", rounded(start + angle * share))));
        if done.0 != ClaimAnswer::Kept {
            return Ok(done);
        }
    }
    Ok((ClaimAnswer::Kept, String::new()))
}

/// `b` slides by a distance, straight.
pub(super) fn slide(a: &Surface, b: &Surface, by: V, gap: f64, stop: &Stop, pieces: &mut usize) -> Result<Done, String> {
    let ticks = ticks(gap)?;
    let long = inner(by, by).sqrt();
    let frame = Frame::along_z([0.0; 3], by).ok_or("It has to slide by some distance")?;
    let count = (long * TICKS).ceil() as i64;
    let moved = decide(&Tree::new(frame.mesh(a, |p| p)?), &Tree::new(frame.mesh(b, |p| p)?), ticks, Path::Slide { step: [0, 0, 1], count }, stop, pieces)?;
    Ok(told(moved, gap, &frame, |share| ("the way", format!("{} mm", rounded(long * share)))))
}

/// Out along `z` as they lie, and on for ever.
fn out_along_z(a: &Tree, b: &Tree, ticks: i64, stop: &Stop, pieces: &mut usize) -> Result<(Moved, f64), String> {
    const UP: P = [0, 0, 1];
    let count = gone_after(&a.mesh, &b.mesh, ticks, UP).ok_or("The way out is too long to be checked")?;
    Ok((decide(a, b, ticks, Path::Slide { step: UP, count }, stop, pieces)?, count as f64 / TICKS))
}

/// `b` comes out straight along `toward`, from a hundredth of a millimetre off its seat.
pub(super) fn way_out(a: &Surface, b: &Surface, toward: V, gap: f64, stop: &Stop, pieces: &mut usize) -> Result<Done, String> {
    let ticks = ticks(gap)?;
    let frame = Frame::along_z([0.0; 3], toward).ok_or("The way out needs a direction")?;
    let (still, moving) = (Tree::new(frame.mesh(a, |p| p)?), Tree::new(frame.mesh(b, |p| [p[0], p[1], p[2] + OFF_SEAT])?));
    let (moved, long) = out_along_z(&still, &moving, ticks, stop, pieces)?;
    Ok(told(moved, gap, &frame, |share| ("the way", format!("{} mm", rounded(OFF_SEAT + long * share)))))
}

fn named(way: V) -> String {
    const NAMES: [[&str; 2]; 3] = [["to the left (-x)", "to the right (+x)"], ["to the front (-y)", "to the back (+y)"], ["down (-z)", "up (+z)"]];
    let axis = (0..3).find(|axis| way[*axis].abs() > 0.999_999);
    axis.map_or_else(|| format!("along ({})", way.map(rounded).join(", ")), |axis| NAMES[axis][usize::from(way[axis] > 0.0)].to_owned())
}

/// Where the flat sides of a part look, those with the most area first, beside the axes.
fn faces_of(surface: &Surface) -> Vec<V> {
    let mut ways: Vec<(f64, V)> = Vec::new();
    for tri in &surface.tris {
        let [a, b, c] = tri.map(|corner| surface.verts[corner as usize]);
        let n = cross(less(b, a), less(c, a));
        let Some(mut way) = unit(n) else { continue };
        // Both ways are tried.
        if way.iter().find(|x| x.abs() > 1e-6).is_some_and(|x| *x < 0.0) {
            way = way.map(|x| -x);
        }
        let area = inner(n, n).sqrt();
        let is_new = ways.len() < 200;
        if let Some(known) = ways.iter_mut().find(|(_, other)| inner(*other, way) > 0.999_999) {
            known.0 += area;
        } else if is_new {
            ways.push((area, way));
        }
    }
    ways.sort_by(|a, b| b.0.total_cmp(&a.0));
    let beside = ways.into_iter().map(|(_, way)| way).filter(|way| way.iter().all(|x| x.abs() < 0.999_999));
    beside.take(2).flat_map(|way| [way, way.map(|x| -x)]).collect()
}

/// Take the model apart, one part after another, each straight out past those that are left.
pub(super) fn assembly(parts: &[(String, Surface)], gap: f64, stop: &Stop, pieces: &mut usize) -> Result<Done, String> {
    let ticks = ticks(gap)?;
    if parts.len() < 2 {
        return Err("The model is one piece, so there is nothing to put together".to_owned());
    }
    if parts.len() > MOST_PARTS {
        return Err(format!("It has {} parts, and no more than {MOST_PARTS} are looked at", parts.len()));
    }
    let axes = (0..6).map(|n| std::array::from_fn(|axis| if axis == 2 - n / 2 { 1.0 - f64::from(n as u8 % 2) * 2.0 } else { 0.0 }));
    let axes: Vec<V> = axes.collect();
    let ways: Vec<Vec<V>> = parts.iter().map(|(_, surface)| axes.iter().copied().chain(faces_of(surface)).collect()).collect();
    // As every part lies when it is seen along an axis, for that is asked most.
    let laid = |of: usize, frame: &Frame, off: f64| Ok::<_, String>(Tree::new(frame.mesh(&parts[of].1, |p| [p[0], p[1], p[2] + off])?));
    let mut left: Vec<usize> = (0..parts.len()).collect();
    let mut order: Vec<(usize, V)> = Vec::new();
    // What stands in the way of a part along one of its ways stands there until it is taken out itself.
    let mut blocked: Vec<Vec<Option<(usize, V)>>> = ways.iter().map(|ways| vec![None; ways.len()]).collect();
    let mut clear: Vec<Vec<Vec<bool>>> = ways.iter().map(|ways| vec![vec![false; parts.len()]; ways.len()]).collect();
    let mut still: Vec<Vec<Option<Tree>>> = axes.iter().map(|_| parts.iter().map(|_| None).collect()).collect();
    while left.len() > 1 {
        let mut found = None;
        'parts: for part in left.iter().copied() {
            for (n, way) in ways[part].iter().enumerate() {
                if blocked[part][n].is_some_and(|(by, _)| left.contains(&by)) {
                    continue;
                }
                blocked[part][n] = None;
                let frame = Frame::along_z([0.0; 3], *way).ok_or("The way out needs a direction")?;
                let moving = laid(part, &frame, OFF_SEAT)?;
                for other in left.iter().copied().filter(|other| *other != part) {
                    if clear[part][n][other] {
                        continue;
                    }
                    let own;
                    let tree = if n < axes.len() {
                        if still[n][other].is_none() {
                            still[n][other] = Some(laid(other, &frame, 0.0)?);
                        }
                        still[n][other].as_ref()
                    } else {
                        own = laid(other, &frame, 0.0)?;
                        Some(&own)
                    };
                    let Some(tree) = tree else { continue };
                    match out_along_z(tree, &moving, ticks, stop, pieces)?.0 {
                        Moved::Free => clear[part][n][other] = true,
                        Moved::Bump { at, .. } => {
                            blocked[part][n] = Some((other, frame.back(at.map(|x| x / TICKS))));
                            break;
                        }
                        Moved::Open | Moved::Many => {
                            blocked[part][n] = Some((other, [f64::NAN; 3]));
                            break;
                        }
                    }
                }
                if blocked[part][n].is_none() {
                    found = Some((part, *way));
                    break 'parts;
                }
            }
        }
        let Some((part, way)) = found else {
            let stuck: Vec<&str> = left.iter().map(|part| parts[*part].0.as_str()).collect();
            let first = left[0];
            let by = blocked[first].iter().flatten().next().map(|(by, at)| (parts[*by].0.as_str(), at));
            let by = by.map_or_else(String::new, |(by, at)| {
                let at = if at[0].is_nan() { String::new() } else { format!(" at ({})", at.map(rounded).join(", ")) };
                format!(". Straight up, {} runs into {by}{at}", parts[first].0)
            });
            return Ok(open(format!("No straight way out was found for any of these: {}{by}", stuck.join(", "))));
        };
        left.retain(|other| *other != part);
        order.push((part, way));
    }
    // Put together the other way round.
    let first = left.first().map_or("", |part| parts[*part].0.as_str());
    let steps: Vec<String> = order.iter().rev().map(|(part, way)| format!("{} comes in from the side that is {}", parts[*part].0, named(*way))).collect();
    Ok((ClaimAnswer::Kept, format!("Begin with {first}. Then {}.", steps.join("; then "))))
}

/// A cutter and its holder, pointing down with the tip in the middle, a little larger than round.
fn tool(diameter: f64, length: f64, holder: f64) -> Surface {
    let wide = |d: f64| d / 2.0 / (std::f64::consts::PI / ROUND as f64).cos();
    let rings = [(wide(diameter), 0.0), (wide(diameter), length), (wide(holder.max(diameter)) + 1e-3, length), (wide(holder.max(diameter)) + 1e-3, length + HOLDER)];
    let mut verts: Vec<V> = vec![[0.0; 3], [0.0, 0.0, length + HOLDER]];
    for (r, z) in rings {
        verts.extend((0..ROUND).map(|n| {
            let (sin, cos) = (std::f64::consts::TAU * n as f64 / ROUND as f64).sin_cos();
            [r * cos, r * sin, z]
        }));
    }
    let at = |ring: usize, n: usize| (2 + ring * ROUND + n % ROUND) as u32;
    let mut tris = Vec::new();
    for n in 0..ROUND {
        tris.push([0, at(0, n + 1), at(0, n)]);
        tris.push([1, at(3, n), at(3, n + 1)]);
        for ring in 0..3 {
            tris.push([at(ring, n), at(ring, n + 1), at(ring + 1, n)]);
            tris.push([at(ring, n + 1), at(ring + 1, n + 1), at(ring + 1, n)]);
        }
    }
    Surface { verts, tris }
}

/// A tool gets to `at` straight from the side that `toward` points to, and its holder touches nothing.
pub(super) fn reach(model: &Surface, at: V, toward: V, [diameter, length, holder]: [f64; 3], stop: &Stop, pieces: &mut usize) -> Result<Done, String> {
    const GAP: f64 = 0.002;
    if ![diameter, length, holder].iter().all(|size| (0.01..=2_000.0).contains(size)) {
        return Err("A tool has to have a diameter, a length and a holder of some size".to_owned());
    }
    let ticks = ticks(GAP)?;
    let frame = Frame::along_z(at, toward).ok_or("The tool needs a direction to come from")?;
    let own = tool(diameter, length, holder);
    let verts: Vec<V> = own.verts.iter().map(|p| [p[0], p[1], p[2] + OFF_SEAT]).collect();
    let moving = Tree::new(read(&verts, &own.tris)?);
    let (moved, long) = out_along_z(&Tree::new(frame.mesh(model, |p| p)?), &moving, ticks, stop, pieces)?;
    Ok(told(moved, GAP, &frame, |share| ("the way", format!("{} mm", rounded(OFF_SEAT + long * share)))))
}

/// No wall is thinner than `least`.
pub(super) fn walls(model: &Surface, least: f64, stop: &Stop, pieces: &mut usize) -> Result<Done, String> {
    if !(1e-3..=1_000.0).contains(&least) {
        return Err("A wall has to be between a thousandth of a millimetre and a metre thick".to_owned());
    }
    let own = Frame { rows: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], at: [0.0; 3] };
    let tree = Tree::new(own.mesh(model, |p| p)?);
    if !tree.mesh.is_closed() {
        return Err("The surface has holes or is folded, so it has no inside".to_owned());
    }
    Ok(match thick(&tree, SQUARE, (least * TICKS).round() as i64 - GIVE, stop, pieces)? {
        Made::Kept => (ClaimAnswer::Kept, String::new()),
        Made::Broken { at, thick } => (ClaimAnswer::Broken { at: at.map(|x| x / TICKS).to_vec(), by: least - thick / TICKS, values: Vec::new() }, String::new()),
        Made::Open { at } => open(format!("It is too close to call near ({})", at.map(|x| rounded(x / TICKS)).join(", "))),
    })
}

/// It prints without support, `up` away from the bed, when nothing leans out by more than `angle` degrees from upright.
pub(super) fn printed(model: &Surface, up: V, angle: f64, stop: &Stop, pieces: &mut usize) -> Result<Done, String> {
    if !(1.0..=85.0).contains(&angle) {
        return Err("An overhang has to be between 1 and 85 degrees from upright".to_owned());
    }
    let frame = Frame::along_z([0.0; 3], up).ok_or("It has to be printed some way up")?;
    let mesh = frame.mesh(model, |p| p)?;
    if !mesh.is_closed() {
        return Err("The surface has holes or is folded, so it has no inside".to_owned());
    }
    let low = mesh.faces.iter().flatten().map(|corner| mesh.corners[*corner as usize][2]).min().unwrap_or(0);
    // A slope of exactly the angle passes, though it is made of rounded numbers.
    let cos = (angle + 0.2).to_radians().cos();
    let print = Print { up: [0, 0, 1], bed: low + (PRESSED * TICKS) as i64, num: (cos * cos * 1_000.0).floor() as i64, den: 1_000 };
    let place = |at: V| frame.back(at.map(|x| x / TICKS));
    Ok(match prints(&mesh, &print, stop, pieces)? {
        Made::Kept => (ClaimAnswer::Kept, String::new()),
        Made::Broken { at, .. } => (ClaimAnswer::Broken { at: place(at).to_vec(), by: 0.0, values: Vec::new() }, String::new()),
        Made::Open { at } => open(format!("It is too close to call near ({})", place(at).map(rounded).join(", "))),
    })
}
