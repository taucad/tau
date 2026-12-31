//! Reads tendons, and what can be pulled.

use super::*;
use crate::protocol::tendons::{Step, pieces};
use crate::world::muscle::Numbers;
use crate::world::{BodyPoint, Pull, PullOn, Route, Guide, GuideKind, Strand, Tendon};

/// What was read, or why it cannot be taken. What is left out is so left out only with a reason to tell.
type Read<T> = Result<Result<T, String>, EngineError>;

impl Reader<'_> {
    fn of_type(&self, name: &str) -> Result<Vec<Prim>, EngineError> {
        let mut found = Vec::new();
        for prim in &self.prims {
            if prim.type_name().map_err(failed)?.is_some_and(|own| own == name) {
                found.push(prim.clone());
            }
        }
        Ok(found)
    }

    pub(super) fn tendons(&mut self) -> Result<(), EngineError> {
        for prim in self.of_type(names::TENDON)? {
            let is_wound = self.file.word(&prim, names::TENDON_KIND)?.is_some_and(|kind| kind == "fixed");
            let route = match if is_wound { self.winds(&prim)? } else { self.through(&prim)? } {
                Ok(route) => route,
                Err(why) => {
                    self.leave_out(prim.path(), why);
                    continue;
                }
            };
            let metre = self.units.metre;
            let rest = match self.file.numbers(&prim, names::REST_LENGTH)?[..] {
                [length] => Some([length, length]),
                [least, most, ..] => Some([least, most]),
                [] => None,
            };
            let stiffness = self.file.positive(&prim, names::TENDON_STIFFNESS)?.unwrap_or(0.0);
            let yields = self.file.positive(&prim, names::TENDON_YIELD)?.map(|most| most * metre);
            if yields.is_some() && stiffness == 0.0 {
                self.warn(prim.path(), "it has no stiffness, so it cannot stay longer");
            }
            self.world.tendons.push(Tendon {
                name: prim.path().to_string(),
                route,
                limits: self.file.range(&prim, Some(names::LIMITED), names::LENGTHS)?.map(|limits| limits.map(|limit| limit * metre)),
                stiffness,
                damping: self.file.positive(&prim, names::TENDON_DAMPING)?.unwrap_or(0.0),
                rest: rest.filter(|[least, most]| 0.0 <= *least && least <= most).map(|rest| rest.map(|length| length * metre)),
                yields: yields.filter(|_| stiffness > 0.0),
                friction: self.file.positive(&prim, names::TENDON_FRICTION)?.unwrap_or(0.0),
                area: self.file.positive(&prim, names::TENDON_AREA)?.map(|area| area * metre * metre),
            });
        }
        Ok(())
    }

    /// A tendon that joints wind up.
    fn winds(&self, prim: &Prim) -> Read<Route> {
        let by = self.file.numbers(prim, names::PATH_WINDS)?;
        let mut joints = Vec::new();
        for (index, path) in self.file.targets(prim, names::PATH)?.iter().enumerate() {
            let known = self.joints.get(path).copied();
            let Some(joint) = known.filter(|joint| self.moves(*joint)) else {
                return Ok(Err(format!("{path} is no joint that can wind it up")));
            };
            // Where a joint slides it is a plain number, and where it turns it is a radius.
            let unit = if matches!(self.world.joints[joint].motion, Motion::Slide { .. }) { 1.0 } else { self.units.metre };
            joints.push((joint, by.get(index).copied().unwrap_or(1.0) * unit));
        }
        if joints.is_empty() {
            return Ok(Err("it names no joint that winds it up".into()));
        }
        Ok(Ok(Route::Winds(joints)))
    }

    fn moves(&self, joint: usize) -> bool {
        matches!(self.world.joints[joint].motion, Motion::Turn { .. } | Motion::Slide { .. })
    }

    /// A tendon that goes from point to point.
    fn through(&mut self, prim: &Prim) -> Read<Route> {
        let path = self.file.targets(prim, names::PATH)?;
        let sides = self.file.targets(prim, names::SIDE_POINTS)?;
        let order = self.file.indices(prim, names::PATH_ORDER)?.unwrap_or_else(|| (0..path.len()).map(Some).collect());
        let side_order = self.file.indices(prim, names::SIDE_ORDER)?.unwrap_or_default();
        let numbered = self.file.indices(prim, names::PATH_PIECES)?.unwrap_or_default();
        let divisors = self.file.numbers(prim, names::PATH_DIVISORS)?;
        let grip = self.file.numbers(prim, names::BEND_FRICTION)?;

        let (mut steps, mut guides) = (Vec::new(), Vec::new());
        for (step, index) in order.into_iter().enumerate() {
            let Some(place) = index.and_then(|index| path.get(index)) else {
                return Ok(Err(format!("step {step} of its path is not there")));
            };
            let side = index.and_then(|index| side_order.get(index).copied().flatten()).and_then(|side| sides.get(side));
            let friction = if grip.len() == 1 { grip[0] } else { grip.get(step).copied().unwrap_or(0.0) };
            let guide = match self.guide(prim, place, side, friction.max(0.0))? {
                Ok(guide) => guide,
                Err(why) => return Ok(Err(why)),
            };
            let piece = numbered.get(step).copied().flatten().unwrap_or(0);
            steps.push(Step { piece, is_point: matches!(guide.kind, GuideKind::Point(_)) });
            guides.push(guide);
        }
        let mut strands = Vec::new();
        let is_taken = pieces(&steps, |piece| {
            let number = steps[piece.start].piece;
            let divisor = divisors.get(number).copied().filter(|divisor| *divisor > 0.0).unwrap_or(1.0);
            let mut guides = guides[piece].to_vec();
            // It does not bend where it ends.
            let last = guides.len() - 1;
            guides[0].friction = 0.0;
            guides[last].friction = 0.0;
            strands.push(Strand { divisor, guides });
        });
        Ok(if is_taken { Ok(Route::Through(strands)) } else { Err("each piece of a tendon starts and ends in a point".into()) })
    }

    fn point(&mut self, path: &Path) -> Result<Option<BodyPoint>, EngineError> {
        let prim = self.stage.prim(path.clone()).map_err(failed)?;
        if !prim.is_valid().map_err(failed)? {
            return Ok(None);
        }
        let at = times(self.placed(&prim)?.apply([0.0; 3]), MILLIMETRE);
        Ok(Some(BodyPoint { body: self.owner(path), at }))
    }

    fn guide(&mut self, tendon: &Prim, path: &Path, side: Option<&Path>, friction: f64) -> Read<Guide> {
        let Some(BodyPoint { body, at }) = self.point(path)? else {
            return Ok(Err(format!("{path} is not there")));
        };
        let prim = self.stage.prim(path.clone()).map_err(failed)?;
        if applies(&prim, names::POINT)? {
            return Ok(Ok(Guide { body, kind: GuideKind::Point(at), friction }));
        }
        let form = match self.primitive(&prim, &[])? {
            Some((Form::Ellipsoid(radii), place)) => Some((Form::Ellipsoid([radii.iter().sum::<f64>() / 3.0; 3]), place)),
            Some((form @ Form::Cylinder(..), place)) => Some((form, place)),
            _ => None,
        };
        let Some((form, place)) = form else {
            return Ok(Err(format!("{path} is neither a point with {} nor a sphere or a cylinder", names::POINT)));
        };
        let side = match side {
            Some(side) => {
                let point = self.point(side)?;
                if point.is_none() {
                    self.warn(tendon.path(), format!("{side} is not there"));
                }
                point
            }
            None => None,
        };
        Ok(Ok(Guide { body, kind: GuideKind::Round { form, place, side }, friction }))
    }

    /// The solver works out the friction of a bend from the force of the tendon, and a limit is no force to it.
    fn grips(&mut self) {
        for index in 0..self.world.tendons.len() {
            let is_pulled = self.world.pulls.iter().any(|pull| pull.on == PullOn::Tendon(index));
            let tendon = &mut self.world.tendons[index];
            let Route::Through(strands) = &mut tendon.route else { continue };
            if is_pulled || tendon.stiffness > 0.0 {
                continue;
            }
            let mut had = false;
            for guide in strands.iter_mut().flat_map(|strand| &mut strand.guides) {
                had |= guide.friction > 0.0;
                guide.friction = 0.0;
            }
            if had {
                let name = tendon.name.clone();
                self.warn(name, "its bends have no friction, because nothing pulls it and it has no stiffness");
            }
        }
    }

    pub(super) fn pulls(&mut self) -> Result<(), EngineError> {
        for prim in self.of_type(names::PULL)? {
            match self.pull(&prim)? {
                Ok(pull) => self.world.pulls.push(pull),
                Err(why) => self.leave_out(prim.path(), why),
            }
        }
        self.grips();
        Ok(())
    }

    fn pull(&self, prim: &Prim) -> Read<Pull> {
        let Some(path) = self.file.targets(prim, names::PULL_ON)?.into_iter().next() else {
            return Ok(Err("it names nothing to pull on".into()));
        };
        let name = path.to_string();
        let on = match self.world.tendons.iter().position(|tendon| tendon.name == name) {
            Some(tendon) => Some(PullOn::Tendon(tendon)),
            None => self.joints.get(&path).copied().filter(|joint| self.moves(*joint)).map(PullOn::Joint),
        };
        let Some(on) = on else {
            return Ok(Err(format!("{path} is no tendon, and no joint that turns or slides")));
        };
        let [over_time, gain, bias] = names::PULL_KINDS.map(|name| self.file.word(prim, name));
        let kinds = [over_time?, gain?, bias?].map(|kind| kind.filter(|kind| kind != "none" && kind != "fixed"));
        let values = self.file.numbers(prim, names::PULL_GAIN)?;
        let mut gain = self.file.numbers(prim, names::PULL_GEAR)?.first().copied().unwrap_or(1.0);
        let muscle = match kinds.each_ref().map(Option::as_deref) {
            [None, None, None] => {
                gain *= values.first().copied().unwrap_or(1.0);
                None
            }
            [Some("muscle"), Some("muscle"), Some("muscle") | None] => {
                let timing = self.file.numbers(prim, names::PULL_TIMING)?;
                // One curve is for both how it pulls and how it pulls back.
                self.file.repeats(prim, names::PULL_BIAS, &values)?;
                // What is not written is as MuJoCo has it.
                let or = |values: &[f64], index: usize, usual: f64| values.get(index).copied().unwrap_or(usual);
                const TIMING: [f64; 3] = [0.01, 0.04, 0.0];
                const CURVE: [f64; 9] = [0.75, 1.05, -1.0, 200.0, 0.5, 1.6, 1.5, 1.3, 1.2];
                let unit = match on {
                    PullOn::Joint(joint) if !matches!(self.world.joints[joint].motion, Motion::Slide { .. }) => {
                        1_f64.to_radians()
                    }
                    _ => self.units.metre,
                };
                let [first, last, force, _, shortest, longest, fastest, stretched, drawn] = std::array::from_fn(|i| or(&values, i, CURVE[i]));
                let Some([least, most]) = self.file.range(prim, None, names::PULL_LENGTHS)? else {
                    return Ok(Err("a muscle has to say how short and how long what it pulls on gets, in mjc:lengthRange".into()));
                };
                if force <= 0.0 || gain == 0.0 {
                    return Ok(Err("a muscle has to say how hard it can pull, as the third number of mjc:gainPrm".into()));
                }
                // MuJoCo counts the length of a muscle in what its gear makes of the way. Here it is counted in the way itself.
                let far = unit / gain.abs();
                let best = (most - least) * far / (last - first);
                let numbers = Numbers {
                    timing: std::array::from_fn(|i| or(&timing, i, TIMING[i])),
                    zero: least * far - first * best,
                    best,
                    shortest,
                    longest,
                    fastest,
                    stretched,
                    drawn,
                };
                gain *= -force;
                let Some(muscle) = numbers.muscle(gain.abs()) else {
                    return Ok(Err("the numbers of its muscle make none".into()));
                };
                Some(muscle)
            }
            _ => {
                return Ok(Err("only a plain pull and a muscle are read; give a joint a drive for the rest".into()));
            }
        };
        let range = self.file.range(prim, Some(names::PULL_LIMITED), names::PULL_RANGE)?;
        Ok(Ok(Pull {
            name: prim.path().to_string(),
            on,
            gain,
            // A muscle is told how far to work, and that is never more than all.
            range: if muscle.is_some() { Some(range.unwrap_or([0.0, 1.0]).map(|end| end.clamp(0.0, 1.0))) } else { range },
            most: self.file.range(prim, Some(names::PULL_FORCE_LIMITED), names::PULL_FORCE)?,
            muscle,
        }))
    }
}
