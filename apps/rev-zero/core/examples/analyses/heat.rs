//! Heat, and water that seeps, which is the same sum.

use std::f64::consts::PI;

use rev_zero_core::{StudyUnit, materials::material};

use crate::ask::{Error, ask, part};
use crate::{Analysis, Found, How};

const STEFAN_BOLTZMANN: f64 = 5.670_374_419e-8;
const ZERO: f64 = 273.15;
const ROOM: f64 = 20.0;

pub const HEAT: &[Analysis] = &[
    Analysis {
        id: "H1",
        group: "Heat",
        name: "Steady heat, with air on the outside",
        example: Some("heat-sink"),
        source: "Formula for a straight fin whose end is cooled too",
        band: 0.03,
        how: How::Measured(fin),
    },
    Analysis {
        id: "H2",
        group: "Heat",
        name: "Warming up and cooling down",
        example: Some("tea-mug"),
        source: "Newton’s law of cooling, for a small block of metal",
        band: 0.03,
        how: How::Measured(cools),
    },
    Analysis {
        id: "H3",
        group: "Heat",
        name: "Stress from heat",
        example: Some("pot-lid"),
        source: "Formula for a bar held at both ends",
        band: 0.03,
        how: How::Measured(held),
    },
    Analysis {
        id: "H4",
        group: "Heat",
        name: "Air that rises and carries heat",
        example: None,
        source: "Air in a square room, G. de Vahl Davis, 1983",
        band: 0.05,
        how: How::Waits("Flow"),
    },
    Analysis {
        id: "H5",
        group: "Heat",
        name: "Heat radiation",
        example: Some("stove-shield"),
        source: "View factor of two square plates, and the law of Stefan and Boltzmann",
        band: 0.05,
        how: How::Measured(radiates),
    },
    Analysis {
        id: "H6",
        group: "Heat",
        name: "Melting and freezing",
        example: Some("ice-tray"),
        source: "Stefan’s formula for a front of ice",
        band: 0.05,
        how: How::Measured(freezes),
    },
];

pub const SEEPAGE: &[Analysis] = &[
    Analysis {
        id: "Q6",
        group: "Flow",
        name: "Seeping through sand, foam or a filter",
        example: Some("plant-pot"),
        source: "Darcy’s law",
        band: 0.03,
        how: How::Measured(seeps),
    },
];

/// Aluminium, 40 mm long and 2 mm thick, with one end at 100 °C.
fn fin() -> Result<Found, Error> {
    let (long, wide, thick, takes) = (0.04, 0.03, 0.002, 50.0);
    let fin = part("Fin", "aluminium-6061-t6", "cube([40, 30, 2]);")?;
    let study = r#"{ "name": "Fin", "kind": "heat", "held": [
        { "how": "temperature", "on": { "side": "left" }, "amount": 100 }, { "how": "film", "amount": [20, 50] }] }"#;
    let (got, unit) = ask(fin, study, "gives_off")?;
    let conducts = material("aluminium-6061-t6").and_then(|m| m.heat.conductivity).ok_or("a conductivity")?;
    let (round, area) = (2.0 * (wide + thick), wide * thick);
    let m = f64::sqrt(takes * round / (conducts * area));
    let end = takes / (m * conducts);
    let (sinh, cosh) = ((m * long).sinh(), (m * long).cosh());
    let known = (takes * round * conducts * area).sqrt() * (100.0 - ROOM) * (sinh + end * cosh) / (cosh + end * sinh);
    Ok(Found { got, known, unit })
}

/// Steel of 200 °C in air for ten minutes. It is as good as equally warm all through.
fn cools() -> Result<Found, Error> {
    let block = part("Block", "steel-s235", "cube(20);")?;
    let study = r#"{ "name": "Block", "kind": "heat", "seconds": 600, "held": [
        { "how": "film", "amount": [20, 30] }, { "how": "starts", "amount": 200 }] }"#;
    let (got, _) = ask(block, study, "hottest")?;
    let steel = material("steel-s235").ok_or("steel")?;
    let holds = steel.density * steel.heat.specific_heat.ok_or("a specific heat")? * 0.02;
    Ok(Found { got: got - ROOM, known: (200.0 - ROOM) * (-600.0 * 30.0 * 6.0 / holds).exp(), unit: StudyUnit::Kelvin })
}

