//! How things rest, slide, roll, bounce and stick (C1 to C8).

use crate::run::{Example, Outcome, Report, Run, length, less};

pub const EXAMPLES: &[Example] = &[Example { id: "C4", folder: "ramp", entry: "ramp.usda", fails: None, measure: slides }];

/// What goes faster than this over what it lies on slides, in metres a second.
const SLIDES: f64 = 0.005;

/// Each block starts to slide where the slope is atan of the friction between it and the board. That is the geometric mean
/// of the two materials' own.
fn slides(example: &Example, report: &mut Report) -> Outcome {
    let mut run = example.run()?;
    let board = run.body("Board")?;
    let friction = |body: usize| run.world.bodies[body].shapes[0].material.friction;
    let blocks = ["Nylon", "Oak", "Rubber"];
    let mut left = Vec::new();
    for name in blocks {
        let body = run.body(name)?;
        let slope = (friction(board) * friction(body)).sqrt().atan().to_degrees();
        left.push((name, body, slope, None));
    }
    run.go(0.5)?;
    // Where a block is on the board. One that holds on creeps a little, so what counts is how fast it goes.
    let on_board = |run: &Run, body: usize| run.moved(board).inverse().apply(run.at(body));
    let mut before: Vec<_> = left.iter().map(|(_, body, ..)| on_board(&run, *body)).collect();
    while run.time() < 16.0 && left.iter().any(|(.., slid)| slid.is_none()) {
        run.go(0.02)?;
        for ((_, body, _, slid), before) in left.iter_mut().zip(&mut before) {
            let now = on_board(&run, *body);
            if slid.is_none() && length(less(now, *before)) > 0.02 * SLIDES {
                *slid = Some(run.joint("Tilt")?);
            }
            *before = now;
        }
    }
    for (name, _, slope, slid) in left {
        report.near(&format!("slope at which {name} slides, degrees"), slid.unwrap_or(f64::NAN), slope, 1.0);
    }
    Ok(())
}
