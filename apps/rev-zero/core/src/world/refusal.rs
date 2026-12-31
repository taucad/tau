//! What a solver is not given, because it would only take a part of it. Nothing here decides: `drive.rs` does, and this puts
//! it into words.

use std::fmt::{Display, Formatter, Result as Written};

use super::Motion;
use super::drive::Beside;

/// One thing in a world that a solver has no form for.
#[derive(Clone, Debug, PartialEq)]
pub enum NotTaken {
    /// The drive of a joint that can stay bent, and has something that MuJoCo cannot give it beside that.
    Drive { joint: String, motion: Motion, beside: Beside },
}

/// Why a world is not written for a solver. It has at least one reason.
#[derive(Clone, Debug, PartialEq, thiserror::Error)]
#[error("{}", .0.iter().map(ToString::to_string).collect::<Vec<_>>().join(" "))]
pub struct Refusal(Vec<NotTaken>);

impl Refusal {
    /// `Ok` where there is nothing that is not taken.
    pub(super) fn unless_none(reasons: Vec<NotTaken>) -> Result<(), Self> {
        if reasons.is_empty() { Ok(()) } else { Err(Self(reasons)) }
    }

    pub fn reasons(&self) -> &[NotTaken] {
        &self.0
    }
}

/// A number with three digits after the point at most, and none that say nothing.
fn short(value: f64) -> String {
    let text = format!("{value:.3}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    // What is there is not told as nothing.
    if matches!(text, "0" | "-0") { format!("{value:e}") } else { text.to_owned() }
}

impl Display for NotTaken {
    fn fmt(&self, out: &mut Formatter<'_>) -> Written {
        let Self::Drive { joint, motion, beside: Beside { most, speed } } = self;
        let slides = matches!(motion, Motion::Slide { .. });
        let most = most.map(|most| format!("a greatest force of {} {}", short(most), if slides { "N" } else { "N·m" }));
        let speed = speed.map(|speed| {
            let (speed, unit) = if slides { (speed * 1e3, " mm/s") } else { (speed.to_degrees(), "° a second") };
            format!("a speed of {}{unit}", short(speed))
        });
        let beside = most.into_iter().chain(speed).collect::<Vec<_>>().join(" and ");
        write!(out, "The drive of “{joint}” can stay bent, and the solver cannot also give it {beside}. Take away the one or the other.")
    }
}
