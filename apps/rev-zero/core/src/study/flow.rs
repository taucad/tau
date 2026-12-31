//! Air or water round a part, or through it. A stream with no opening to leave by comes at the part from far away; one that
//! has an opening goes through. What fills a part and spins at the start slows down in it.
//!
//! Nothing here decides: which way a stream goes, what may be asked of it and what a picture shows is in
//! `protocol/flowing.rs`, whether a limit is kept in `protocol/limits.rs`, and the grid and the range of an answer in the
//! engine's `flow/plan.rs`. This asks them, and turns a study into a flow and the flow into an answer.

use std::sync::Arc;

use super::on_grid::bounds;
use super::{
    Study, StudyCause, StudyCheck, StudyFault, StudyField, StudyFinding, StudyInside, StudyKeep, StudyLimit, StudyBound, StudyModel, StudyOff, StudyOutcome,
    StudyPart, StudyPartField, StudyPlace, StudyRange, StudySolve, StudySolved, StudySolver, StudySpot, StudyStuff, StudyTurn, StudyUnit, study_against,
    study_plan, study_refused, study_spot,
};
use crate::analysis::flow::plan::{self, Kind};
use crate::analysis::flow::{Duct, Ducted, Fluid, Opening, Pushed, Stream, Streamed, Whirl, sharp};
use crate::analysis::{Grid, Mesh, Refusal, Stop};
use crate::materials::{self, fluid};
use crate::{FieldHelp, ducted, streamed};
use crate::protocol::{FlowWay, LimitSide, flow_seen, within};

/// What flows when nobody has said.
const USUAL: &str = "air-20";
/// Bytes for each cube of the box.
const CUBE: u64 = 160;
/// Cubes across the part in a picture, at most.
const SHOWN: u32 = 24;
/// Cubes along what whirls, at most. With 32 of them 2% of its energy is not accounted for, and with 48 less than 1%.
const ACROSS: u32 = 40;
/// The drawing is cut into pieces this much shorter than the model is long.
const PIECES: f64 = 64.0;
/// How much of the box a picture shows, in widths of the part: before it, behind it and to each side.
const SEEN: [f64; 3] = [1.0, 3.0, 1.0];

/// Studies of flow, with the answers that are kept from one to the next.
pub struct StudyFlow {
    keep: StudyKeep<Ready, Arc<Flowed>>,
    bytes: u64,
}

/// What was asked of one mix, without the limits, so that another limit needs no new flow.
struct Flowed {
    findings: Vec<StudyFinding>,
    fields: Vec<StudyField>,
    check: StudyCheck,
    assumed: Vec<String>,
}

/// The parts as one surface, and the points of each that the picture has values for.
struct Ready {
    part: Mesh,
    points: Vec<(usize, Vec<[f64; 3]>)>,
}

struct Solver<'a> {
    study: &'a Study,
    model: &'a StudyModel<'a>,
    fluid: Fluid,
    longest: f64,
    cubes: u64,
    /// Without it the processor does every step.
    help: Option<&'a Arc<dyn FieldHelp>>,
    stop: &'a Stop,
}

impl StudyFlow {
    /// `bytes` are for the flow itself. What is kept takes little beside it.
    pub fn new(bytes: u64) -> Self {
        Self { keep: StudyKeep::new(bytes / 8), bytes }
    }

    /// Flows that were worked out since the start.
    pub fn count(&self) -> u32 {
        self.keep.count.solved
    }

    /// For a memory warning.
    pub fn clear(&mut self) {
        self.keep.clear();
    }

