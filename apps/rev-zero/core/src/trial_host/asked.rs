//! A pull that somebody asked for in words, for whoever cannot drag or wants to know a number (D626). It is made in the
//! trial that the person sees, as by a finger that pulls evenly, and it changes nothing until it is kept.
//!
//! Nothing here decides how hard it may be: `touch_asked` in [`crate::protocol::touch`] does. This asks the solver and writes
//! down what came of it.

use super::attempt::{AttemptSide, number, said};
use super::{Run, STIFFNESS, TrialRun, Tug, apart};
use crate::physics::{Grip, Hand};
use crate::protocol::touch_asked;
use crate::world::{MILLIMETRE, Pose};

/// Metres. The hand is so far away that its way stays the same and only its strength counts.
const FAR: f64 = 100.0;
/// Metres, and the sine of half an angle, that count as having gone somewhere.
const GONE: (f64, f64) = (2e-4, 5e-3);
/// Lines about what went.
const LINES: usize = 8;

pub(super) struct Asked {
    /// Newtons: what was asked for, and what it got.
    wanted: f64,
    given: f64,
    side: Option<AttemptSide>,
    /// Where all bodies were when it began.
    began: Vec<Pose>,
}

/// The way to a side, in the scene.
#[uniffi::export]
pub fn side_way(side: AttemptSide) -> Vec<f64> {
    side.way().to_vec()
}

#[uniffi::export]
impl TrialRun {
    /// Pull a part evenly by a point in its own millimetres, until it is let go. A tendon has a way of its own, and
    /// `towards` counts for everything else. No part is pulled harder than a finger may.
    pub fn press(&self, part: u32, point: Vec<f64>, towards: AttemptSide, newtons: f64) {
        self.lock().press(part as usize, &point, towards, newtons);
    }

    /// What has come of that pull so far, in words. None when there is none.
    pub fn pressed(&self) -> Option<String> {
        self.lock().pressed()
    }
}

impl Run {
    fn press(&mut self, index: usize, point: &[f64], side: AttemptSide, newtons: f64) {
        // It finds what the part is held by, and how hard that may be pulled.
        self.hold(index, point, point);
        let Some(given) = self.most.and_then(|most| touch_asked(newtons, most)) else { return self.let_go() };
        let began = self.bodies.iter().map(|body| self.pose(body)).collect();
        if let Some(Tug { lead, .. }) = &self.tug {
            self.simulation.pull(lead.pull, given.copysign(lead.most));
            self.asked = Some(Asked { wanted: newtons, given, side: None, began });
            return;
        }
        let grip = match (&self.pinch, self.parts.get(index).and_then(|part| Some((part, part.body?)))) {
            (Some((_, _, grip)), _) => *grip,
            (None, Some((part, body))) => {
                let &[x, y, z] = point else { return };
                Grip::Body { body: self.bodies[body].index, at: part.place.apply([x, y, z]).map(|value| value * MILLIMETRE) }
            }
            (None, None) => return,
        };
        self.simulation.hold(Some(Hand { grip, to: side.way().map(|part| part * FAR), stiffness: STIFFNESS, most: given }));
        self.asked = Some(Asked { wanted: newtons, given, side: Some(side), began });
    }

    fn pressed(&self) -> Option<String> {
        let asked = self.asked.as_ref()?;
        let way = asked.side.map(|side| format!(" {}", side.word())).unwrap_or_default();
        let mut words = format!("It was pulled{way} with {} N.", number(asked.given));
        if asked.given < asked.wanted {
            words.push_str(&format!(" That is the most that a hand gives it here, not the {} N you asked for.", number(asked.wanted)));
        }
        let mut gone: Vec<_> = self
            .bodies
            .iter()
            .zip(&asked.began)
            .filter_map(|(body, began)| {
                let now = self.pose(body);
                let (way, turn) = apart(&now, began);
                if way < GONE.0 && turn < GONE.1 {
                    return None;
                }
                let went = said(std::array::from_fn(|axis| now.at[axis] - began.at[axis]));
                let turned = (2.0 * turn.clamp(0.0, 1.0).asin()).to_degrees();
                let went = if went.is_empty() { String::new() } else { format!(" went {went} and") };
                Some((way.max(turn * 0.1), format!("- “{}”{went} turned {}°.", body.name, number(turned))))
            })
            .collect();
        gone.sort_by(|one, other| other.0.total_cmp(&one.0));
        if gone.is_empty() {
            words.push_str(" No part went anywhere while it was pulled.");
        } else {
            let more = gone.len().saturating_sub(LINES);
            words.push_str(" While it was pulled, those that went furthest first:");
            gone.into_iter().take(LINES).for_each(|(_, line)| words.push_str(&format!("\n{line}")));
            if more > 0 {
                words.push_str(&format!("\n- and {more} more."));
            }
        }
        Some(words)
    }
}