/// Aluminium between two walls, 50 K warmer than when it had no stress.
fn held() -> Result<Found, Error> {
    let id = "aluminium-6061-t6";
    let study = r#"{ "name": "Gets warm", "kind": "strength", "held": [
        { "how": "slides", "on": { "side": "left" } }, { "how": "slides", "on": { "side": "right" } },
        { "how": "slides", "on": { "side": "front" } }, { "how": "slides", "on": { "side": "bottom" } },
        { "how": "temperature", "amount": 70 }] }"#;
    let (got, unit) = ask(part("Bar", id, "cube([60, 12, 10]);")?, study, "stress")?;
    let metal = material(id).ok_or("no aluminium")?;
    let (stiff, grows) = (metal.young.ok_or("no stiffness")?, metal.heat.expansion.ok_or("no growth")?);
    Ok(Found { got, known: stiff * grows * 50.0 / 1e6, unit })
}

/// Two black plates of 100 x 100 x 2 mm, 20 mm apart, one of them kept at 300 °C. The other one gets that share of what
/// the first gives off which its view factor says, and gives heat off all round.
fn radiates() -> Result<Found, Error> {
    let warm = part("Warm", "aluminium-6061-t6", "cube([100, 100, 2]);")?;
    let cold = part("Cold", "aluminium-6061-t6", "translate([0, 0, 22]) cube([100, 100, 2]);")?;
    let study = r#"{ "name": "Plates", "kind": "heat", "held": [
        { "how": "temperature", "on": "Warm", "amount": 300 },
        { "how": "radiates", "on": "Warm", "amount": [20, 1] }, { "how": "radiates", "on": "Cold", "amount": [20, 1] }] }"#;
    let (got, _) = ask([warm, cold].concat(), study, "coldest")?;
    let (area, all) = (0.01, 2.0 * 0.01 + 4.0 * 0.1 * 0.002);
    let gives = |degrees: f64| STEFAN_BOLTZMANN * (degrees + ZERO).powi(4);
    let gets = view(100.0 / 20.0) * area * (gives(300.0) - gives(ROOM));
    let known = (gets / all / STEFAN_BOLTZMANN + (ROOM + ZERO).powi(4)).powf(0.25) - ZERO;
    Ok(Found { got: got - ROOM, known: known - ROOM, unit: StudyUnit::Kelvin })
}

/// Which share of what one square plate gives off meets another just like it, `x` times as wide as they are apart.
/// Howell, A Catalog of Radiation Heat Transfer Configuration Factors, C-11.
fn view(x: f64) -> f64 {
    let s = (1.0 + x * x).sqrt();
    2.0 / (PI * x * x) * (((1.0 + x * x).powi(2) / (1.0 + 2.0 * x * x)).sqrt().ln() + 2.0 * x * s * (x / s).atan() - 2.0 * x * x.atan())
}

/// Water that is about to freeze, with one side at -20 °C for ten minutes: how far the ice has come.
fn freezes() -> Result<Found, Error> {
    let water = part("Water", "water-20", "cube([24, 6, 6]);")?;
    let study = r#"{ "name": "Freezing", "kind": "heat", "seconds": 600, "held": [
        { "how": "temperature", "on": { "side": "left" }, "amount": -20 }, { "how": "starts", "amount": 0.05 }] }"#;
    let (got, _) = ask(water, study, "frozen")?;
    // Of ice, and with the density of water, because nothing swells here.
    let (conducts, stores, takes, density) = (2.22, 2050.0, 334e3, 998.2);
    // l exp(l²) erf(l) is what cooling takes compared with freezing.
    let share = 20.0 * stores / takes / PI.sqrt();
    let erf = |l: f64| 2.0 / PI.sqrt() * (0..2000).map(|i| (-((f64::from(i) + 0.5) / 2000.0 * l).powi(2)).exp() * l / 2000.0).sum::<f64>();
    let (mut low, mut high) = (0.0, 2.0);
    for _ in 0..60 {
        let l: f64 = (low + high) / 2.0;
        if l * (l * l).exp() * erf(l) < share { low = l } else { high = l }
    }
    Ok(Found { got: got * 24.0, known: 2.0 * low * (conducts / (stores * density) * 600.0_f64).sqrt() * 1e3, unit: StudyUnit::Millimetre })
}

/// Water down through 50 mm of sand, 0.3 mm of it a second.
fn seeps() -> Result<Found, Error> {
    let sand = part("Sand", "water-20", "cube([20, 20, 50]);")?;
    let study = r#"{ "name": "Seeping", "kind": "seepage", "law": [1.6e-7, 0, 0, 0, 1.6e-7, 0, 0, 0, 1.6e-7],
        "held": [{ "how": "open", "on": { "side": "bottom" } }],
        "loads": { "rain": { "what": "stream", "on": { "side": "top" }, "amount": [0, 0, -0.0003] } } }"#;
    let (got, unit) = ask(sand, study, "pressure_loss")?;
    Ok(Found { got, known: 0.0003 * 0.05 / 1.6e-7, unit })
}