    /// Answers a study that [`super::study_problems`] finds nothing wrong with.
    pub fn answer(&mut self, study: &Study, model: &StudyModel, help: Option<&Arc<dyn FieldHelp>>, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
        if study.loads.is_empty() {
            return Err(StudyFault::one("Nothing flows. Add a load “stream” with its speed in m/s, such as [10, 0, 0] for wind towards the right."));
        }
        let way = way(study)?;
        if study.seconds.is_some() != way.is_over_time() {
            return Err(StudyFault::one(if way.is_over_time() {
                "What whirls slows down, so say with “seconds” how long to follow it."
            } else {
                "A stream goes on evenly, so it takes no “seconds”."
            }));
        }
        let is_through = way == FlowWay::Through;
        if let Some(load) = study.loads.iter().find(|load| !way.takes(load.on != StudyPlace::All)) {
            let name = &load.name;
            return Err(StudyFault::one(if way == FlowWay::Within {
                format!("load “{name}”: what is shut in turns as a whole, so leave “on” out.")
            } else if is_through {
                format!("load “{name}”: say with “on” where it goes into the part. For a stream round the part leave “held” out.")
            } else {
                format!("load “{name}”: a stream round the part comes from far away, so leave “on” out. For one through the part say with “open” where it leaves.")
            }));
        }
        let own = |what: &str| study.own.iter().any(|own| own.name == what);
        let has = |what: &str| way.measures().iter().any(|measure| measure.word() == what);
        if let Some(limit) = study.expect.iter().find(|limit| !own(&limit.what) && !has(&limit.what)) {
            let words = way.measures().iter().map(|measure| measure.word()).collect::<Vec<_>>().join(", ");
            let way = match way {
                FlowWay::Round => "round",
                FlowWay::Through => "through",
                FlowWay::Within => "inside",
            };
            return Err(StudyFault::one(format!("expect: a flow {way} a part has no “{}”. It has: {words}.", limit.what)));
        }
        let id = study.material.as_deref().unwrap_or(USUAL);
        let Some(made_of) = fluid(id) else {
            let all = materials::fluids().iter().map(|fluid| fluid.id).collect::<Vec<_>>().join(", ");
            return Err(StudyFault::one(format!("“material” is what flows, and “{id}” does not. There is: {all}.")));
        };
        let mut assumed = vec![];
        if study.material.is_none() {
            assumed.push(format!("Nobody has said what flows, so {} was taken.", lower(made_of.name)));
        }
        if study.grid.is_some() {
            assumed.push("How fine the grid is follows from the speed, so “grid” was not used.".into());
        }
        let [low, high] = bounds(model.looks_at().flat_map(|body| &body.shape.surface.points));
        let longest = (0..3).map(|a| high[a] - low[a]).fold(0.0, f64::max) / PIECES * 1e3;
        let flows = Fluid { density: made_of.density, viscosity: made_of.viscosity / made_of.density, sound: sound(made_of) };
        let solver = Solver { study, model, fluid: flows, longest, cubes: self.bytes / CUBE, help, stop };
        let places = study.held.iter().map(|held| &held.on).chain(study.loads.iter().map(|load| &load.on));
        let part = StudyPart {
            shape: model.name(),
            grid: 0.0,
            stuff: vec![StudyStuff { size: flows.viscosity, ratios: vec![flows.sound], density: flows.density }],
            places: places.map(|place| model.found(place)).collect(),
            judged_by: vec![],
            scripts: [0; 16],
            rest: [0; 16],
        };
        let plan = study_plan(study, &part);
        let answers = self.keep.answers(&plan, &solver)?;
        let mut outcome = StudyOutcome {
            study: plan.name(),
            findings: vec![],
            longest,
            fields: vec![],
            check: StudyCheck { imbalance: 0.0, residual: 0.0, off: None, steps: 0 },
            found: vec![],
            assumed,
        };
        for one in answers {
            let named = |finding: &StudyFinding| StudyFinding { mix: one.mix.clone(), ..finding.clone() };
            for finding in &one.answer.findings {
                let limits = study.expect.iter().filter(|limit| limit.what == finding.name).peekable();
                let before = outcome.findings.len();
                outcome.findings.extend(limits.map(|limit| StudyFinding { limit: Some(judged(finding, limit)), ..named(finding) }));
                if outcome.findings.len() == before {
                    outcome.findings.push(named(finding));
                }
            }
            outcome.fields.extend(one.answer.fields.iter().map(|field| StudyField { mix: one.mix.clone(), ..field.clone() }));
            let (all, check) = (&mut outcome.check, one.answer.check);
            all.imbalance = all.imbalance.max(check.imbalance);
            all.residual = all.residual.max(check.residual);
            all.steps += check.steps;
            for sentence in &one.answer.assumed {
                if !outcome.assumed.contains(sentence) {
                    outcome.assumed.push(sentence.clone());
                }
            }
        }
        Ok(outcome)
    }
}

/// Which way it goes, by what the study says.
fn way(study: &Study) -> Result<FlowWay, StudyFault> {
    let spins = study.loads.iter().filter(|load| load.what == StudyCause::Spin).count();
    FlowWay::of(study.held.len(), study.loads.len() - spins, spins)
        .ok_or_else(|| StudyFault::one("What spins at the start is shut in, so it takes no “stream” and no “open”."))
}

