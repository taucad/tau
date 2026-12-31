//! Whether a part holds: bending, breaking, buckling, pressure, spinning and printing.

use std::f64::consts::PI;

use rev_zero_core::{StudyUnit, materials::material};

use crate::ask::{Error, answered, ask, every, part};
use crate::waiting::waits;
use crate::{Analysis, Found, How};

pub const STRENGTH: &[Analysis] = &[
    Analysis {
        id: "F1",
        group: "Strength",
        name: "Stress and bending under a load",
        example: Some("wall-bracket"),
        source: "Stress beside a hole in a plate, worked out in two ways",
        band: 0.05,
        how: How::Measured(hole),
    },
    Analysis {
        id: "F2",
        group: "Strength",
        name: "The load at which it bends for good or breaks",
        example: Some("wall-hook"),
        source: "Formula for a beam",
        band: 0.15,
        how: How::Measured(hook),
    },
    Analysis {
        id: "F3",
        group: "Strength",
        name: "Many loads at once, and the worst mix of them",
        example: None,
        source: "The worst mix solved afresh, as one load",
        band: 0.001,
        how: How::Measured(mixed),
    },
    Analysis {
        id: "F4",
        group: "Strength",
        name: "Buckling",
        example: Some("side-table"),
        source: "Euler’s formula",
        band: 0.03,
        how: How::Measured(buckles),
    },
    Analysis {
        id: "F5",
        group: "Strength",
        name: "Fatigue: how many times it may be loaded",
        example: Some("snap-clip"),
        source: "Basquin’s law, at the stress that was found",
        band: 0.05,
        how: How::Measured(tires),
    },
    Analysis {
        id: "F6",
        group: "Strength",
        name: "Pressure inside",
        example: Some("gas-bottle"),
        source: "Lamé’s formula for a thick wall",
        band: 0.05,
        how: How::Measured(pressed),
    },
    Analysis {
        id: "F7",
        group: "Strength",
        name: "Spinning, gravity and being accelerated",
        example: Some("flywheel"),
        source: "Formula for a bar that turns about its end",
        band: 0.05,
        how: How::Measured(spins),
    },
    Analysis {
        id: "F8",
        group: "Strength",
        name: "Printed parts, weaker between their layers",
        example: Some("printed-hook"),
        source: "Formula for each direction",
        band: 0.05,
        how: How::Measured(printed),
    },
    waits("F9", "Strength", "Rubber that stretches far", "A published case, to be chosen", 0.1, "A second engine"),
];

/// A quarter of a plate of 100 x 50 x 5 mm with a hole of 10 mm, which is pulled at both ends with 20 MPa.
fn hole() -> Result<Found, Error> {
    let plate = part("Plate", "steel-s235", "$fn = 128; difference() { cube([50, 25, 5]); translate([0, 0, -1]) cylinder(d = 10, h = 7); }")?;
    let study = r#"{ "name": "Plate with a hole", "kind": "strength",
        "held": [{ "how": "slides", "on": { "side": "left" } }, { "how": "slides", "on": { "side": "front" } }, { "how": "slides", "on": { "side": "bottom" } }],
        "loads": { "pull": { "what": "push", "on": { "side": "right" }, "amount": [2500, 0, 0] } } }"#;
    let (got, unit) = ask(plate, study, "stress")?;
    Ok(Found { got, known: 3.156 * 20.0, unit })
}

/// Aluminium of 60 x 8 x 8 mm on a wall, with 100 N at its end.
fn hook() -> Result<Found, Error> {
    let id = "aluminium-6061-t6";
    let study = r#"{ "name": "Holds a coat", "kind": "strength", "held": [{ "how": "fixed", "on": { "side": "left" } }],
        "loads": { "coat": { "what": "push", "on": { "side": "right" }, "amount": [0, 0, -100] } } }"#;
    let (got, unit) = ask(part("Hook", id, "cube([60, 8, 8]);")?, study, "safety")?;
    let yields = material(id).and_then(|m| m.yield_strength).ok_or("no strength")?;
    Ok(Found { got, known: yields / 1e6 / (100.0 * 60.0 / (512.0 / 6.0)), unit })
}

/// A shelf with three loads in two mixes. Its worst mix is what the same forces do when they are asked for alone, without a mix.
fn mixed() -> Result<Found, Error> {
    let shelf = part("Shelf", "aluminium-6061-t6", "cube([200, 100, 12]);")?;
    let study = |weight: f64, books: f64, hand: f64, mixes: &str| {
        format!(
            r#"{{ "name": "Shelf", "kind": "strength", "grid": 3, "held": [{{ "how": "fixed", "on": {{ "side": "left" }} }}],
            "loads": {{ "weight": {{ "what": "gravity", "amount": [0, 0, {}] }},
                "books": {{ "what": "push", "on": {{ "side": "top" }}, "amount": [0, 0, {}] }},
                "hand": {{ "what": "push", "on": {{ "near": [190, 50, 12], "within": 15 }}, "amount": [0, {}, {}] }} }}{mixes} }}"#,
            -9.81 * weight,
            -80.0 * books,
            20.0 * hand,
            -40.0 * hand
        )
    };
    let mixes = r#", "mixes": { "full": { "weight": 1, "books": 1 }, "worst": { "weight": 1, "books": 1.35, "hand": 1 } }"#;
    let found = every(shelf.clone(), &study(1.0, 1.0, 1.0, mixes), "stress")?;
    let (got, unit) = found.into_iter().max_by(|a, b| a.0.total_cmp(&b.0)).ok_or("no stress")?;
    Ok(Found { got, known: ask(shelf, &study(1.0, 1.35, 1.0, ""), "stress")?.0, unit })
}

