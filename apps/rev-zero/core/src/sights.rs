//! Where a picture was taken from, in the words that an agent reads beside it.
//!
//! Nothing here decides: where the camera goes and what is cut is in `protocol/aim.rs`, and this puts the angles into words.

use crate::names::written_number;
use crate::protocol::{Aim, AimAxis, AimCut};

/// The axis by its name, and nothing for any other word.
#[uniffi::export]
pub fn aim_axis(name: &str) -> Option<AimAxis> {
    match name {
        "x" => Some(AimAxis::X),
        "y" => Some(AimAxis::Y),
        "z" => Some(AimAxis::Z),
        _ => None,
    }
}

/// Where the camera is and which way the axes run in the picture, after the subject of a sentence.
#[uniffi::export]
pub fn aim_words(aim: Aim) -> String {
    const SIDES: [&str; 8] = ["the front", "the front right", "the right", "the back right", "the back", "the back left", "the left", "the front left"];
    let side = SIDES[((aim.yaw.rem_euclid(36_000) + 2_250) / 4_500) as usize % 8];
    let pitch = f64::from(aim.pitch) / 100.0;
    let height = match aim.pitch {
        0 => "level".into(),
        _ => format!("{}° {}", written_number(pitch.abs().round()), if pitch > 0.0 { "above" } else { "below" }),
    };
    let (sin, cos) = (f64::from(aim.yaw) / 100.0).to_radians().sin_cos();
    // Seen from high up, what is farther away is higher in the picture, and from far below it is lower.
    let away = if pitch > 60.0 {
        ["up", "down"]
    } else if pitch < -60.0 {
        ["down", "up"]
    } else {
        ["away", "towards you"]
    };
    let runs = |right: f64, back: f64| {
        let sideways = (right.abs() > 0.25).then_some(if right > 0.0 { "right" } else { "left" });
        let deep = (back.abs() > 0.25).then_some(if back > 0.0 { away[0] } else { away[1] });
        sideways.into_iter().chain(deep).collect::<Vec<_>>().join(" and ")
    };
    let upright = if pitch.abs() > 60.0 { "" } else { ", +Z up" };
    format!("from {side}, {height}: +X runs {}, +Y {}{upright}", runs(cos, -sin), runs(sin, cos))
}

/// What is said of a cut after that.
#[uniffi::export]
pub fn aim_cut_words(cut: AimCut) -> String {
    let axis = match cut.axis {
        AimAxis::X => "X",
        AimAxis::Y => "Y",
        AimAxis::Z => "Z",
    };
    format!(". It is cut open at {axis} = {} mm, and cut material is orange", written_number((f64::from(cut.at) * 100.0).round() / 100.0))
}
