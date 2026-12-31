//! Tones of a part, and of the air in it.

use std::f64::consts::TAU;

use rev_zero_core::materials::material;

use crate::ask::{Error, ask, part};
use crate::waiting::waits;
use crate::{Analysis, Found, How};

pub const VIBRATION: &[Analysis] = &[
    Analysis {
        id: "V1",
        group: "Vibration and sound",
        name: "How it rings",
        example: Some("tuning-fork"),
        source: "Formula for a beam",
        band: 0.02,
        how: How::Measured(rings),
    },
    waits("V2", "Vibration and sound", "How strongly it shakes", "Formula for one mass on one spring", 0.05, "Shaking and knocks"),
    waits("V3", "Vibration and sound", "A drop or a knock", "Formula for a shock in the form of half a wave", 0.15, "Shaking and knocks"),
    Analysis {
        id: "V4",
        group: "Vibration and sound",
        name: "The tones of a room or a hollow",
        example: Some("pan-flute"),
        source: "Formula for a pipe that is shut at both ends",
        band: 0.02,
        how: How::Measured(sounds),
    },
];

/// A strip of aluminium of 100 x 12 x 4 mm, held at one end.
fn rings() -> Result<Found, Error> {
    let id = "aluminium-6061-t6";
    let study = r#"{ "name": "Strip", "kind": "tones", "held": [{ "how": "fixed", "on": { "side": "left" } }] }"#;
    let (got, unit) = ask(part("Strip", id, "cube([100, 12, 4]);")?, study, "lowest_tone")?;
    let metal = material(id).ok_or("no aluminium")?;
    let stiff = metal.young.ok_or("no stiffness")?;
    Ok(Found { got, known: 1.8751f64.powi(2) / TAU * (stiff / (12.0 * metal.density)).sqrt() * 4e-3 / 0.01, unit })
}

/// The air in a pipe of 200 mm that is shut at both ends: half a wave fits in.
fn sounds() -> Result<Found, Error> {
    let pipe = part("Pipe", "pla", "$fn = 96; difference() { translate([0, 0, -3]) cylinder(d = 24, h = 206); cylinder(d = 20, h = 200); }")?;
    let (got, unit) = ask(pipe, r#"{ "name": "Air", "kind": "sound" }"#, "lowest_tone")?;
    Ok(Found { got, known: 343.2 / 0.4, unit })
}
