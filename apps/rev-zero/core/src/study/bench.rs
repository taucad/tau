//! A study whose answer is known, for the timing in Settings: oil through a square tube, asked as any other study.
//!
//! Nothing here decides: it writes down one part, one question and what a formula from a book gives for it.

use super::{Study, StudyFault, StudyPlacedPart, study_from_json};
use crate::PartMesh;
use crate::materials::fluid;

/// Millimetres: how long the tube is, and half its width inside and outside.
const LONG: f32 = 30.0;
const INSIDE: f32 = 5.0;
const OUTSIDE: f32 = 7.0;
const OIL: &str = "oil-vg46-40";
/// Metres a second.
const SPEED: f64 = 0.02;
/// Pressure lost in a long square tube is this times thickness, speed and length, by the square of its width (R. K. Shah
/// and A. L. London, 1978: friction factor times Reynolds number is 56.91, and half of that counts).
const SQUARE: f64 = 28.454;

#[derive(uniffi::Record)]
pub struct StudyBench {
    pub study: Study,
    pub parts: Vec<StudyPlacedPart>,
    /// The pressure that it costs, in pascals, by the formula.
    pub known: f64,
}

/// The study, what it asks about and what has to come out.
#[uniffi::export]
pub fn study_bench() -> Result<StudyBench, StudyFault> {
    let Some(oil) = fluid(OIL) else { return Err(StudyFault::one("The oil is missing.")) };
    let study = study_from_json(format!(
        r#"{{ "name": "Oil through a tube", "kind": "flow", "material": "{OIL}", "held": [{{ "how": "open", "on": {{ "side": "right" }} }}],
            "loads": {{ "oil": {{ "what": "stream", "on": {{ "side": "left" }}, "amount": [{SPEED}, 0, 0] }} }} }}"#
    ))?;
    let transform = (0..16).map(|i| if i % 5 == 0 { 1.0 } else { 0.0 }).collect();
    let part = StudyPlacedPart { mesh: tube(), transform, name: Some("/Model/Tube".into()), material: Some("pla".into()), circuits: vec![] };
    let width = f64::from(2.0 * INSIDE) / 1e3;
    Ok(StudyBench { study, parts: vec![part], known: SQUARE * oil.viscosity * SPEED * f64::from(LONG) / 1e3 / (width * width) })
}

/// Along x, with both ends open.
fn tube() -> PartMesh {
    let (mut vertices, mut indices, mut count) = (vec![], vec![], 0u32);
    let mut face = |corners: [[f32; 3]; 4], facing: [f32; 3]| {
        vertices.extend(corners.iter().flat_map(|corner| corner.iter().chain(&facing)).flat_map(|v| v.to_le_bytes()));
        indices.extend([0, 1, 2, 0, 2, 3].iter().flat_map(|n| (count + n).to_le_bytes()));
        count += 4;
    };
    // Round the axis, seen from the end of it.
    let round = [[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0f32]];
    for (n, a) in round.iter().enumerate() {
        let b = &round[(n + 1) % 4];
        let at = |x: f32, half: f32, [y, z]: &[f32; 2]| [x, half * y, half * z];
        let out = [0.0, (a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];
        face([at(0.0, OUTSIDE, a), at(0.0, OUTSIDE, b), at(LONG, OUTSIDE, b), at(LONG, OUTSIDE, a)], out);
        face([at(0.0, INSIDE, b), at(0.0, INSIDE, a), at(LONG, INSIDE, a), at(LONG, INSIDE, b)], out.map(|v| -v));
        face([at(LONG, OUTSIDE, a), at(LONG, OUTSIDE, b), at(LONG, INSIDE, b), at(LONG, INSIDE, a)], [1.0, 0.0, 0.0]);
        face([at(0.0, OUTSIDE, b), at(0.0, OUTSIDE, a), at(0.0, INSIDE, a), at(0.0, INSIDE, b)], [-1.0, 0.0, 0.0]);
    }
    PartMesh { vertices, indices, edges: vec![], triangle_count: count / 2 }
}
