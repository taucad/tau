//! Works out what happens to a part when what holds it shakes, gets a knock, or falls and stops: how hard each place of it
//! is shaken, how far it bends, and whether it takes that.
//!
//! The part answers with its tones ([`crate::analysis::Modes`]), and what the tones that were not looked for add is taken as
//! if they followed at once. So the movement of every place is known at every moment. At the worst one, its own mass pulls
//! at the part like a load, and with that load it is looked at as closely as in a study of strength.
//!
//! Nothing here decides: how long to follow, and what the tones that are missing can do, is in [`rules`].

use std::sync::Arc;

use super::ring::{beginning, first_side, part};
use super::solid::{study_is_held, study_loaded, study_stuff, study_times};
use super::strength::{Failed, OnGrid};
use super::{
    Study, StudyCause, StudyCheck, StudyFault, StudyFinding, StudyHeld, StudyHold, StudyKind, StudyLoad, StudyModel, StudyOff, StudyOutcome,
    StudyPart, StudyUnit, rules, study_against, study_plan_whole, study_refused, study_spot, study_sure,
};
use crate::analysis::rules::still_off;
use crate::analysis::{Answer, Grid, Load, Modes, Physics, Problem, Refusal, Runner, Stop, Swing, inside, near, rings, solve};
use crate::strength::{Lasts, Loaded, Strength, Stuff, Swings, wider};

/// Tones that the movement is added up from.
const TONES: usize = 6;
/// More than this makes a study slow and hardly better.
const BYTES: u64 = 256 << 20;
/// The same for the closer look at the worst moment, which has a finer grid at the hardest place.
const LOOK: u64 = 24 << 20;
/// Grids at most, each with cubes half as large as the one before.
const LEVELS: usize = 5;
/// Places that are followed through every moment: those that can be stressed, or moved, most.
const FOLLOWED: usize = 500;
/// What a gram weighs is this many times its mass, in m/s².
const WEIGHT: f64 = 9.81;

/// Studies of shaking and knocks. The tones of the last part are kept, so that another motor costs little.
pub struct StudyShake {
    kept: Option<(u64, Arc<Tones>)>,
    bytes: u64,
}

/// The part on one grid, and what it rings at there.
struct Level {
    problem: Problem,
    modes: Modes,
}

struct Tones {
    /// The last two grids, the finest first.
    levels: Vec<Level>,
    /// How far off the lowest tone is, by the grid.
    off: Option<f64>,
    steps: u32,
}

/// How the part hangs back when its holder is pushed along `way` with 1 m/s² and never stops. That is what every tone does
/// together.
struct Hangs {
    way: [f64; 3],
    bends: Vec<f64>,
    stress: Vec<[f64; 6]>,
}

/// One grid while a study is answered.
struct Followed<'a> {
    level: &'a Level,
    /// The stress of each tone, cube by cube.
    stress: Vec<Vec<[f64; 6]>>,
    /// A motor and the next one often shake the same way.
    hangs: Option<Hangs>,
}

/// What the holder does. `way` is in m/s² at its peak.
#[derive(Clone, Copy)]
enum Goes {
    /// So many times a second for ever. `None` for the worst of all.
    ToAndFro { way: [f64; 3], hertz: Option<f64> },
    /// Once, as half a wave of so many seconds.
    Once { way: [f64; 3], seconds: f64 },
}

/// One moment: how hard the holder is pushed then, as a share of its peak, and how far each tone is from rest.
#[derive(Clone)]
struct Moment {
    push: f64,
    at: Vec<f64>,
}

/// The worst of all moments.
struct Worst {
    /// How hard the hardest cube is stressed, by [`Stuff::hard`].
    hard: f64,
    moment: Moment,
    /// How far it bends at its furthest, in metres.
    far: f64,
    /// How much further that is than at `moment`.
    further: f64,
    /// The hardest that any place is shaken, in m/s², and where.
    felt: (f64, [f64; 3]),
    /// See [`rules::left_out`].
    left_out: Option<f64>,
    hertz: Option<f64>,
}

struct Asked<'a> {
    study: &'a Study,
    /// The same without what shakes it, for the surface.
    still: Study,
    model: &'a StudyModel<'a>,
    stuff: &'a Stuff,
    runner: &'a dyn Runner,
    stop: &'a Stop,
}

impl StudyShake {
    /// `bytes` are for the grids.
    pub fn new(bytes: u64) -> Self {
        Self { kept: None, bytes: (bytes / 2).min(BYTES) }
    }