fn lower(name: &str) -> String {
    let mut letters = name.chars();
    letters.next().map_or(String::new(), |first| first.to_lowercase().chain(letters).collect())
}

/// How fast sound goes in it, in m/s. Only how near a flow comes to it matters, so for a liquid the least of water and oil
/// will do.
fn sound(fluid: &materials::Fluid) -> f64 {
    if fluid.density < 10.0 { 331.3 * (1.0 + fluid.temperature / 273.15).sqrt() } else { 1_400.0 }
}

/// Whether a limit is kept. With a range, all of it has to be on one side.
fn judged(finding: &StudyFinding, limit: &StudyLimit) -> super::StudyAgainst {
    let Some(StudyRange { lowest, highest }) = finding.range else { return study_against(finding.value, finding.off.whole(), limit) };
    let side = match limit.bound {
        StudyBound::Above => LimitSide::Above,
        StudyBound::Below => LimitSide::Below,
    };
    let met = within(lowest, highest, side, limit.value);
    super::StudyAgainst { bound: limit.bound, value: limit.value, met }
}

/// A number whose range was measured on parts with known answers: lowest, worked out, highest.
fn ranged(name: &str, unit: StudyUnit, [lowest, value, highest]: [f64; 3], is_known: bool) -> StudyFinding {
    let off = StudyOff { solver: None, grid: None };
    let range = is_known.then_some(StudyRange { lowest, highest });
    StudyFinding { name: name.into(), mix: None, value, unit, off, range, sure: range, at: None, limit: None }
}

/// A number of which nobody knows how far off it is.
fn unknown(name: &str, unit: StudyUnit, value: f64, at: Option<StudySpot>) -> StudyFinding {
    StudyFinding { at, ..ranged(name, unit, [value; 3], false) }
}

fn long(v: [f32; 3]) -> f32 {
    v.iter().map(|x| x * x).sum::<f32>().sqrt()
}

/// Reads a value at each of some points.
type Read<'a> = dyn Fn(&[[f64; 3]]) -> Vec<Option<f32>> + 'a;

/// A box of cubes of a flow, for a picture.
struct Shown<'a> {
    grid: &'a Grid,
    /// Turns the model into the axes of the grid.
    turn: [[f64; 3]; 3],
    solid: &'a dyn Fn(usize) -> bool,
    /// The first cube along each axis, and how many.
    from: [usize; 3],
    many: [usize; 3],
    /// Along each edge, how many are put into one.
    thinned: usize,
}

impl Shown<'_> {
    fn inside(&self, of: &dyn Fn(usize) -> f32) -> StudyInside {
        let n = self.grid.cells.map(|n| n as usize);
        let by = self.thinned;
        let shown = self.many.map(|many| (many / by).max(1));
        let mut values = Vec::with_capacity(4 * shown.iter().product::<usize>());
        for k in 0..shown[2] {
            for j in 0..shown[1] {
                for i in 0..shown[0] {
                    let (mut sum, mut count) = (0.0, 0u32);
                    for inner in 0..by * by * by {
                        let step = [inner % by, inner / by % by, inner / by / by];
                        let at: [usize; 3] = std::array::from_fn(|a| self.from[a] + [i, j, k][a] * by + step[a]);
                        let cube = at[0] + n[0] * (at[1] + n[1] * at[2]);
                        if (0..3).all(|a| at[a] < n[a]) && !(self.solid)(cube) {
                            sum += of(cube);
                            count += 1;
                        }
                    }
                    let value = if count == 0 { f32::NAN } else { sum / count as f32 };
                    values.extend(value.to_le_bytes());
                }
            }
        }
        let corner = std::array::from_fn(|a| self.grid.origin[a] + self.from[a] as f64 * self.grid.side);
        let [across, deep, high] = shown.map(|n| n as u32);
        StudyInside {
            across,
            deep,
            high,
            side: self.grid.side * by as f64 * 1e3,
            origin: study_spot(back(&self.turn, corner)),
            turn: turning(&self.turn),
            values,
        }
    }

    /// The middle of a cube, in the model.
    fn spot(&self, cube: usize) -> StudySpot {
        let [x, y, _] = self.grid.cells.map(|n| n as usize);
        let at = [cube % x, cube / x % y, cube / x / y];
        study_spot(back(&self.turn, std::array::from_fn(|a| self.grid.origin[a] + (at[a] as f64 + 0.5) * self.grid.side)))
    }

    /// The cube with the highest speed, among those of the picture.
    fn fastest(&self, speeds: &[[f32; 3]]) -> (usize, f64) {
        let [x, y, _] = self.grid.cells.map(|n| n as usize);
        let is_shown = |cube: &usize| {
            let at = [cube % x, cube / x % y, cube / x / y];
            (0..3).all(|a| (self.from[a]..self.from[a] + self.many[a]).contains(&at[a])) && !(self.solid)(*cube)
        };
        let most = (0..speeds.len()).filter(is_shown).max_by(|a, b| long(speeds[*a]).total_cmp(&long(speeds[*b]))).unwrap_or(0);
        (most, f64::from(speeds.get(most).map_or(0.0, |speed| long(*speed))))
    }
}

