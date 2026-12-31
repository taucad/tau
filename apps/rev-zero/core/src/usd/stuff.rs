//! What a prim is made of, from the materials bound to it, and what it weighs where the file gives that.

use openusd::usd::{Prim, SchemaBase as _, Stage};
use openusd::vt::Value;
use openusd_schemas::SchemaError;
use openusd_schemas::shade::MaterialBindingAPI;

use crate::engine::GivenMass;
use crate::kernel::Part;
use crate::materials::{self, MadeOf};
use crate::protocol::{PartWay, mass_given, weight_given};

/// Says how a part, or all that is below a prim, is made: one of the words of [`PartWay`].
const MADE: &str = "tau:part:made";

/// What turns a density of the table, in kg/m³, into the stage's own units of mass and length. `cubic_millimetres` is how
/// many of them one cube of its unit of length has.
pub(super) fn density_unit(stage: &Stage, cubic_millimetres: f64) -> Result<f64, SchemaError> {
    Ok(cubic_millimetres * 1e-9 / kilograms(stage)?)
}

/// How many kilograms the stage's unit of mass is.
fn kilograms(stage: &Stage) -> Result<f64, SchemaError> {
    Ok(stage.prim("/")?.metadata::<f64>("kilogramsPerUnit")?.filter(|unit| *unit > 0.0).unwrap_or(1.0))
}

/// Tells each part which mass counts for it, of those that its prim and the prims around it give (D735). A part's name is the
/// path of its prim.
pub(super) fn give(stage: &Stage, parts: &mut [Part]) -> Result<(), SchemaError> {
    let unit = kilograms(stage)?;
    for part in parts {
        let Some(name) = part.name.as_deref() else { continue };
        let outward: Vec<Prim> = stage.prim(name)?.ancestors().collect();
        let masses = outward.iter().map(|prim| mass(prim, unit)).collect::<Result<Vec<_>, _>>()?;
        part.given = weight_given(masses)
            .and_then(|(place, micrograms)| Some(GivenMass { by: outward.get(place)?.path().to_string(), micrograms }));
    }
    Ok(())
}

fn mass(prim: &Prim, unit: f64) -> Result<Option<u64>, SchemaError> {
    let written = match prim.attribute("physics:mass").get::<Value>()? {
        Some(Value::Float(mass)) => f64::from(mass),
        Some(Value::Double(mass)) => mass,
        _ => return Ok(None),
    };
    Ok(mass_given(written * unit))
}

/// The material bound for physics goes before the ordinary one, by USD's own rules. If the one that wins there is only a
/// finish, the nearest one that says what it is counts, because painted steel is steel.
pub(super) fn of(prim: &Prim, unit: f64) -> Result<Option<MadeOf>, SchemaError> {
    let bound = MaterialBindingAPI::from_prim_unchecked(prim.clone()).bound_material("physics", true)?;
    if let Some(bound) = bound
        && let Some(found) = read(bound.prim(), unit)?
    {
        return Ok(Some(found));
    }
    for holder in prim.ancestors() {
        for binding in ["material:binding:physics", "material:binding"] {
            let Some(target) = holder.relationship(binding).targets()?.into_iter().next() else { continue };
            if let Some(found) = read(&prim.stage().prim(target)?, unit)? {
                return Ok(Some(found));
            }
        }
    }
    Ok(None)
}

/// How a part is made: what the nearest prim says that says it. The word comes back when nobody knows it.
pub(super) fn made(prim: &Prim) -> Result<Result<Option<PartWay>, String>, SchemaError> {
    for holder in prim.ancestors() {
        let word = match holder.attribute(MADE).get::<Value>()? {
            Some(Value::String(word)) => word,
            Some(Value::Token(word)) => word.as_str().to_owned(),
            _ => continue,
        };
        return Ok(PartWay::named(&word).map(Some).ok_or(word));
    }
    Ok(Ok(None))
}

fn read(material: &Prim, unit: f64) -> Result<Option<MadeOf>, SchemaError> {
    let stated = match material.attribute("physics:density").get::<Value>()? {
        Some(Value::Float(density)) => Some(f64::from(density) / unit),
        Some(Value::Double(density)) => Some(density / unit),
        _ => None,
    };
    let id = match material.attribute(materials::usd::ID).get::<Value>()? {
        Some(Value::String(id)) => id,
        Some(Value::Token(id)) => id.as_str().to_owned(),
        _ => String::new(),
    };
    if let Some(fluid) = materials::fluid(&id) {
        return Ok(Some(MadeOf::filled(fluid, stated)));
    }
    let row = materials::material(&id);
    Ok(MadeOf::new(row, material.path().name(), stated))
}
