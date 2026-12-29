//! Reads tendons, and what can be pulled.

use super::*;
use crate::world::{BodyPoint, Muscle, Pull, PullOn, Route, Guide, GuideKind, Strand, Tendon};

/// A list of numbers, or one of them on its own.
fn numbers(prim: &Prim, name: &str) -> Result<Vec<f64>, EngineError> {
    Ok(match value(prim, name)? {
        Some(Value::DoubleVec(values)) => values.to_vec(),
        Some(Value::FloatVec(values)) => values.iter().map(|value| f64::from(*value)).collect(),
        _ => number(prim, name)?.into_iter().collect(),
    })
}

/// `None` when nothing is written. A negative number is none of a list.
fn indices(prim: &Prim, name: &str) -> Result<Option<Vec<Option<usize>>>, EngineError> {
    Ok(match value(prim, name)? {
        Some(Value::IntVec(values)) if !values.is_empty() => {
            Some(values.iter().map(|value| usize::try_from(*value).ok()).collect())
        }
        _ => None,
    })
}

fn word(prim: &Prim, name: &str) -> Result<Option<String>, EngineError> {
    Ok(match value(prim, name)? {
        Some(Value::Token(word)) => Some(word.as_str().to_owned()),
        _ => None,
    })
}

/// A range that is written and that nothing switches off.
fn range(prim: &Prim, switch: Option<&str>, names: [&str; 2]) -> Result<Option<[f64; 2]>, EngineError> {
    if let Some(switch) = switch
        && word(prim, switch)?.is_some_and(|word| word == "false")
    {
        return Ok(None);
    }
    let [least, most] = [number(prim, names[0])?, number(prim, names[1])?];
    Ok(Some([least.unwrap_or(0.0), most.unwrap_or(0.0)]).filter(|[least, most]| least < most))
}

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
            let route = if word(&prim, names::TENDON_KIND)?.is_some_and(|kind| kind == "fixed") {
                self.winds(&prim)?
            } else {
                self.through(&prim)?
            };
            let Some(route) = route else { continue };
            let metre = self.units.metre;
            let rest = match numbers(&prim, names::REST_LENGTH)?[..] {
                [length] => Some([length, length]),
                [least, most, ..] => Some([least, most]),
                [] => None,
            };
            let stiffness = positive(&prim, names::TENDON_STIFFNESS)?.unwrap_or(0.0);
            let yields = positive(&prim, names::TENDON_YIELD)?.map(|most| most * metre);
            if yields.is_some() && stiffness == 0.0 {
                self.warn(prim.path(), "it has no stiffness, so it cannot stay longer");
            }
            self.world.tendons.push(Tendon {
                name: prim.path().to_string(),
                route,
                limits: range(&prim, Some(names::LIMITED), names::LENGTHS)?.map(|limits| limits.map(|limit| limit * metre)),
                stiffness,
                damping: positive(&prim, names::TENDON_DAMPING)?.unwrap_or(0.0),
                rest: rest.filter(|[least, most]| 0.0 <= *least && least <= most).map(|rest| rest.map(|length| length * metre)),
                yields: yields.filter(|_| stiffness > 0.0),
                friction: positive(&prim, names::TENDON_FRICTION)?.unwrap_or(0.0),
                area: positive(&prim, names::TENDON_AREA)?.map(|area| area * metre * metre),
            });
        }
        Ok(())
    }

    /// A tendon that joints wind up.
    fn winds(&mut self, prim: &Prim) -> Result<Option<Route>, EngineError> {
        let by = numbers(prim, names::PATH_WINDS)?;
        let mut joints = Vec::new();
        for (index, path) in targets(prim, names::PATH)?.iter().enumerate() {
            let known = self.joints.get(path).copied();
            let Some(joint) = known.filter(|joint| self.moves(*joint)) else {
                self.warn(prim.path(), format!("{path} is no joint that can wind it up"));
                return Ok(None);
            };
            // Where a joint slides it is a plain number, and where it turns it is a radius.
            let unit = if matches!(self.world.joints[joint].motion, Motion::Slide { .. }) { 1.0 } else { self.units.metre };
            joints.push((joint, by.get(index).copied().unwrap_or(1.0) * unit));
        }
        if joints.is_empty() {
            self.warn(prim.path(), "it names no joint that winds it up");
            return Ok(None);
        }
        Ok(Some(Route::Winds(joints)))
    }

    fn moves(&self, joint: usize) -> bool {
        matches!(self.world.joints[joint].motion, Motion::Turn { .. } | Motion::Slide { .. })
    }

    /// A tendon that goes from point to point.
    fn through(&mut self, prim: &Prim) -> Result<Option<Route>, EngineError> {
        let path = targets(prim, names::PATH)?;
        let sides = targets(prim, names::SIDE_POINTS)?;
        let order = indices(prim, names::PATH_ORDER)?.unwrap_or_else(|| (0..path.len()).map(Some).collect());
        let side_order = indices(prim, names::SIDE_ORDER)?.unwrap_or_default();
        let pieces = indices(prim, names::PATH_PIECES)?.unwrap_or_default();
        let divisors = numbers(prim, names::PATH_DIVISORS)?;
        let grip = numbers(prim, names::BEND_FRICTION)?;

        let mut strands: Vec<(usize, Strand)> = Vec::new();
        for (step, index) in order.into_iter().enumerate() {
            let Some(place) = index.and_then(|index| path.get(index)) else {
                self.warn(prim.path(), format!("step {step} of its path is not there"));
                return Ok(None);
            };
            let side = index.and_then(|index| side_order.get(index).copied().flatten()).and_then(|side| sides.get(side));
            let friction = if grip.len() == 1 { grip[0] } else { grip.get(step).copied().unwrap_or(0.0) };
            let Some(guide) = self.guide(prim, place, side, friction.max(0.0))? else { return Ok(None) };
            let piece = pieces.get(step).copied().flatten().unwrap_or(0);
            match strands.last_mut() {
                Some((last, strand)) if *last == piece => strand.guides.push(guide),
                _ => {
                    let divisor = divisors.get(piece).copied().filter(|divisor| *divisor > 0.0).unwrap_or(1.0);
                    strands.push((piece, Strand { divisor, guides: vec![guide] }));
                }
            }
        }
        let is_point = |guide: Option<&Guide>| guide.is_some_and(|guide| matches!(guide.kind, GuideKind::Point(_)));
        let ends_well = |strand: &Strand| strand.guides.len() > 1 && is_point(strand.guides.first()) && is_point(strand.guides.last());
        if strands.is_empty() || !strands.iter().all(|(_, strand)| ends_well(strand)) {
            self.warn(prim.path(), "each piece of a tendon starts and ends in a point");
            return Ok(None);
        }
        let mut strands: Vec<Strand> = strands.into_iter().map(|(_, strand)| strand).collect();
        for strand in &mut strands {
            // It does not bend where it ends.
            let last = strand.guides.len() - 1;
            strand.guides[0].friction = 0.0;
            strand.guides[last].friction = 0.0;
        }
        Ok(Some(Route::Through(strands)))
    }

    fn point(&mut self, path: &Path) -> Result<Option<BodyPoint>, EngineError> {
        let prim = self.stage.prim(path.clone()).map_err(failed)?;
        if !prim.is_valid().map_err(failed)? {
            return Ok(None);
        }
        let at = times(self.placed(&prim)?.apply([0.0; 3]), MILLIMETRE);
        Ok(Some(BodyPoint { body: self.owner(path), at }))
    }

    fn guide(&mut self, tendon: &Prim, path: &Path, side: Option<&Path>, friction: f64) -> Result<Option<Guide>, EngineError> {
        let Some(BodyPoint { body, at }) = self.point(path)? else {
            self.warn(tendon.path(), format!("{path} is not there"));
            return Ok(None);
        };
        let prim = self.stage.prim(path.clone()).map_err(failed)?;
        if applies(&prim, names::POINT)? {
            return Ok(Some(Guide { body, kind: GuideKind::Point(at), friction }));
        }
        let form = match self.primitive(&prim, &[])? {
            Some((Form::Ellipsoid(radii), place)) => Some((Form::Ellipsoid([radii.iter().sum::<f64>() / 3.0; 3]), place)),
            Some((form @ Form::Cylinder(..), place)) => Some((form, place)),
            _ => None,
        };
        let Some((form, place)) = form else {
            self.warn(tendon.path(), format!("{path} is neither a point with {} nor a sphere or a cylinder", names::POINT));
            return Ok(None);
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
        Ok(Some(Guide { body, kind: GuideKind::Round { form, place, side }, friction }))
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
            let Some(path) = targets(&prim, names::PULL_ON)?.into_iter().next() else {
                self.warn(prim.path(), "it names nothing to pull on");
                continue;
            };
            let name = path.to_string();
            let on = match self.world.tendons.iter().position(|tendon| tendon.name == name) {
                Some(tendon) => Some(PullOn::Tendon(tendon)),
                None => self.joints.get(&path).copied().filter(|joint| self.moves(*joint)).map(PullOn::Joint),
            };
            let Some(on) = on else {
                self.warn(prim.path(), format!("{path} is no tendon, and no joint that turns or slides"));
                continue;
            };
            let [over_time, gain, bias] = names::PULL_KINDS.map(|name| word(&prim, name));
            let kinds = [over_time?, gain?, bias?].map(|kind| kind.filter(|kind| kind != "none" && kind != "fixed"));
            let values = numbers(&prim, names::PULL_GAIN)?;
            let mut gain = numbers(&prim, names::PULL_GEAR)?.first().copied().unwrap_or(1.0);
            let muscle = match kinds.each_ref().map(Option::as_deref) {
                [None, None, None] => {
                    gain *= values.first().copied().unwrap_or(1.0);
                    None
                }
                [Some("muscle"), Some("muscle"), Some("muscle") | None] => {
                    let timing = numbers(&prim, names::PULL_TIMING)?;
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
                    Some(Muscle {
                        timing: std::array::from_fn(|i| or(&timing, i, TIMING[i])),
                        curve: std::array::from_fn(|i| or(&values, i, CURVE[i])),
                        lengths: range(&prim, None, names::PULL_LENGTHS)?.map(|lengths| lengths.map(|length| length * unit)),
                    })
                }
                _ => {
                    self.warn(prim.path(), "only a plain pull and a muscle are read; give a joint a drive for the rest");
                    continue;
                }
            };
            let range = range(&prim, Some(names::PULL_LIMITED), names::PULL_RANGE)?;
            self.world.pulls.push(Pull {
                name: prim.path().to_string(),
                on,
                gain,
                range: range.or(muscle.is_some().then_some([0.0, 1.0])),
                most: self::range(&prim, Some(names::PULL_FORCE_LIMITED), names::PULL_FORCE)?,
                muscle,
            });
        }
        self.grips();
        Ok(())
    }
}
