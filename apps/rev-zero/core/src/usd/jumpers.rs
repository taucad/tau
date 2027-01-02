//! The jumpers of a circuit, drawn as cords between their seats.
//!
//! Nothing here decides: the reader of circuits says where each goes (`electronics/open.rs`), and this gives it a shape, as a
//! tendon gets one.

use std::sync::Arc;

use openusd::usd::{Prim, Stage};
use openusd_schemas::geom::XformCache;

use super::tendons::{self, Cord, Drawn};
use super::{Space, failed, look, matrix, shown, stuff};
use crate::electronics::open::{self, Reading, Refused};
use crate::engine::EngineError;
use crate::kernel::{Input, Part, Plan, Stop};
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::posing::{self, Linkage};

/// Half as thick as a jumper with its cover looks, in millimetres. No number of a circuit follows from it.
const RADIUS: f64 = 0.7;

/// Whether what is drawn for a prim is a cord that no solver may take for a thing: a tendon, or a jumper.
pub(crate) fn is_cord(prim: &Prim) -> Result<bool, EngineError> {
    Ok(tendons::is_one(prim)? || open::is_wire(prim).map_err(failed)?)
}

/// The shape of each jumper that is shown, in millimetres with Z up, with its prim. The error is why a circuit cannot be read.
pub(super) fn shapes(stage: &Stage, to_ours: &Matrix) -> Result<Result<Vec<(Prim, Cord)>, String>, EngineError> {
    if !open::has_circuit(stage).map_err(failed)? {
        return Ok(Ok(Vec::new()));
    }
    let all = drawn(stage, to_ours, open::read(stage), &|_| None)?;
    Ok(all.map(|all| all.into_iter().map(|(prim, cord)| (prim, tendons::shaped(&cord))).collect()))
}

/// `body` says which body carries what is at a path.
fn drawn(
    stage: &Stage,
    to_ours: &Matrix,
    read: Result<Reading, Refused>,
    body: &dyn Fn(&str) -> Option<usize>,
) -> Result<Result<Vec<(Prim, Drawn)>, String>, EngineError> {
    let reading = match read {
        Ok(reading) => reading,
        Err(refused) => return Ok(Err(refused.to_string())),
    };
    let mut places = XformCache::default();
    // A hole opens towards the Z of its pin.
    let mut out = |pin: &str| -> Result<[f64; 3], EngineError> {
        let prim = stage.prim(pin).map_err(failed)?;
        let place = to_ours.then_inside(&matrix(places.local_to_world_transform(&prim).map_err(failed)?));
        let (from, to) = (place.apply([0.0; 3]), place.apply([0.0, 0.0, 1.0]));
        let way: [f64; 3] = std::array::from_fn(|i| to[i] - from[i]);
        let long = way.iter().map(|c| c * c).sum::<f64>().sqrt().max(1e-12);
        Ok(way.map(|c| c / long))
    };
    let mut found = Vec::new();
    for circuit in &reading.circuits {
        for jumper in open::jumpers(circuit, &mut out)? {
            let prim = stage.prim(jumper.path.as_str()).map_err(failed)?;
            if shown(&prim)?
                && let Some(cord) = tendons::jumper(jumper.points, jumper.pins.each_ref().map(|pin| body(pin)), RADIUS)
            {
                found.push((prim, cord));
            }
        }
    }
    Ok(Ok(found))
}

/// Puts the jumpers of a stage into the plan, each under the path of its prim, and its circuits for whoever tests them. A circuit
/// that cannot be read is told. What the joints move of the jumpers goes to `linkage`.
pub(super) fn draw(stage: &Stage, space: &Space, input: &Input<'_>, stop: &Stop, plan: &mut Plan, linkage: &mut Linkage) -> Result<(), EngineError> {
    stop.check()?;
    if !open::has_circuit(stage).map_err(failed)? {
        return Ok(());
    }
    let read = open::read(stage);
    plan.circuits.extend(open::texts(&read));
    let found = match drawn(stage, &space.to_ours, read, &|pin| linkage.carrier(pin))? {
        Ok(found) => found,
        Err(problem) => {
            plan.warnings.push(problem);
            return Ok(());
        }
    };
    for (prim, cord) in found {
        let look = look::of(&prim, input.files).map_err(failed)?;
        plan.show(&look);
        plan.parts.push(Part {
            name: Some(prim.path().to_string().into()),
            within: None,
            recipe: Arc::new(tendons::shaped(&cord)),
            transform: Matrix::IDENTITY,
            color: look.color,
            finish: look.finish,
            mode: DisplayMode::Solid,
            // Its copper is stated for its ohms, and is not what it weighs with its cover.
            made_of: None,
            made: stuff::made(&prim).map_err(failed)?.unwrap_or_default(),
            given: None,
            span: None,
        });
        linkage.cords.push(posing::Cord { name: prim.path().to_string(), drawn: cord });
    }
    Ok(())
}
