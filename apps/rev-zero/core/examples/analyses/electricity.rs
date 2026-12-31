//! Charge, current and magnets.

use std::f64::consts::PI;

use rev_zero_core::{electric::{EPSILON, MU}, materials::material};

use crate::ask::{Error, ask, on_board, part};
use crate::waiting::waits;
use crate::{Analysis, Found, How};

pub const ELECTRICITY: &[Analysis] = &[
    Analysis {
        id: "E1",
        group: "Electricity and magnetism",
        name: "Charge, capacity and breakdown",
        example: Some("touch-pad"),
        source: "Formula for a ball in a hollow ball",
        band: 0.03,
        how: How::Measured(holds_charge),
    },
    Analysis {
        id: "E2",
        group: "Electricity and magnetism",
        name: "Current through a solid, and the heat of it",
        example: Some("bus-bar"),
        source: "Formula for a bar with a step",
        band: 0.03,
        how: How::Measured(loses),
    },
    Analysis {
        id: "E3",
        group: "Electricity and magnetism",
        name: "Magnets at rest",
        example: Some("magnetic-catch"),
        source: "Formula for the pull between two disc magnets",
        band: 0.08,
        how: How::Measured(pulls),
    },
    Analysis {
        id: "E4",
        group: "Electricity and magnetism",
        name: "Circuits over time",
        example: Some("led-board"),
        source: "Formula for a capacitor that charges",
        band: 0.02,
        how: How::Measured(charges),
    },
    waits("E5", "Electricity and magnetism", "Antennas and radio", "A published case, to be chosen", 0.1, "A second engine"),
];

/// A brass ball of 10 mm in a hollow one of 20 mm, with nylon between.
fn holds_charge() -> Result<Found, Error> {
    let ball = |name: &str, made_of: &str, inner: f64, outer: f64| {
        let hollow = if inner > 0.0 { format!("sphere(d = {inner}, $fn = 96);") } else { String::new() };
        part(name, made_of, &format!("difference() {{ sphere(d = {outer}, $fn = 96); {hollow} }}"))
    };
    let parts = [ball("Core", "brass-c360", 0.0, 10.0)?, ball("Nylon", "nylon-12", 10.0, 20.0)?, ball("Shell", "brass-c360", 20.0, 24.0)?];
    let study = r#"{ "name": "Ball in a ball", "kind": "charge", "accuracy": 0.04, "held": [
        { "how": "voltage", "on": "Core", "amount": 1000 }, { "how": "voltage", "on": "Shell", "amount": 0 }] }"#;
    let (got, unit) = ask(parts.concat(), study, "capacity")?;
    let holds = material("nylon-12").and_then(|m| m.electric.permittivity).ok_or("no nylon")?;
    Ok(Found { got, known: 4.0 * PI * EPSILON * holds * 0.005 * 0.01 / 0.005 * 1e12, unit })
}

/// A copper bar of 5 mm that goes from 40 to 20 mm wide, 60 mm each, with 500 A. The step costs 0.24983 squares (scripts/electric_known.py).
fn loses() -> Result<Found, Error> {
    let bar = part("Bar", "copper-c110", "linear_extrude(5) polygon([[0, 0], [120, 0], [120, 20], [60, 20], [60, 40], [0, 40]]);")?;
    let study = r#"{ "name": "Full load", "kind": "current", "accuracy": 0.02,
        "held": [{ "how": "voltage", "on": { "side": "right" }, "amount": 0 }],
        "loads": { "feed": { "what": "current", "on": { "side": "left" }, "amount": 500 } } }"#;
    let (got, unit) = ask(bar, study, "loss")?;
    let resists = material("copper-c110").and_then(|m| m.electric.resistivity).ok_or("no copper")?;
    Ok(Found { got, known: resists / 0.005 * (1.5 + 3.0 + 0.249_83) * 250_000.0, unit })
}

/// How strongly two even discs of one radius pull at each other, as a share of what they do when they touch, twice.
fn discs(apart: f64) -> f64 {
    let many = 20_000;
    let at = |i: u32| {
        let angle = PI * (f64::from(i) + 0.5) / f64::from(many);
        -angle.cos() * (apart + (apart * apart + 4.0 * (angle / 2.0).sin().powi(2)).sqrt()).ln()
    };
    (0..many).map(at).sum::<f64>() / f64::from(many)
}

/// Two magnets of 10 x 5 mm that face each other, 3 mm apart.
fn pulls() -> Result<Found, Error> {
    let id = "magnet-n42";
    let disc = |name: &str, low: f64| part(name, id, &format!("translate([0, 0, {low}]) cylinder(d = 10, h = 5, $fn = 64);"));
    let study = r#"{ "name": "Catch", "kind": "magnetism", "accuracy": 0.04, "loads": {
        "a": { "what": "magnet", "on": "Lower", "amount": [0, 0, 1] }, "b": { "what": "magnet", "on": "Upper", "amount": [0, 0, 1] } } }"#;
    let (got, unit) = ask([disc("Lower", 0.0)?, disc("Upper", 8.0)?].concat(), study, "pull")?;
    let strong = material(id).and_then(|m| m.electric.remanence).ok_or("no magnet")?;
    let (radius, long, gap) = (0.005, 0.005, 0.003);
    let of = |z: f64| discs(z / radius);
    Ok(Found { got, known: PI * radius * radius * strong * strong / MU * (of(gap) - 2.0 * of(gap + long) + of(gap + 2.0 * long)), unit })
}

/// 1 µF behind 1 kΩ, a millisecond after 5 V came on.
fn charges() -> Result<Found, Error> {
    let wiring = r#"[{ "type": "source_component", "source_component_id": "r", "name": "R1", "ftype": "simple_resistor", "resistance": 1000 },
        { "type": "source_component", "source_component_id": "c", "name": "C1", "ftype": "simple_capacitor", "capacitance": 1e-6 },
        { "type": "source_port", "source_port_id": "r1", "source_component_id": "r", "name": "pin1", "pin_number": 1 },
        { "type": "source_port", "source_port_id": "r2", "source_component_id": "r", "name": "pin2", "pin_number": 2 },
        { "type": "source_port", "source_port_id": "c1", "source_component_id": "c", "name": "pin1", "pin_number": 1 },
        { "type": "source_port", "source_port_id": "c2", "source_component_id": "c", "name": "pin2", "pin_number": 2 },
        { "type": "source_trace", "connected_source_port_ids": ["r2", "c1"], "connected_source_net_ids": [] }]"#;
    let study = r#"{ "name": "Fed", "kind": "circuit", "of": "C1", "seconds": 0.001,
        "held": [{ "how": "voltage", "on": "R1.1", "amount": 5 }, { "how": "voltage", "on": "C1.2", "amount": 0 }] }"#;
    let (got, unit) = on_board(wiring, study, "voltage")?;
    Ok(Found { got, known: 5.0 * (1.0 - (-1f64).exp()), unit })
}