/// Undoes a turn.
fn back(turn: &[[f64; 3]; 3], v: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|a| (0..3).map(|row| turn[row][a] * v[row]).sum())
}

/// What undoes a turn, as a quaternion. `None` for no turn at all.
fn turning(turn: &[[f64; 3]; 3]) -> Option<StudyTurn> {
    // The columns of what undoes it are the rows of the turn.
    let m = |row: usize, column: usize| turn[column][row];
    let trace = m(0, 0) + m(1, 1) + m(2, 2);
    if trace > 3.0 - 1e-12 {
        return None;
    }
    // From the largest of the four, so that nothing is divided by a small number.
    let squares = [1.0 + trace, 1.0 + 2.0 * m(0, 0) - trace, 1.0 + 2.0 * m(1, 1) - trace, 1.0 + 2.0 * m(2, 2) - trace];
    let largest = (0..4).max_by(|a, b| squares[*a].total_cmp(&squares[*b])).unwrap_or(0);
    let twice = squares[largest].sqrt();
    let half = 0.5 / twice;
    let [w, x, y, z] = match largest {
        0 => [0.5 * twice, (m(2, 1) - m(1, 2)) * half, (m(0, 2) - m(2, 0)) * half, (m(1, 0) - m(0, 1)) * half],
        1 => [(m(2, 1) - m(1, 2)) * half, 0.5 * twice, (m(0, 1) + m(1, 0)) * half, (m(0, 2) + m(2, 0)) * half],
        2 => [(m(0, 2) - m(2, 0)) * half, (m(0, 1) + m(1, 0)) * half, 0.5 * twice, (m(1, 2) + m(2, 1)) * half],
        _ => [(m(1, 0) - m(0, 1)) * half, (m(0, 2) + m(2, 0)) * half, (m(1, 2) + m(2, 1)) * half, 0.5 * twice],
    };
    Some(StudyTurn { x, y, z, w })
}

