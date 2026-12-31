//! What the assistant is shown of physics (G1). A guide with a mistake in it makes the same mistake in many models.

use crate::run::{Example, Outcome, Report, length};

pub const EXAMPLES: &[Example] =
    &[Example { id: "G1", folder: "../../core/examples/physics/guide", entry: "scale.usda", fails: None, measure: gives_way }];

/// The example of the guide is put into a model that has the parts it speaks of. Its lever goes down as far as the guide says
/// that the assistant can work out by hand.
fn gives_way(example: &Example, report: &mut Report) -> Outcome {
    let pack: serde_json::Value = serde_json::from_str(include_str!("../../../content/pack.json"))?;
    let guide = pack["guides"]["try_model"].as_str().ok_or("the assistant is told nothing of physics")?;
    let shown = guide.split("```usda\n").nth(1).and_then(|rest| rest.split("```").next()).ok_or("the guide shows nothing")?;
    let mut run = example.run_of(
        |files| {
            if let Some(model) = files.get_mut("scale.usda") {
                *model = String::from_utf8_lossy(model).replace("    # What the assistant is shown goes here.\n", shown).into_bytes();
            }
        },
        &[],
        |_| {},
    )?;
    let g = length(run.world.gravity);
    let (lever, weight) = (run.body("Lever")?, run.body("Weight")?);
    // The weight hangs 65 mm from the hinge, and the lever has its middle 30 mm from it.
    let pulls = g * (run.mass(weight) * 0.065 + run.mass(lever) * 0.030);
    run.go(6.0)?;
    // 1 N m for each radian, as the guide says of 17453.
    report.near("how far the spring gives way, degrees", run.joint("Lever_spring")?, pulls.to_degrees(), 0.1);
    run.pull("Push", 0.2)?;
    run.go(6.0)?;
    report.near("the same with 0.2 N m of a hand, degrees", run.joint("Lever_spring")?, (pulls + 0.2).to_degrees(), 0.3);
    Ok(())
}
