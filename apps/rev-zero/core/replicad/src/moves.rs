//! How fast the surface of a part moves with a slider, measured.
//!
//! The model is built again a little to each side of a value, and each corner of each triangle asks the exact surface of
//! the new build how far it went along the outward normal (`cpp/gaps.cpp`). Two builds a side, one twice as far, give the
//! rate without the part that bends, and show a jump. What the surface does is then held against the volume of the
//! builds. It is an estimate and never a proved claim.

use std::collections::HashMap;
use std::collections::hash_map::Entry;

use crate::ffi::Corners;
pub use crate::moves_rules::Why;
use crate::moves_rules::{CLOSER, Found, Search, Seen, ASTRAY, UNEVEN, agree, counts, turns};
use crate::{Asked, Engine, Error, Mesh, Model, Part, Program};

/// What a slider does to one part, for a little less of it and for a little more. A size often stands just where the
/// shape changes its kind, so one side can have a rate when the other has none.
#[derive(Debug, Clone, PartialEq)]
pub struct Moves {
    pub below: Result<Speeds, Why>,
    pub above: Result<Speeds, Why>,
}

/// How fast the surface goes outwards when the value grows by 1.
#[derive(Debug, Clone, PartialEq)]
pub struct Speeds {
    /// For each triangle at its three corners, in mm for one unit of the value.
    pub speed: Vec<[f64; 3]>,
    /// From which to which value the part was found to keep its faces, on this side. Measured at a few places on the
    /// way. The rate itself may change on the way.
    pub holds: (f64, f64),
}

/// A slider to ask about.
pub struct Slider<'a> {
    pub value: f64,
    /// Nobody can set it beyond these.
    pub ends: (f64, f64),
    /// The values of the model with this one replaced, as [`Engine::run`] takes them.
    pub values: &'a dyn Fn(f64) -> String,
}

/// The triangles of a part, each corner found on the exact surface. One serves for every slider.
pub struct Surface {
    corners: Corners,
    areas: Vec<f64>,
    /// What the exact solid holds, in mm³.
    volume: f64,
}

impl Surface {
    /// The area of each triangle in mm², as seen along the outward normals of its corners. Sums over a tight round come out
    /// right with it, where the triangles' own areas are too large.
    pub fn areas(&self) -> &[f64] {
        &self.areas
    }
}

/// The first step, as a share of the value or of 1. Four times as long, a round of 1 mm that moves with a size of 90 mm was
/// 0.6% off; much shorter, what OpenCascade takes for one place would show.
const STEP: f64 = 2.5e-4;
/// How much shorter a step gets when the first one passed an edge.
const SHORTER: f64 = 1.0 / 16.0;
/// Below this, in mm, a surface did not move: OpenCascade takes points within 1e-7 mm for one.
const STILL: f64 = 1e-7;
/// To what share a volume is measured. Any coarser, and two builds that differ by a hair are measured differently.
const VOLUME: f64 = 1e-10;
/// The share of a volume that is rounding.
const ROUNDED: f64 = 1e-9;

impl Engine {
    /// `mesh` is what [`Engine::mesh`] gave for this one shape.
    pub fn surface(&self, part: &Part, mesh: &Mesh, stop: Asked<'_>) -> Result<Surface, Error> {
        let (corners, areas) = self.0.corners(&part.shape, mesh, stop)?;
        Ok(Surface { corners, areas, volume: self.volume(&part.shape, VOLUME)?.0 })
    }

    /// For each part of `model`, what the slider does to its surface. `surfaces` has one entry a part. Builds the model
    /// up to 16 times or so; steps that do not depend on the value are not made again.
    pub fn moves(
        &self,
        program: &Program,
        model: &Model,
        surfaces: &[Surface],
        slider: &Slider<'_>,
        stop: Asked<'_>,
    ) -> Result<Vec<Moves>, Error> {
        if surfaces.len() != model.parts.len() || !slider.value.is_finite() {
            return Err(Error::Failed("There are no triangles for each part".to_owned()));
        }
        let mut builds = Builds { engine: self, program, slider, stop, made: HashMap::new() };
        let mut parts = Vec::new();
        for (at, (part, surface)) in model.parts.iter().zip(surfaces).enumerate() {
            let own = Own { at, part, of: model.parts.len() };
            parts.push([builds.side(&own, surface, -1.0)?, builds.side(&own, surface, 1.0)?]);
        }
        let is_count = builds.is_count(model, [0, 1].map(|side| parts.iter().any(|part| turns(part[side].0))))?;
        let answer = |side: Side| if is_count { Err(Why::Counts) } else { side.1 };
        Ok(parts.into_iter().map(|[below, above]| Moves { below: answer(below), above: answer(above) }).collect())
    }
}