    /// For a memory warning.
    pub fn clear(&mut self) {
        self.kept = None;
    }

    /// Answers a study that [`super::study_problems`] finds nothing wrong with.
    pub fn answer(&mut self, study: &Study, model: &StudyModel, runner: &dyn Runner, stop: &Stop) -> Result<StudyOutcome, StudyFault> {
        if !study_is_held(study) {
            return Err(StudyFault::one("Nothing holds the part, so nothing can shake it. Say in “held” where it is fixed, or on what it lands."));
        }
        if study.loads.is_empty() {
            return Err(StudyFault::one("Nothing shakes the part. Say in “loads” what does."));
        }
        let mut assumed = vec![];
        let (stuff, made_of) = study_stuff(study, model.single()?, &mut assumed)?;
        let given = study.held.iter().find(|held| held.how == StudyHold::Fades).and_then(|held| held.amount.first().copied());
        let damping = given.unwrap_or(rules::usual_damping(made_of.damping));
        let held: Vec<StudyHeld> = study.held.iter().filter(|held| held.how != StudyHold::Fades).cloned().collect();
        let still = Study { held, loads: vec![], mixes: vec![], expect: vec![], own: vec![], pictures: vec![], ..study.clone() };
        let asked = Asked { study, still, model, stuff: &stuff, runner, stop };

        let of = part(&asked.still, model, Some(&stuff));
        let key = study_plan_whole(&Study { kind: StudyKind::Tones, name: String::new(), ..asked.still.clone() }, &of).name();
        let tones = match &self.kept {
            Some((kept, tones)) if *kept == key => Arc::clone(tones),
            _ => {
                self.kept = None;
                let tones = Arc::new(asked.tones(self.bytes)?);
                self.kept = Some((key, Arc::clone(&tones)));
                tones
            }
        };
        assumed.push("What holds the part moves as one piece and does not give way. Its own weight and any other load are left out.".into());
        if study.held.iter().any(|held| held.how == StudyHold::Weighs) {
            assumed.push("What is fixed to the part is heavy and does not stiffen it.".into());
        }
        if given.is_none() {
            assumed.push(format!("Nobody has said how fast it stops swinging, so {}% was taken, as is usual for {} that is screwed on.", three(100.0 * damping), made_of.name));
        }
        if study.loads.iter().any(|load| load.what == StudyCause::Fall) {
            assumed.push("What holds the part lands flat and does not jump up again.".into());
        }
        let across = stuff.across.and_then(|across| across.breaks);
        let judged_by = [stuff.yields, stuff.breaks, across].into_iter().map(|v| v.unwrap_or(-1.0));
        let whole = StudyPart { places: places(study, &of), judged_by: judged_by.chain(stuff.trials.iter().flatten().copied()).collect(), ..of };
        asked.outcome(study_plan_whole(study, &whole).name(), &tones, damping, given.is_some(), assumed).map_err(StudyFault::from)
    }
}

/// One for each way to hold it and each load, as a plan wants them. What `part` found is for the holds that are places.
fn places(study: &Study, part: &StudyPart) -> Vec<Option<super::StudyName>> {
    let mut found = part.places.iter().copied();
    let held = study.held.iter().map(|held| if held.how == StudyHold::Fades { None } else { found.next().flatten() }).collect::<Vec<_>>();
    held.into_iter().chain(study.loads.iter().map(|_| None)).collect()
}

/// What a load does to the holder, `times` as hard as it is written.
fn goes(load: &StudyLoad, times: f64) -> Option<Goes> {
    let [x, y, z, ref last @ ..] = load.amount[..] else { return None };
    let last = last.first().copied().unwrap_or(0.0);
    let way = [x, y, z].map(|v| v * times);
    match load.what {
        StudyCause::Shake => Some(Goes::ToAndFro { way, hertz: Some(last) }),
        StudyCause::Sweep => Some(Goes::ToAndFro { way, hertz: None }),
        StudyCause::Knock => Some(Goes::Once { way, seconds: last / 1e3 }),
        StudyCause::Fall => {
            let seconds = last / 1e3;
            let far = way.iter().map(|v| v * v).sum::<f64>().sqrt() / 1e3;
            // Its speed goes to nothing under half a wave, and the push is against the fall.
            let most = rules::stops_with((2.0 * WEIGHT * far).sqrt(), seconds);
            Some(Goes::Once { way: way.map(|v| -v / 1e3 / far * most), seconds })
        }
        _ => None,
    }
}