/// A leg of 100 x 6 x 4 mm that stands on the floor, with 100 N on its head.
fn buckles() -> Result<Found, Error> {
    let id = "aluminium-6061-t6";
    let study = r#"{ "name": "Leg", "kind": "buckling", "held": [{ "how": "fixed", "on": { "side": "bottom" } }],
        "loads": { "top": { "what": "push", "on": { "side": "top" }, "amount": [0, 0, -100] } } }"#;
    let (got, unit) = ask(part("Leg", id, "cube([6, 4, 100]);")?, study, "buckles")?;
    let stiff = material(id).and_then(|m| m.young).ok_or("no stiffness")?;
    Ok(Found { got, known: PI * PI * stiff * 6e-3 * 4e-3_f64.powi(3) / 12.0 / (4.0 * 0.01) / 100.0, unit })
}

/// A printed bar of 60 x 10 x 10 mm that is pulled along its layers with 12 MPa and let go, again and again. The answer
/// says how often in a sentence, with two digits.
fn tires() -> Result<Found, Error> {
    let study = r#"{ "name": "Pulled again and again", "kind": "strength",
        "held": [{ "how": "slides", "on": { "side": "left" } }, { "how": "slides", "on": { "side": "front" } }, { "how": "slides", "on": { "side": "bottom" } }],
        "loads": { "pull": { "what": "push", "on": { "side": "right" }, "amount": [1200, 0, 0] } } }"#;
    let outcome = answered(part("Bar", "pla", "cube([60, 10, 10]);")?, study)?;
    let said = outcome.found.iter().find_map(|sentence| sentence.split_once("it lasts about ")).ok_or("it does not say how often")?.1;
    let many: String = said.chars().take_while(|c| c.is_ascii_digit() || *c == ',').filter(char::is_ascii_digit).collect();
    let stress = outcome.findings.iter().find(|finding| finding.name == "stress").ok_or("no stress")?.value * 1e6;
    let pla = material("pla").ok_or("no PLA")?;
    let [hard, mild] = pla.fatigue else { return Err("PLA has other trials now".into()) };
    // Pulled and let go is half of it swung to both sides of the other half, which costs some of its strength (Goodman).
    let swing = stress / 2.0 / (1.0 - stress / 2.0 / pla.tensile_strength.or(pla.yield_strength).ok_or("no strength")?);
    let falls = (mild.cycles / hard.cycles).ln() / (mild.stress / hard.stress).ln();
    Ok(Found { got: many.parse()?, known: hard.cycles * (swing / hard.stress).powf(falls), unit: StudyUnit::Times })
}

/// A quarter of a steel pipe of 20 mm inside and 32 mm outside with 100 bar in it, and with an end that is free to move.
fn pressed() -> Result<Found, Error> {
    let quarter = |name: &str, made_of: &str, round: &str| part(name, made_of, &format!("$fn = 128; intersection() {{ cube(20); {round} }}"));
    let pipe = quarter("Pipe", "steel-s235", "difference() { cylinder(d = 32, h = 15); translate([0, 0, -1]) cylinder(d = 20, h = 17); }")?;
    let water = quarter("Water", "water-20", "cylinder(d = 20, h = 15);")?;
    let study = r#"{ "name": "Keeps 100 bar", "of": "Pipe", "kind": "strength",
        "held": [{ "how": "slides", "on": { "side": "left" } }, { "how": "slides", "on": { "side": "front" } }, { "how": "slides", "on": { "side": "bottom" } }],
        "loads": { "water": { "what": "pressure", "on": "Water", "amount": 10 } } }"#;
    let (got, unit) = ask([pipe, water].concat(), study, "stress")?;
    let round = 10.0 * (256.0 + 100.0) / (256.0 - 100.0);
    Ok(Found { got, known: ((round + 10.0f64).powi(2) + round * round + 100.0).sqrt() / 2f64.sqrt(), unit })
}

/// A steel bar of 100 x 10 x 10 mm that turns about one end, 5,000 times a minute. That end holds the pull of all of it.
fn spins() -> Result<Found, Error> {
    let study = r#"{ "name": "Turns", "kind": "strength",
        "held": [{ "how": "slides", "on": { "side": "left" } }, { "how": "slides", "on": { "side": "front" } }, { "how": "slides", "on": { "side": "bottom" } }],
        "loads": { "motor": { "what": "spin", "on": { "side": "left" }, "amount": [0, 0, 5000] } } }"#;
    let (got, unit) = ask(part("Bar", "steel-s235", "cube([100, 10, 10]);")?, study, "stress")?;
    let speed = 5000.0 * PI / 30.0;
    Ok(Found { got, known: material("steel-s235").ok_or("no steel")?.density * speed * speed * 0.01 / 2.0 / 1e6, unit })
}

/// A printed bar of 10 x 10 x 40 mm that stands, pulled up with 500 N: its layers come apart before they stretch for good.
fn printed() -> Result<Found, Error> {
    let study = r#"{ "name": "Hangs", "kind": "strength",
        "held": [{ "how": "slides", "on": { "side": "left" } }, { "how": "slides", "on": { "side": "front" } }, { "how": "slides", "on": { "side": "bottom" } }],
        "loads": { "pull": { "what": "push", "on": { "side": "top" }, "amount": [0, 0, 500] } } }"#;
    let (got, unit): (f64, StudyUnit) = ask(part("Bar", "pla", "cube([10, 10, 40]);")?, study, "safety")?;
    let apart = material("pla").and_then(|m| m.across.tensile_strength).ok_or("no strength across")?;
    Ok(Found { got, known: apart / 1e6 / 5.0, unit })
}
