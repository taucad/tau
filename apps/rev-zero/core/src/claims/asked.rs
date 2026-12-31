//! What the assistant asks to have proved, read from the input of its tool. A claim that is not complete is refused as a
//! whole with what is missing, so that nothing else than what was meant is ever proved.
//!
//! Nothing here decides whether a claim holds: it reads names and numbers, and `promise.rs`, `triangles.rs` and `gap.rs` judge.

use serde_json::Value;

use super::{Claim, ClaimKind, ClaimRegion};
use crate::names::written_number;

/// Each may take seconds.
const MOST_CLAIMS: usize = 8;

#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum ClaimsAsked {
    Asked {
        claims: Vec<Claim>,
        everywhere: bool,
    },
    /// What to tell the assistant.
    Unclear {
        reason: String,
    },
}

/// Read the input of the tool `check_claims`.
#[uniffi::export]
pub fn claims_asked(input: &str) -> ClaimsAsked {
    let input: Value = serde_json::from_str(input).unwrap_or_default();
    let asked = input["claims"].as_array().map_or(&[][..], Vec::as_slice);
    if asked.is_empty() || asked.len() > MOST_CLAIMS {
        return ClaimsAsked::Unclear { reason: format!("Give between 1 and {MOST_CLAIMS} claims.") };
    }
    let mut claims = Vec::new();
    for (place, one) in asked.iter().enumerate() {
        match claim(one) {
            Ok(claim) => claims.push(claim),
            Err(missing) => return ClaimsAsked::Unclear { reason: format!("Claim {} {missing}. Nothing was checked.", place + 1) },
        }
    }
    ClaimsAsked::Asked { claims, everywhere: input["every_position"].as_bool().unwrap_or(false) }
}

fn claim(input: &Value) -> Result<Claim, &'static str> {
    let point = |name: &str, missing| match input[name].as_array().map(Vec::as_slice) {
        Some([x, y, z]) => [x, y, z].map(number).into_iter().collect::<Option<Vec<_>>>().ok_or(missing),
        _ => Err(missing),
    };
    let size = |name: &str, missing| number(&input[name]).ok_or(missing);
    let from = || point("from", "needs “from” with three numbers");
    let to = || point("to", "needs “to” with three numbers");
    let diameter = || size("diameter", "needs a “diameter”");
    let name = input["name"].as_str().filter(|name| !name.trim().is_empty()).ok_or("needs a “name”")?.to_owned();
    if input["material"].as_str() == Some("apart") {
        let part = |place: usize| match input["parts"].as_array().map(Vec::as_slice) {
            Some(parts @ [_, _]) => parts[place].as_str().map(|part| part.trim().to_owned()).filter(|part| !part.is_empty()),
            _ => None,
        };
        let missing = "needs “parts” with the names of two parts";
        let region = ClaimRegion::Parts { one: part(0).ok_or(missing)?, other: part(1).ok_or(missing)?, gap: size("gap", "needs a “gap”")? };
        return Ok(Claim { name, kind: ClaimKind::Apart, region });
    }
    if input["material"].as_str() == Some("volume") {
        let region = ClaimRegion::Volume { least: size("least", "needs the “least” volume")?, most: size("most", "needs the “most” volume")? };
        return Ok(Claim { name, kind: ClaimKind::Weighs, region });
    }
    if input["material"].as_str() == Some("true_shape") {
        let within = size("off", "needs “off”, how far it may be off")?;
        // All of the model, or a box of it.
        let (from, to) = if input["from"].is_null() && input["to"].is_null() { (Vec::new(), Vec::new()) } else { (from()?, to()?) };
        return Ok(Claim { name, kind: ClaimKind::Follows, region: ClaimRegion::Surface { within, from, to } });
    }
    let gap = || size("gap", "needs a “gap”");
    if let Some(motion) = input["motion"].as_str() {
        let parts = || match input["parts"].as_array().map(Vec::as_slice) {
            Some([one, other]) => name_of(one).zip(name_of(other)),
            _ => None,
        };
        let pair = || parts().ok_or("needs “parts” with the names of two parts, the one that moves last");
        let toward = || point("toward", "needs “toward” with three numbers");
        let region = match motion {
            "turns" => {
                let ((one, other), start) = (pair()?, number(&input["start"]).unwrap_or_else(|| "0".to_owned()));
                ClaimRegion::Hinge { one, other, from: from()?, to: to()?, start, end: size("end", "needs the angle at its “end”")?, gap: gap()? }
            }
            "slides" => {
                let (one, other) = pair()?;
                ClaimRegion::Slide { one, other, by: point("by", "needs “by” with three numbers")?, gap: gap()? }
            }
            "comes_out" => ClaimRegion::Way { part: name_of(&input["part"]).ok_or("needs a “part”")?, toward: toward()?, gap: gap()? },
            "goes_together" => ClaimRegion::Assembly { gap: gap()? },
            "tool_reaches" => ClaimRegion::Reach {
                at: point("at", "needs “at” with three numbers")?,
                toward: toward()?,
                diameter: diameter()?,
                length: size("length", "needs the “length” of the tool that stands out of its holder")?,
                holder: size("holder", "needs the diameter of the “holder”")?,
            },
            _ => return Err("needs “motion”: turns, slides, comes_out, goes_together or tool_reaches"),
        };
        return Ok(Claim { name, kind: ClaimKind::Moves, region });
    }
    if let Some(made) = input["made"].as_str() {
        let part = name_of(&input["part"]);
        let region = match made {
            "walls" => ClaimRegion::Walls { part, least: size("least", "needs the “least” thickness")? },
            "printed" => {
                let up = if input["up"].is_null() { ["0", "0", "1"].map(str::to_owned).to_vec() } else { point("up", "needs “up” with three numbers")? };
                ClaimRegion::Print { part, up, angle: number(&input["angle"]).unwrap_or_else(|| "45".to_owned()) }
            }
            _ => return Err("needs “made”: walls or printed"),
        };
        return Ok(Claim { name, kind: ClaimKind::Made, region });
    }
    if input["material"].is_null() {
        return Err("needs one of “material”, “motion” and “made”");
    }
    let region = match input["shape"].as_str() {
        Some("box") => ClaimRegion::Box { from: from()?, to: to()? },
        Some("bar") => ClaimRegion::Rod { from: from()?, to: to()?, diameter: diameter()? },
        Some("ring") => {
            ClaimRegion::Tube { from: from()?, to: to()?, diameter: diameter()?, hole: size("hole", "needs a “hole”")? }
        }
        Some("ball") => {
            ClaimRegion::Ball { center: point("center", "needs a “center” with three numbers")?, diameter: diameter()? }
        }
        _ => return Err("needs a “shape”: box, bar, ring or ball"),
    };
    let kind = match input["material"].as_str() {
        Some("none") => ClaimKind::Free,
        Some("full") => ClaimKind::Solid,
        Some("all_within") => ClaimKind::Within,
        _ => return Err("needs “material”: none, full, all_within, apart, volume or true_shape"),
    };
    Ok(Claim { name, kind, region })
}

fn name_of(input: &Value) -> Option<String> {
    input.as_str().map(|name| name.trim().to_owned()).filter(|name| !name.is_empty())
}

/// Models write a number either way.
fn number(input: &Value) -> Option<String> {
    match input {
        Value::String(text) => Some(text.trim().to_owned()).filter(|text| !text.is_empty()),
        Value::Number(number) => number.as_f64().map(written_number),
        _ => None,
    }
}