/// A part of the model as it is, and its place among the others.
struct Own<'a> {
    at: usize,
    part: &'a Part,
    of: usize,
}

type Side = (Found, Result<Speeds, Why>);

struct Builds<'a> {
    engine: &'a Engine,
    program: &'a Program,
    slider: &'a Slider<'a>,
    stop: Asked<'a>,
    /// By the bits of the value. `None` where the model does not build.
    made: HashMap<u64, Option<Model>>,
}

impl Builds<'_> {
    /// Builds the model at a value, once.
    fn make(&mut self, value: f64) -> Result<(), Error> {
        if let Entry::Vacant(new) = self.made.entry(value.to_bits()) {
            new.insert(match self.engine.run(self.program, &(self.slider.values)(value), self.stop) {
                Ok(model) => Some(model),
                Err(Error::Script { .. } | Error::Failed(_)) => None,
                Err(error) => return Err(error),
            });
        }
        Ok(())
    }

    /// The same part in the build at a value, or what is there instead.
    fn build(&mut self, own: &Own<'_>, value: f64) -> Result<Result<&Part, Seen>, Error> {
        self.make(value)?;
        let made = self.made.get(&value.to_bits()).and_then(Option::as_ref);
        let Some(made) = made else { return Ok(Err(Seen::Fails)) };
        let part = made.parts.get(own.at).filter(|part| made.parts.len() == own.of && part.title == own.part.title);
        Ok(part.ok_or(Seen::Other))
    }

    /// Whether the part has the faces of `structure` at a value.
    fn seen(&mut self, own: &Own<'_>, value: f64, structure: u64) -> Result<Seen, Error> {
        let engine = self.engine;
        Ok(match self.build(own, value)? {
            Err(seen) => seen,
            Ok(part) if part.name == own.part.name => Seen::Still,
            Ok(part) => if engine.0.structure(&part.shape)? == structure { Seen::Moved } else { Seen::Other },
        })
    }

    /// Whether the value counts something.
    fn is_count(&mut self, model: &Model, sides: [bool; 2]) -> Result<bool, Error> {
        let value = self.slider.value;
        if value.fract() != 0.0 || sides[0] == sides[1] {
            return Ok(false);
        }
        // Looked for away from 0, where there would be none.
        let (way, turns_up) = if value < 0.0 { (-1.0, sides[0]) } else { (1.0, sides[1]) };
        // Just past a count there is one more, and that lasts until the next.
        let (from, beside) =
            if turns_up { (1.0, self.whole(value + way * step(value, CLOSER))?) } else { (0.99, Some(self.faces(model)?)) };
        let almost = self.whole(value + way * from)? == beside;
        let after = self.whole(value + way * (from + 0.01))? == beside;
        Ok(counts(true, sides, almost, after))
    }

    /// How the faces of all parts hang together, at a value.
    fn whole(&mut self, value: f64) -> Result<Option<Vec<u64>>, Error> {
        self.make(value)?;
        let made = self.made.get(&value.to_bits()).and_then(Option::as_ref);
        made.map(|model| self.faces(model)).transpose()
    }

    fn faces(&self, model: &Model) -> Result<Vec<u64>, Error> {
        model.parts.iter().map(|part| self.engine.0.structure(&part.shape)).collect()
    }

    fn side(&mut self, own: &Own<'_>, surface: &Surface, way: f64) -> Result<Side, Error> {
        let engine = self.engine;
        let (value, stop) = (self.slider.value, self.stop);
        let step = |closer| step(value, closer);
        // A size that goes through 0 vanishes on the way and comes back inside out, with the same faces.
        let zero = if value * way < 0.0 { 0.0 } else { way * f64::INFINITY };
        let end = if way > 0.0 { self.slider.ends.1.min(zero) } else { self.slider.ends.0.max(zero) };
        let here = surface.volume;
        let (mut search, mut kept, mut first, mut second, mut structure) = (Search::START, value, None, None, 0);
        let found = loop {
            let away = match search {
                Search::Done(found) => break found,
                Search::First { closer } => step(closer),
                Search::Second { closer, .. } => 2.0 * step(closer),
                Search::Further { closer, out, .. } => 2.0 * step(closer) * 8_f64.powi(i32::from(out)),
            };
            let mut at = value + way * away;
            if way * (at - end) > 0.0 {
                // The end of the slider is still worth a look, once.
                if !matches!(search, Search::Further { .. }) || kept == end || end == 0.0 {
                    search = search.end();
                    continue;
                }
                at = end;
            }
            let (seen, even) = if let Search::Further { .. } = search {
                (self.seen(own, at, structure)?, false)
            } else {
                match self.build(own, at)? {
                    Err(seen) => (seen, false),
                    Ok(part) => {
                        let is_second = matches!(search, Search::Second { .. });
                        let own_structure = engine.0.structure(&part.shape)?;
                        let is_other = is_second && own_structure != structure;
                        structure = own_structure;
                        let gaps = if part.name == own.part.name {
                            Some(vec![[0.0; 3]; surface.areas.len()])
                        } else if is_other {
                            None
                        } else {
                            engine.0.gaps(&surface.corners, &part.shape, stop)?
                        };
                        match gaps {
                            None => (Seen::Other, false),
                            Some(gaps) => {
                                let seen = if largest(&gaps) <= STILL { Seen::Still } else { Seen::Moved };
                                let look = Look { gaps, more: engine.volume(&part.shape, VOLUME)?.0 - here };
                                let even = is_second && first.as_ref().is_some_and(|first| is_even(first, &look, &surface.areas, here));
                                if is_second { second = Some(look) } else { first = Some(look) }
                                (seen, even)
                            }
                        }
                    }
                }
            };
            if search.keeps(seen) {
                kept = at;
            }
            search = search.next(seen, even);
        };
        let Found::Rate { closer, .. } = found else {
            let Found::None(why) = found else { unreachable!() };
            return Ok((found, Err(why)));
        };
        let (Some(first), Some(second)) = (first, second) else { return Ok((Found::None(Why::Fails), Err(Why::Fails))) };
        let by = way * 2.0 * step(closer);
        // Exact for what grows with the square as well.
        let rate = |near: f64, far: f64| (4.0 * near - far) / by;
        let speed: Vec<[f64; 3]> = first.gaps.iter().zip(&second.gaps).map(|(near, far)| std::array::from_fn(|c| rate(near[c], far[c]))).collect();
        let (sum, all) = swept(&surface.areas, &speed);
        if !agree(sum, rate(first.more, second.more), [all, ASTRAY], ROUNDED * here.abs() / by.abs()) {
            return Ok((Found::None(Why::Volume), Err(Why::Volume)));
        }
        Ok((found, Ok(Speeds { speed, holds: (value.min(kept), value.max(kept)) })))
    }
}

