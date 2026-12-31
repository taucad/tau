//! Tones of a part, and of the air in it.

use std::f64::consts::{PI, TAU};

use rev_zero_core::materials::material;

use crate::ask::{Error, ask, part};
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
    Analysis {
        id: "V2",
        group: "Vibration and sound",
        name: "How strongly it shakes",
        example: Some("engine-camera"),
        source: "Formula for one mass on one spring",
        band: 0.05,
        how: How::Measured(shakes),
    },
    Analysis {
        id: "V3",
        group: "Vibration and sound",
        name: "A drop or a knock",
        example: Some("dropped-remote"),
        source: "Formula for a shock in the form of half a wave",
        band: 0.15,
        how: How::Measured(falls),
    },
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

/// 300 g on a post of aluminium of 80 x 8 x 8 mm, whose foot is shaken at half its own tone. A post takes part with 33/140 of
/// its mass.
fn shakes() -> Result<Found, Error> {
    let id = "aluminium-6061-t6";
    let metal = material(id).ok_or("no aluminium")?;
    let stiff = metal.young.ok_or("no stiffness")?;
    let spring = 3.0 * stiff * 0.008f64.powi(4) / 12.0 / 0.08f64.powi(3);
    let own = (spring / (0.3 + 33.0 / 140.0 * metal.density * 0.08 * 0.008 * 0.008)).sqrt();
    let study = format!(
        r#"{{ "name": "Post", "kind": "shaking", "held": [{{ "how": "fixed", "on": {{ "side": "bottom" }} }}, {{ "how": "weighs", "on": {{ "side": "top" }}, "amount": 300 }},
            {{ "how": "fades", "amount": 0.02 }}], "loads": {{ "motor": {{ "what": "shake", "amount": [10, 0, 0, {}] }} }} }}"#,
        0.5 * own / TAU
    );
    let (got, unit) = ask(part("Post", id, "cube([8, 8, 80]);")?, &study, "bend")?;
    Ok(Found { got, known: 1e4 / (own * own) / (0.75f64 * 0.75 + 0.02 * 0.02).sqrt(), unit })
}

/// A tongue of aluminium of 40 x 5 x 1 mm in a case that falls 1 m and stops within 3 ms. Its tip goes 1.566 times as far as
/// one mass on one spring.
fn falls() -> Result<Found, Error> {
    let id = "aluminium-6061-t6";
    let metal = material(id).ok_or("no aluminium")?;
    let stiff = metal.young.ok_or("no stiffness")?;
    let study = r#"{ "name": "Tongue", "kind": "knock", "held": [{ "how": "fixed", "on": { "side": "left" } }, { "how": "fades", "amount": 0.001 }],
        "loads": { "floor": { "what": "fall", "amount": [0, 0, -1000, 3] } } }"#;
    let (got, unit) = ask(part("Tongue", id, "cube([40, 5, 1]);")?, study, "bend")?;
    let own = 1.8751f64.powi(2) / (0.04 * 0.04) * (stiff * 1e-6 / 12.0 / metal.density).sqrt();
    let (time, wave) = (3e-3, PI / 3e-3);
    let most = (2.0 * 9.81f64).sqrt() * wave / 2.0;
    let apart = own * own - wave * wave;
    let during = (0..=2000).map(|i| time * f64::from(i) / 2000.0).map(|t| (((wave * t).sin() - wave / own * (own * t).sin()) / apart).abs()).fold(0.0, f64::max);
    let after = (2.0 * wave / own * (own * time / 2.0).cos() / apart).abs();
    Ok(Found { got, known: 1566.0 * most * during.max(after), unit })
}

/// The air in a pipe of 200 mm that is shut at both ends: half a wave fits in.
fn sounds() -> Result<Found, Error> {
    let pipe = part("Pipe", "pla", "$fn = 96; difference() { translate([0, 0, -3]) cylinder(d = 24, h = 206); cylinder(d = 20, h = 200); }")?;
    let (got, unit) = ask(pipe, r#"{ "name": "Air", "kind": "sound" }"#, "lowest_tone")?;
    Ok(Found { got, known: 343.2 / 0.4, unit })
}