impl Solver<'_> {
    fn field(&self, ready: &Ready, (name, unit): (&str, StudyUnit), at: &Read, inside: StudyInside) -> StudyField {
        let mut parts = vec![StudyPartField { on_surface: vec![], moves: None }; self.model.bodies.len()];
        for (body, points) in &ready.points {
            // Where two parts touch nothing flows.
            parts[*body].on_surface = at(points).into_iter().flat_map(|value| value.unwrap_or(0.0).to_le_bytes()).collect();
        }
        StudyField { name: name.into(), mix: None, unit, top: None, frames: 1, parts, inside: Some(inside) }
    }

    fn round(&self, ready: &Ready, times: &[f64]) -> Result<Flowed, StudyFault> {
        let mut speed = [0.0; 3];
        for (load, times) in self.study.loads.iter().zip(times) {
            speed = std::array::from_fn(|a| speed[a] + times * load.amount[a]);
        }
        if speed == [0.0; 3] {
            return Err(StudyFault::one("The streams cancel each other, so nothing flows."));
        }
        let is_sharp = sharp(&ready.part, speed);
        let stream = Stream { part: &ready.part, fluid: self.fluid, speed, sharp: is_sharp, cubes: self.cubes };
        let found = streamed(&stream, self.help, self.stop).map_err(|refusal| refused(&refusal, false))?;
        let Streamed { choice, drag, settled, unaccounted, steps, grid, turn, speeds, pressure, fill, .. } = &found;
        let is_fast = choice.kind == Kind::Fast;
        let solid = fill.everywhere(grid);
        let across = f64::from(choice.across);
        let n = grid.cells.map(|n| n as usize);
        // The part begins four widths behind the start of the box, and stands in the middle across it.
        let of = |widths: f64| (widths * across) as usize;
        let [low, high] = bounds(fill.cubes.iter().map(|c| [*c as usize % n[0], *c as usize / n[0] % n[1], *c as usize / n[0] / n[1]].map(|v| v as f64)).collect::<Vec<_>>().iter());
        let room = [[of(SEEN[0]), of(SEEN[1])], [of(SEEN[2]); 2], [of(SEEN[2]); 2]];
        let seen: [[usize; 2]; 3] = std::array::from_fn(|a| flow_seen(n[a], [low[a] as usize, high[a] as usize], room[a]));
        let thinned = plan::thinned(choice.across, SHOWN) as usize;
        let is_solid = |cube: usize| solid[cube] >= 0.5;
        let shown = Shown { grid, turn: *turn, solid: &is_solid, from: seen.map(|s| s[0]), many: seen.map(|s| s[1]), thinned };
        let (at, most) = shown.fastest(speeds);
        // The push across the stream.
        let along: f64 = (0..3).map(|a| found.force[a] * turn[0][a]).sum();
        let lift = (found.force.iter().map(|f| f * f).sum::<f64>() - along * along).max(0.0).sqrt();
        let findings = vec![
            ranged("drag", StudyUnit::Newton, *drag, is_fast || *settled),
            unknown("lift", StudyUnit::Newton, lift, None),
            unknown("fastest", StudyUnit::MetrePerSecond, most, Some(shown.spot(at))),
        ];
        let (fast, press) = (|cube: usize| long(speeds[cube]), |cube: usize| pressure[cube]);
        let fields = vec![
            self.field(ready, ("pressure", StudyUnit::Pascal), &|points| found.at_surface(points, &press), shown.inside(&press)),
            self.field(ready, ("fastest", StudyUnit::MetrePerSecond), &|points| found.at_surface(points, &fast), shown.inside(&fast)),
        ];
        let mut assumed = vec!["The stream comes evenly from far away, and nothing else stands near the part.".into()];
        if is_fast {
            let shape = if is_sharp { "a box" } else { "a ball" };
            assumed.push(format!("It is too fast to follow each whirl, so the drag is a range. How wide it is was measured on {shape}."));
        } else if !settled {
            assumed.push("The drag still changed when the time was up, so nobody knows how far off it is.".into());
        }
        let check = StudyCheck { imbalance: unaccounted[1].abs(), residual: unaccounted[0].abs(), off: None, steps: *steps as u32 };
        Ok(Flowed { findings, fields, check, assumed })
    }

    /// What fills the part and whirls in it.
    fn within(&self, ready: &Ready, times: &[f64]) -> Result<Flowed, StudyFault> {
        let mut turns = [0.0; 3];
        for (load, times) in self.study.loads.iter().zip(times) {
            turns = std::array::from_fn(|a| turns[a] + times * load.amount[a] * std::f64::consts::TAU / 60.0);
        }
        if turns == [0.0; 3] {
            return Err(StudyFault::one("The turns cancel each other, so nothing whirls."));
        }
        let seconds = self.study.seconds.unwrap_or(1.0);
        let whirl = Whirl { part: &ready.part, fluid: self.fluid, turns, seconds, across: ACROSS.min(self.cubes.isqrt().isqrt() as u32), moments: 1 };
        let found = whirl.run(self.stop).map_err(|refusal| match refusal {
            Refusal::TooFast => StudyFault::one("It whirls too fast for how thin it is, so it breaks up into whirls smaller than a cube. Try a slower spin or a thicker fluid."),
            other => study_refused(&other),
        })?;
        let (Some(first), Some(last)) = (found.moments.first(), found.moments.last()) else { return Err(StudyFault::one("Nothing whirls.")) };
        let unpaid = found.unpaid().unwrap_or(1.0).abs();
        let left = last.energy / first.energy;
        let is_solid = |cube: usize| found.solid[cube] >= 0.5;
        let turn = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        let many = found.grid.cells.map(|n| n as usize);
        let shown = Shown { grid: &found.grid, turn, solid: &is_solid, from: [0; 3], many, thinned: plan::thinned(ACROSS, SHOWN) as usize };
        let (at, most) = shown.fastest(&last.speeds);
        let fast = |cube: usize| long(last.speeds[cube]);
        // The cube just inside of the surface.
        let beside = |points: &[[f64; 3]]| {
            let middle: [f64; 3] = std::array::from_fn(|a| found.grid.origin[a] + 0.5 * f64::from(found.grid.cells[a]) * found.grid.side);
            let cube = |p: &[f64; 3]| -> [usize; 3] {
                std::array::from_fn(|a| {
                    let inward = 0.5 * found.grid.side * (middle[a] - p[a]).signum();
                    ((p[a] + inward - found.grid.origin[a]) / found.grid.side).clamp(0.0, f64::from(found.grid.cells[a] - 1)) as usize
                })
            };
            points.iter().map(|p| cube(p)).map(|[i, j, k]| Some(fast(i + many[0] * (j + many[1] * k)))).collect()
        };
        let findings = vec![
            ranged("left", StudyUnit::Times, [(left - unpaid).max(0.0), left, (left + unpaid).min(1.0)], true),
            unknown("fastest", StudyUnit::MetrePerSecond, most, Some(shown.spot(at))),
        ];
        let fields = vec![self.field(ready, ("fastest", StudyUnit::MetrePerSecond), &beside, shown.inside(&fast))];
        let share = |energy: f64| 100.0 * energy / first.energy;
        let assumed = vec![
            "It turns as one piece at the start, and is counted from when its outermost eighth has slowed. The walls stand still.".into(),
            format!(
                "Of the energy it had, {:.1}% is left, its thickness turned {:.1}% into heat, and carrying itself along took up {:.2}%, which should be nothing. {:.1}% is not accounted for.",
                share(last.energy),
                share(last.lost),
                share(last.passed),
                100.0 * unpaid
            ),
        ];
        let check = StudyCheck { imbalance: unpaid, residual: (last.passed / first.energy).abs(), off: None, steps: found.steps as u32 };
        Ok(Flowed { findings, fields, check, assumed })
    }

    fn through(&self, ready: &Ready, times: &[f64]) -> Result<Flowed, StudyFault> {
        let study = self.study;
        let places: Vec<&StudyPlace> = study.held.iter().map(|held| &held.on).chain(study.loads.iter().map(|load| &load.on)).collect();
        let called = |at: usize| match at.checked_sub(study.held.len()) {
            None => format!("held {}", at + 1),
            Some(load) => format!("load “{}”", study.loads[load].name),
        };
        let found = self.model.places(&places, &called, self.longest / 1e3)?;
        let mut openings = vec![];
        for (i, (place, surface)) in places.iter().zip(&found).enumerate() {
            let pushed = match i.checked_sub(study.held.len()) {
                None => None,
                Some(load) if times[load] == 0.0 => return Err(StudyFault::one(format!("The mix leaves the load “{}” out, and then nobody knows what is at that opening.", study.loads[load].name))),
                Some(load) => Some(Pushed::Stream(std::array::from_fn(|a| times[load] * study.loads[load].amount[a]))),
            };
            openings.push(Opening { at: middle(place, surface), pushed });
        }
        let duct = Duct { part: &ready.part, fluid: self.fluid, openings: &openings, cubes: self.cubes };
        let found = ducted(&duct, self.help, self.stop).map_err(|refusal| refused(&refusal, true))?;
        let Ducted { across, pressure, settled, unaccounted, steps, grid, speeds, pressures, solid, .. } = &found;
        let loss = pressure.iter().zip(&openings).filter(|(_, opening)| opening.pushed.is_some()).fold(f64::NEG_INFINITY, |most, (p, _)| most.max(*p));
        let is_solid = |cube: usize| solid[cube];
        let turn = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        // Without the straight pieces that were put before and behind the part.
        let [low, high] = bounds(ready.part.points.iter());
        let cube = |a: usize, at: f64| ((at - grid.origin[a]) / grid.side).round().clamp(0.0, f64::from(grid.cells[a])) as usize;
        let from: [usize; 3] = std::array::from_fn(|a| cube(a, low[a]));
        let many = std::array::from_fn(|a| cube(a, high[a]) - from[a]);
        let shown = Shown { grid, turn, solid: &is_solid, from, many, thinned: plan::thinned(*across, SHOWN) as usize };
        let (at, most) = shown.fastest(speeds);
        let [lowest, highest] = plan::range(Kind::Fine, true).map(|share| f64::from(share) / 100.0 * loss);
        let findings = vec![
            ranged("pressure_loss", StudyUnit::Pascal, [lowest.min(highest), loss, lowest.max(highest)], *settled),
            unknown("fastest", StudyUnit::MetrePerSecond, most, Some(shown.spot(at))),
        ];
        let (fast, press) = (|cube: usize| long(speeds[cube]), |cube: usize| pressures[cube]);
        let fields = vec![
            self.field(ready, ("pressure_loss", StudyUnit::Pascal), &|points| found.at_walls(points, &press), shown.inside(&press)),
            self.field(ready, ("fastest", StudyUnit::MetrePerSecond), &|points| found.at_walls(points, &fast), shown.inside(&fast)),
        ];
        let mut assumed = vec!["The stream comes in evenly over the opening, and leaves into the open.".into()];
        if !settled {
            assumed.push("The pressure still changed when the time was up, so nobody knows how far off it is.".into());
        }
        Ok(Flowed { findings, fields, check: StudyCheck { imbalance: unaccounted[1].abs(), residual: unaccounted[0].abs(), off: None, steps: *steps as u32 }, assumed })
    }
}