fn step(value: f64, closer: u8) -> f64 {
    STEP * value.abs().max(1.0) * SHORTER.powi(i32::from(closer))
}

/// A part in a build beside the value.
struct Look {
    /// How far its surface is from where it was.
    gaps: Vec<[f64; 3]>,
    /// How much more volume it has.
    more: f64,
}

fn largest(gaps: &[[f64; 3]]) -> f64 {
    gaps.iter().flatten().fold(0.0, |most, gap| gap.abs().max(most))
}

/// Whether every corner and the volume went twice as far in the second build as in the first.
fn is_even(first: &Look, second: &Look, areas: &[f64], volume: f64) -> bool {
    let size = largest(&second.gaps);
    let mut corners = first.gaps.iter().flatten().zip(second.gaps.iter().flatten());
    corners.all(|(near, far)| agree(2.0 * near, *far, [size, UNEVEN], 4.0 * STILL))
        && agree(2.0 * first.more, second.more, [swept(areas, &second.gaps).1, UNEVEN], ROUNDED * volume.abs())
}

/// The volume that a surface sweeps, and how much it would be if none were taken away again.
fn swept(areas: &[f64], moved: &[[f64; 3]]) -> (f64, f64) {
    areas.iter().zip(moved).fold((0.0, 0.0), |(sum, all), (area, moved)| {
        (sum + area * moved.iter().sum::<f64>() / 3.0, all + area * moved.iter().map(|s| s.abs()).sum::<f64>() / 3.0)
    })
}
