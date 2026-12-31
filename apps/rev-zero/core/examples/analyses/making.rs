//! What making a thing does to it, and how it stands and floats.

use rev_zero_core::materials::{fluid, material};

use crate::ask::{Error, ask, part};
use crate::waiting::waits;
use crate::{Analysis, Found, How};

pub const MAKING: &[Analysis] = &[
    waits("B1", "Making it", "The least material that still holds", "A published case, to be chosen", 0.05, "Lighter shapes"),
    waits("B2", "Making it", "What a size does to the result, and the best size", "The difference of two solves", 0.05, "Lighter shapes"),
    Analysis {
        id: "B3",
        group: "Making it",
        name: "Warping that printing leaves",
        example: Some("door-sign"),
        source: "Formula for a plate in layers",
        band: 0.2,
        how: How::Measured(warps),
    },
    waits("B4", "Making it", "Tolerances: how often it will fit", "Normal distribution", 0.02, "Lighter shapes"),
    Analysis {
        id: "B5",
        group: "Making it",
        name: "Balance, floating and tipping",
        example: Some("toy-boat"),
        source: "Law of Archimedes",
        band: 0.01,
        how: How::Measured(floats),
    },
];

/// A plate of 80 x 20 x 5 mm that comes off the bed when it is 2 mm high. Every layer of 0.2 mm pulls at half the height
/// of what is under it, from there to the top.
fn warps() -> Result<Found, Error> {
    let study = r#"{ "name": "Print", "kind": "printing", "held": [{ "how": "sticks", "amount": 2 }] }"#;
    let (got, unit) = ask(part("Plate", "pla", "cube([80, 20, 5]);")?, study, "warp")?;
    let pla = material("pla").ok_or("no PLA")?;
    let shrinks = pla.heat.expansion.ok_or("no growth")? * (pla.heat.sets_at.ok_or("no temperature where it sets")? - 20.0);
    let bend: f64 = (10..25).map(f64::from).map(|n| 6.0 * shrinks * n / (0.2 * (n + 1.0).powi(3))).sum();
    Ok(Found { got, known: bend * (80.0 * 80.0 + 20.0 * 20.0) / 8.0, unit })
}

/// A plank of oak, 40 mm high: how deep it lies.
fn floats() -> Result<Found, Error> {
    let study = r#"{ "name": "Afloat", "kind": "balance", "held": [{ "how": "floats" }] }"#;
    let (got, unit) = ask(part("Plank", "oak", "cube([200, 100, 40]);")?, study, "draught")?;
    let (oak, water) = (material("oak").ok_or("no oak")?.density, fluid("water-20").ok_or("no water")?.density);
    Ok(Found { got, known: 40.0 * oak / water, unit })
}