/// The middle of an opening: the point that a study names, or the middle of the surface round the hole.
fn middle(place: &StudyPlace, surface: &Mesh) -> [f64; 3] {
    if let StudyPlace::Near { x, y, z, .. } = place {
        return [x / 1e3, y / 1e3, z / 1e3];
    }
    let [low, high] = bounds(surface.points.iter());
    std::array::from_fn(|a| 0.5 * (low[a] + high[a]))
}

/// Why there is no flow, in a sentence for people.
fn refused(refusal: &Refusal, is_through: bool) -> StudyFault {
    StudyFault::one(match refusal {
        Refusal::TooFast if is_through => "It is too fast for its width. How far off a whirling flow in a channel would be has not been measured, so there is no answer. Try a slower stream or a thicker fluid.",
        Refusal::TooFast => "The stream is faster than three tenths of the speed of sound. Air is squeezed then, which the app cannot work out.",
        Refusal::TooLarge => "The part is too long and thin for the memory there is.",
        Refusal::Blocked => "No channel leads from one opening to the other. Name the middle of each hole as a point, with “within”.",
        Refusal::Outside => "An opening is not at an outer side of the part. A channel has to end flat at one side of the box round the part.",
        _ => return study_refused(refusal),
    })
}

impl StudySolver for Solver<'_> {
    type Ready = Ready;
    type Answer = Arc<Flowed>;
    type Error = StudyFault;

    fn prepare(&self) -> Result<Ready, StudyFault> {
        let mut part = Mesh::default();
        for body in self.model.looks_at() {
            let first = part.points.len() as u32;
            part.points.extend(&body.shape.surface.points);
            part.triangles.extend(body.shape.surface.triangles.iter().map(|t| t.map(|c| c + first)));
        }
        let points = |at: &usize| (*at, self.model.bodies[*at].drawn(self.longest).surface.points);
        Ok(Ready { part, points: self.model.looked.iter().map(points).collect() })
    }

    fn solve(&self, ready: &Ready, what: &StudySolve, _: Option<&Arc<Flowed>>, _: f64) -> Result<StudySolved<Arc<Flowed>>, StudyFault> {
        let StudySolve::Whole { times } = what else { return Err(StudyFault::one("Streams cannot be added up.")) };
        let flowed = match way(self.study)? {
            FlowWay::Within => self.within(ready, times)?,
            FlowWay::Round => self.round(ready, times)?,
            FlowWay::Through => self.through(ready, times)?,
        };
        let bytes = flowed.fields.iter().map(|field| field.parts.iter().map(|part| part.on_surface.len()).sum::<usize>() + field.inside.as_ref().map_or(0, |inside| inside.values.len())).sum::<usize>();
        // How far off it is stands in each finding.
        Ok(StudySolved { answer: Arc::new(flowed), bytes: bytes as u64 + 1_000, off: 0.0, size: 1.0 })
    }

    fn add(&self, _: &Ready, parts: &[(&Arc<Flowed>, f64)]) -> Result<(Arc<Flowed>, f64), StudyFault> {
        let one = parts.iter().find(|(_, times)| *times != 0.0).ok_or_else(|| StudyFault::one("Nothing flows."))?;
        Ok((Arc::clone(one.0), 1.0))
    }
}
