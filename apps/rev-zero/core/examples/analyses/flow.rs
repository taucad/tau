//! Air, water and oil that flow round a part or through it.

use std::f64::consts::PI;

use rev_zero_core::materials::fluid;

use crate::ask::{Error, ask, ask_within, part};
use crate::waiting::waits;
use crate::{Analysis, Found, How};

pub const FLOW: &[Analysis] = &[
    Analysis {
        id: "Q1",
        group: "Flow",
        name: "Flow through something, and the pressure it costs",
        example: Some("oil-block"),
        source: "Law of Hagen and Poiseuille for a round pipe",
        band: 0.03,
        how: How::Measured(tube),
    },
    Analysis {
        id: "Q2",
        group: "Flow",
        name: "Slow flow round something, and its drag",
        example: None,
        source: "Measured drag of a ball, R. Clift, J. R. Grace and M. E. Weber, 1978",
        band: 0.05,
        how: How::Measured(ball),
    },
    waits("Q3", "Flow", "Whirls that shake", "M. Schäfer and S. Turek, 1996, case 2D-2", 0.05, "Flow"),
    Analysis {
        id: "Q4",
        group: "Flow",
        name: "Fast flow with many small whirls",
        example: Some("nest-box"),
        source: "Measured drag of a box, S. F. Hoerner",
        band: 0.2,
        how: How::Measured(wind),
    },
    waits("Q5", "Flow", "Water with a surface", "Measured collapse of a column of water", 0.1, "Flow"),
    waits("Q7", "Flow", "Propellers", "Measured propellers, University of Illinois", 0.15, "Flow"),
];

/// Oil through a tube of 10 mm, 30 mm long.
fn tube() -> Result<Found, Error> {
    let oil = fluid("oil-vg46-40").ok_or("no oil")?;
    let parts = part("Tube", "steel", "$fn = 96; rotate([0, 90, 0]) difference() { cylinder(d = 16, h = 30); translate([0, 0, -1]) cylinder(d = 10, h = 32); }")?;
    let study = r#"{ "name": "Oil through a tube", "kind": "flow", "material": "oil-vg46-40",
        "held": [{ "how": "open", "on": { "side": "right" } }],
        "loads": { "oil": { "what": "stream", "on": { "side": "left" }, "amount": [0.02, 0, 0] } } }"#;
    let (got, unit) = ask(parts, study, "pressure_loss")?;
    Ok(Found { got, known: 32.0 * oil.viscosity * 0.03 * 0.02 / 0.01f64.powi(2), unit })
}

/// A ball of 20 mm in oil that comes askew, at a Reynolds number of about 40.
fn ball() -> Result<Found, Error> {
    let oil = fluid("oil-vg46-40").ok_or("no oil")?;
    let stream = [0.03f64, 0.05, 0.07];
    let study = r#"{ "name": "Ball in oil", "kind": "flow", "material": "oil-vg46-40",
        "loads": { "oil": { "what": "stream", "amount": [0.03, 0.05, 0.07] } } }"#;
    let (got, unit) = ask(part("Ball", "steel", "sphere(d = 20, $fn = 96);")?, study, "drag")?;
    let speed = stream.iter().map(|v| v * v).sum::<f64>().sqrt();
    let reynolds = oil.density * speed * 0.02 / oil.viscosity;
    let share = 24.0 / reynolds * (1.0 + 0.1935 * reynolds.powf(0.6305));
    Ok(Found { got, known: share * 0.5 * oil.density * speed * speed * PI * 0.01f64.powi(2), unit })
}

/// Wind of 10 m/s on a box of 100 mm, face on: 1.05 times the push of the air it stops.
fn wind() -> Result<Found, Error> {
    let air = fluid("air-20").ok_or("no air")?;
    let study = r#"{ "name": "Box in the wind", "kind": "flow", "loads": { "wind": { "what": "stream", "amount": [10, 0, 0] } } }"#;
    // The coarsest grid, which costs least and is as near here as a finer one.
    let (got, unit) = ask_within(80_000_000, part("Box", "steel", "cube(100);")?, study, "drag")?;
    Ok(Found { got, known: 1.05 * 0.5 * air.density * 100.0 * 0.01, unit })
}