impl Asked<'_> {
    /// Goes from grid to grid until the lowest tone stays where it is.
    fn tones(&self, bytes: u64) -> Result<Tones, StudyFault> {
        let sides: Vec<f64> = match self.study.grid {
            Some(side) => vec![side / 500.0, side / 1e3],
            None => {
                let first = first_side(self.model)?;
                (0..LEVELS).map(|level| first / f64::from(1 << level)).collect()
            }
        };
        let enough = self.study.accuracy / 2.0;
        let (mut last, mut before): (Option<Level>, Option<Level>) = (None, None);
        let (mut off, mut stepped, mut steps, mut needs) = (None, None, 0, 0);
        for (at, side) in sides.iter().enumerate() {
            if last.is_some() && self.study.grid.is_none() && !rules::has_room_for_finer(needs, bytes) {
                break;
            }
            let level = match self.level(*side, enough / 4.0) {
                Ok(level) => level,
                Err(Failed::Refused(Refusal::Empty)) if at + 1 < sides.len() => continue,
                Err(Failed::Refused(Refusal::TooLarge)) if last.is_some() => break,
                Err(failed) => return Err(failed.into()),
            };
            (steps, needs) = (steps + level.modes.steps, level.problem.needs_for_modes(TONES));
            let lowest = |level: &Level| level.modes.found.first().map(|mode| mode.hertz());
            let now = last.as_ref().and_then(lowest).zip(lowest(&level)).map(|(old, new)| (new / old - 1.0).abs());
            off = now.map(|now| still_off(now, stepped));
            stepped = now;
            before = last.replace(level);
            if rules::is_settled(before.as_ref().map(|b| b.modes.found.len()), last.as_ref().map_or(0, |l| l.modes.found.len()), off, enough, at + 1) {
                break;
            }
        }
        let last = last.filter(|level| !level.modes.found.is_empty()).ok_or_else(|| study_refused(&Refusal::Empty))?;
        Ok(Tones { levels: std::iter::once(last).chain(before).collect(), off, steps })
    }

    fn level(&self, side: f64, good: f64) -> Result<Level, Failed> {
        let loaded = study_loaded(&self.still, self.model, self.stuff, side)?;
        let [low, high] = self.model.single()?.shape.bounds();
        let grid = beginning(low, high, side)?;
        let problem = loaded.with(&[]).snapped(&grid).on(&grid)?;
        let modes = rings(&problem, &[self.stuff.density], &loaded.masses(&grid, &problem.fill)?, TONES, 2.0 * good, self.runner, self.stop)?;
        Ok(Level { problem, modes })
    }

    fn followed<'l>(&self, level: &'l Level) -> Result<Followed<'l>, Failed> {
        let stress = level.modes.found.iter().map(|mode| stress(level, &mode.shape)).collect::<Result<_, _>>()?;
        Ok(Followed { level, stress, hangs: None })
    }

    fn hangs(&self, level: &Level, way: [f64; 3]) -> Result<Hangs, Failed> {
        let Level { problem, modes } = level;
        let mut pulled = problem.clone();
        pulled.loads = vec![];
        for (node, mass) in modes.nodes.iter().zip(modes.mass.chunks_exact(3)) {
            pulled.loads.extend((0..3).map(|x| Load { node: *node, axis: x as u8, amount: -mass[x] * way[x] }).filter(|load| load.amount != 0.0));
        }
        let answer = solve(&pulled, None, 1e-4, self.runner, self.stop)?;
        let bends: Vec<f64> = modes.nodes.iter().flat_map(|node| answer.at(*node).map_or([0.0; 3], |v| [v[0], v[1], v[2]])).collect();
        let stress = stress(level, &bends)?;
        Ok(Hangs { way, bends, stress })
    }

    /// Follows the part on one grid.
    fn worst(&self, followed: &mut Followed, goes: Goes, damping: f64) -> Result<Worst, Failed> {
        let level = followed.level;
        let Level { problem, modes } = level;
        let (Goes::ToAndFro { way, .. } | Goes::Once { way, .. }) = goes;
        let hard = way.iter().map(|v| v * v).sum::<f64>().sqrt();
        let along = way.map(|v| v / hard);
        if followed.hangs.as_ref().is_none_or(|hangs| hangs.way.iter().zip(along).any(|(a, b)| (a - b).abs() > 1e-12)) {
            followed.hangs = Some(self.hangs(level, along)?);
        }
        let Some(hangs) = &followed.hangs else { return Err(Refusal::Empty.into()) };
        let (pushed, share) = modes.carried(way)?;
        // As it hangs, then each tone on top of what it has in that.
        let bends: Vec<&[f64]> = std::iter::once(&hangs.bends[..]).chain(modes.found.iter().map(|mode| &mode.shape[..])).collect();
        let stresses: Vec<&[[f64; 6]]> = std::iter::once(&hangs.stress[..]).chain(followed.stress.iter().map(|stress| &stress[..])).collect();
        // What pulls at each place for its mass, as it feels it: what the holder gives, and what each tone adds.
        let ground: Vec<f64> = modes.nodes.iter().flat_map(|_| along).collect();
        let shares: Vec<f64> = modes.found.iter().zip(&pushed).map(|(mode, p)| p / mode.size).collect();
        let on_top = |moment: &Moment| -> Vec<f64> {
            std::iter::once(hard * moment.push).chain(moment.at.iter().zip(&shares).map(|(q, share)| q - share * moment.push)).collect()
        };
        let last = modes.found.last().map_or(0.0, |mode| mode.hertz());

        let look = |moments: &[Moment], left_out: Option<f64>, hertz: Option<f64>| -> Worst {
            let times: Vec<Vec<f64>> = moments.iter().map(&on_top).collect();
            let most: Vec<f64> = (0..bends.len()).map(|i| times.iter().map(|t| t[i].abs()).fold(0.0, f64::max)).collect();
            let hard_at = |cube: usize, t: &[f64]| {
                let mut all = [0.0; 6];
                stresses.iter().zip(t).for_each(|(stress, t)| all.iter_mut().zip(stress[cube]).for_each(|(a, s)| *a += t * s));
                self.stuff.hard(&all).0
            };
            let could = |cube: usize| stresses.iter().zip(&most).map(|(stress, most)| most * crate::strength::even(&stress[cube])).sum();
            let cubes = hardest(stresses[0].len(), could);
            let far = |node: usize, t: &[f64], of: &[&[f64]]| {
                (0..3).map(|x| of.iter().zip(t).map(|(field, t)| t * field[3 * node + x]).sum::<f64>().powi(2)).sum::<f64>().sqrt()
            };
            let long = |field: &[f64], node: usize| field[3 * node..3 * node + 3].iter().map(|v| v * v).sum::<f64>().sqrt();
            let could = |node: usize| bends.iter().zip(&most).map(|(field, most)| most * long(field, node)).sum();
            let nodes = hardest(modes.nodes.len(), could);
            // For each moment: how hard the hardest cube is, how far the furthest node, and how hard that is shaken which is
            // shaken hardest. A tone is felt as its stiffness pulls it back.
            let feels: Vec<&[f64]> = std::iter::once(&ground[..]).chain(modes.found.iter().map(|mode| &mode.shape[..])).collect();
            let seen: Vec<(f64, f64, (f64, usize))> = times
                .iter()
                .map(|t| {
                    let pulls: Vec<f64> = std::iter::once(t[0]).chain(t[1..].iter().zip(&modes.found).map(|(t, mode)| -t * mode.size)).collect();
                    let felt = nodes.iter().map(|node| (far(*node, &pulls, &feels), *node)).fold((0.0, 0), |a, b| if b.0 > a.0 { b } else { a });
                    (cubes.iter().map(|cube| hard_at(*cube, t)).fold(0.0, f64::max), nodes.iter().map(|node| far(*node, t, &bends)).fold(0.0, f64::max), felt)
                })
                .collect();
            let (at, hard) = seen.iter().map(|s| s.0).enumerate().fold((0, 0.0), |a, b| if b.1 > a.1 { b } else { a });
            let furthest = seen.iter().map(|s| s.1).fold(0.0, f64::max);
            let felt = seen.iter().map(|s| s.2).fold((0.0, 0), |a, b| if b.0 > a.0 { b } else { a });
            let further = if seen[at].1 > 0.0 { furthest / seen[at].1 } else { 1.0 };
            Worst { hard, moment: moments[at].clone(), far: furthest, further, felt: (felt.0, problem.grid.at(modes.nodes[felt.1])), left_out, hertz }
        };
        let missing = (1.0 - share).max(0.0);
        match goes {
            Goes::ToAndFro { hertz, .. } => {
                // The worst speed is at a tone, or very near it.
                let speeds = hertz.map_or_else(|| modes.found.iter().map(|mode| mode.hertz()).collect(), |hertz| vec![hertz]);
                let mut worst: Option<Worst> = None;
                for speed in speeds {
                    let swings = modes.shaken(&pushed, speed, damping)?;
                    let moments: Vec<Moment> = (0..rules::TURNS)
                        .map(|k| {
                            let (sin, cos) = (std::f64::consts::TAU * k as f64 / rules::TURNS as f64).sin_cos();
                            Moment { push: cos, at: swings.iter().map(|[with, behind]| with * cos + behind * sin).collect() }
                        })
                        .collect();
                    let next = look(&moments, rules::left_out(missing, speed / last), Some(speed));
                    if worst.as_ref().is_none_or(|worst| next.hard > worst.hard) {
                        worst = Some(next);
                    }
                }
                worst.ok_or(Failed::Refused(Refusal::Empty))
            }
            Goes::Once { seconds, .. } => {
                let lowest = modes.found.first().map_or(1.0, |mode| mode.hertz());
                let (step, many) = rules::follows(seconds, lowest, last);
                let push: Vec<f64> = (0..many).map(|i| i as f64 * step).map(|t| if t < seconds { (std::f64::consts::PI * t / seconds).sin() } else { 0.0 }).collect();
                let swings = modes.knocked(&pushed, &push, step, damping)?;
                let moments: Vec<Moment> = push.iter().enumerate().map(|(i, push)| Moment { push: *push, at: swings.iter().map(|swing| swing[i]).collect() }).collect();
                Ok(look(&moments, rules::left_out_of_a_knock(missing), None))
            }
        }
    }

    fn outcome(&self, study: u64, tones: &Arc<Tones>, damping: f64, is_given: bool, mut assumed: Vec<String>) -> Result<StudyOutcome, Failed> {
        let side = match self.study.grid {
            Some(side) => side / 1e3,
            None => self.model.finest(Physics::Solid, LOOK)?,
        };
        let [low, high] = self.model.single()?.shape.bounds();
        let loaded = study_loaded(&self.still, self.model, self.stuff, side)?;
        let grid = loaded.grid(low, high, side)?;
        let on = OnGrid { study: self.study, model: self.model, stuff: self.stuff, part: &loaded, heated: vec![], size: 1.0, side, runner: self.runner, stop: self.stop };
        let longest = 2e3 * side;
        let shapes: Vec<_> = self.model.looks_at().map(|piece| piece.drawn(longest)).collect();
        let check = StudyCheck { imbalance: 0.0, residual: 0.0, off: None, steps: tones.steps };
        let mut outcome = StudyOutcome { study, findings: vec![], fields: vec![], longest, check, assumed: vec![], found: vec![] };
        let mixes: Vec<Option<&String>> = if self.study.mixes.is_empty() { vec![None] } else { self.study.mixes.iter().map(|mix| Some(&mix.name)).collect() };
        let mut finest = self.followed(&tones.levels[0])?;
        let mut coarser = tones.levels.get(1).map(|level| self.followed(level)).transpose()?;
        for mix in &mixes {
            let named = |sentence: &str| match mix {
                Some(mix) if mixes.len() > 1 => format!("{mix}: {sentence}"),
                _ => sentence.to_owned(),
            };
            let times = study_times(self.study, *mix);
            let acts: Vec<Goes> = self.study.loads.iter().zip(times).filter(|(_, times)| *times != 0.0).filter_map(|(load, times)| goes(load, times)).collect();
            let [goes] = acts[..] else {
                return Err(StudyFault::one("One thing shakes the part at a time. Give each load a mix of its own in “mixes”.").into());
            };
            let worst = self.worst(&mut finest, goes, damping)?;
            // The same push on the coarser grid, and with half of the damping that nobody has said.
            let coarse = match &mut coarser {
                Some(level) => Some(self.worst(level, goes, damping)?.far),
                None => None,
            };
            let by_grid = coarse.map(|coarse| if coarse > 0.0 { (worst.far / coarse - 1.0).abs() } else { 0.0 });
            let by_damping = if is_given { 0.0 } else { self.worst(&mut finest, goes, damping / 2.0)?.hard / worst.hard - 1.0 };
            let by_damping = by_damping.max(0.0);
            let moved = by_grid.zip(worst.left_out).map(|(grid, left)| grid + left + by_damping);

            let swung = Loaded { swing: Some(Swings { pull: self.pull(tones, goes, &worst.moment), off: moved }), ..loaded.clone() };
            let mut strength = self.looked(&on, &swung, &grid)?;
            // Two engines have bent it by now. Where they differ by more than is known already, neither can be trusted further.
            let bent = worst.far / worst.further;
            let apart = if bent > 0.0 { (strength.bend.0 / bent - 1.0).abs() } else { 0.0 };
            let beyond = moved.map_or(0.0, |moved| (apart - moved).max(0.0));
            let moved = moved.map(|moved| moved + beyond);
            if let Some(hardest) = &mut strength.hardest {
                hardest.off = hardest.off.map(|off| off + beyond);
            }
            // What is not known of the movement is in how far off the stress is already, and comes on top for the bend.
            on.findings(&strength, *mix, moved.map(|_| 0.0), &mut outcome.findings);
            for finding in outcome.findings.iter_mut().filter(|finding| finding.name == "bend" && finding.mix.as_ref() == *mix) {
                finding.value *= worst.further;
                finding.off.solver = moved;
                finding.sure = study_sure(finding.value, finding.off.whole());
                if let Some(limit) = &mut finding.limit {
                    let asked = super::StudyLimit { what: "bend".into(), bound: limit.bound, value: limit.value, on: None };
                    *limit = study_against(finding.value, finding.off.whole(), &asked);
                }
            }
            let mut add = |name: &str, value: f64, unit: StudyUnit, off: StudyOff, at: Option<[f64; 3]>| {
                let one = |limit| StudyFinding { name: name.into(), mix: mix.cloned(), value, unit, off, range: None, sure: study_sure(value, off.whole()), at: at.map(study_spot), limit };
                let limits: Vec<_> = self.study.expect.iter().filter(|limit| limit.what == name).collect();
                if limits.is_empty() {
                    outcome.findings.push(one(None));
                }
                outcome.findings.extend(limits.into_iter().map(|limit| one(Some(study_against(value, off.whole(), limit)))));
            };
            add("feels", worst.felt.0 / WEIGHT, StudyUnit::Times, StudyOff { solver: Some(0.0), grid: moved }, Some(worst.felt.1));
            if let Some(hardest) = &strength.hardest {
                on.said(hardest, &mut |sentence| assumed.push(named(sentence)));
                on.gives_way(hardest, &mut |sentence| outcome.found.push(named(sentence)));
                self.wears_out(&strength, &worst, &mut |sentence| outcome.found.push(named(&sentence)));
            }
            let Goes::ToAndFro { way, hertz } = goes else {
                let field = on.field(&strength, mix.cloned(), &shapes)?;
                outcome.fields.push(field);
                continue;
            };
            let hardest = way.iter().map(|v| v * v).sum::<f64>().sqrt();
            if hertz.is_none() && let Some(speed) = worst.hertz {
                outcome.found.push(named(&format!("It shakes most at {} Hz, {} times a minute.", three(speed), three(60.0 * speed))));
            }
            let times = worst.felt.0 / hardest;
            outcome.found.push(named(&format!("The place that is shaken hardest is shaken {} times as hard as what holds it.", three(times))));
            if by_damping > self.study.accuracy {
                assumed.push(named("It is shaken near one of its tones. How far it swings then depends mostly on how fast it stops swinging, and that differs from joint to joint. The numbers leave room for half of what was taken."));
            }
            outcome.fields.push(on.field(&strength, mix.cloned(), &shapes)?);
        }
        let mode = &tones.levels[0].modes.found[0];
        let off = StudyOff { solver: Some(mode.off / 2.0), grid: tones.off };
        let one = |limit| StudyFinding { name: "lowest_tone".into(), mix: None, value: mode.hertz(), unit: StudyUnit::Hertz, off, range: None, sure: study_sure(mode.hertz(), off.whole()), at: None, limit };
        let limits: Vec<_> = self.study.expect.iter().filter(|limit| limit.what == "lowest_tone").collect();
        if limits.is_empty() {
            outcome.findings.push(one(None));
        }
        outcome.findings.extend(limits.into_iter().map(|limit| one(Some(study_against(mode.hertz(), off.whole(), limit)))));
        assumed.dedup();
        outcome.assumed = assumed;
        Ok(outcome)
    }

    /// What its own mass pulls with at each place of the part, at one moment.
    fn pull(&self, tones: &Arc<Tones>, goes: Goes, moment: &Moment) -> Swing {
        let (Goes::ToAndFro { way, .. } | Goes::Once { way, .. }) = goes;
        let modes = &tones.levels[0].modes;
        let pushed = modes.carried(way).map(|(pushed, _)| pushed).unwrap_or_default();
        let by: Vec<f64> = modes.found.iter().zip(&moment.at).zip(&pushed).map(|((mode, q), p)| mode.size * q - p * moment.push).collect();
        let added = modes.added(&by);
        let (tones, density, push) = (Arc::clone(tones), self.stuff.density, moment.push);
        Swing(Arc::new(move |at| {
            let Level { problem, modes } = &tones.levels[0];
            let mut all = way.map(|v| -v * push);
            for (node, share) in near(&problem.grid, &problem.fill, at, [0.0; 3]).into_iter().flatten() {
                if let Ok(i) = modes.nodes.binary_search(&node) {
                    (0..3).for_each(|x| all[x] += share * added[3 * i + x]);
                }
            }
            all.map(|v| v * density)
        }))
    }

    /// The part at its worst moment, as closely as in a study of strength.
    fn looked(&self, on: &OnGrid, swung: &Loaded, grid: &Grid) -> Result<Strength, Failed> {
        let coarse = wider(grid);
        let part = swung.with(&[]);
        let rough = match part.snapped(&coarse).on(&coarse).and_then(|problem| solve(&problem, None, 1e-4, self.runner, self.stop)) {
            Err(Refusal::Stopped) => return Err(Refusal::Stopped.into()),
            other => other.ok(),
        };
        Ok(swung.mixed(grid, None, rough.as_ref(), &[], on.work(1e-3))?)
    }

    /// How long it takes a shaking that never stops.
    fn wears_out(&self, strength: &Strength, worst: &Worst, say: &mut dyn FnMut(String)) {
        let (Some(hardest), Some(hertz)) = (&strength.hardest, worst.hertz) else { return };
        if hardest.way == crate::strength::GivesWay::Parts || hardest.state != Some(crate::protocol::StrengthState::Under) {
            return;
        }
        let long = |many: f64| {
            let seconds = many / hertz;
            match () {
                () if seconds < 120.0 => format!("{} seconds", three(seconds)),
                () if seconds < 7_200.0 => format!("{} minutes", three(seconds / 60.0)),
                () if seconds < 172_800.0 => format!("{} hours", three(seconds / 3_600.0)),
                () => format!("{} days", three(seconds / 86_400.0)),
            }
        };
        match self.stuff.lasts_swinging(hardest.stress) {
            Lasts::Unknown => {}
            Lasts::Fewer(many) => say(format!("Shaken like this without a pause, it breaks in less than {}.", long(many))),
            Lasts::About(many) => say(format!("Shaken like this without a pause, it lasts about {}. Pieces that are alike differ several times over.", long(many))),
            Lasts::AtLeast(many) => say(format!("Shaken like this without a pause, it lasts at least {}. Nobody tried longer.", long(many))),
        }
    }
}

/// With three digits that count, and no more.
fn three(value: f64) -> String {
    if value >= 100.0 {
        let round = 10f64.powi(value.log10().floor() as i32 - 2);
        return format!("{:.0}", (value / round).round() * round);
    }
    let digits = if value >= 10.0 { 1 } else { 2 };
    let text = format!("{value:.digits$}");
    text.trim_end_matches('0').trim_end_matches('.').to_owned()
}

/// The places for which `could` is largest, so many as are followed.
fn hardest(many: usize, could: impl Fn(usize) -> f64) -> Vec<usize> {
    let mut all: Vec<(f64, usize)> = (0..many).map(|at| (could(at), at)).collect();
    if all.len() > FOLLOWED {
        all.select_nth_unstable_by(FOLLOWED, |a, b| b.0.total_cmp(&a.0));
        all.truncate(FOLLOWED);
    }
    all.into_iter().map(|(_, at)| at).collect()
}

/// The stress in the middle of each cube when the part is bent like this.
fn stress(level: &Level, bends: &[f64]) -> Result<Vec<[f64; 6]>, Refusal> {
    inside(&level.problem, &Answer { nodes: level.modes.nodes.clone(), field: bends.to_vec(), steps: 0, residual: 0.0 }, None)
}
