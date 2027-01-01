//! What things are made of: one table of real materials, for weight, physics and looks alike.
//!
//! Every value is in SI units and comes from the material's `source`. A value nobody has a source for is `None`, never a
//! guess. A solver cannot run without friction, bounce and damping, so those are always there, and
//! [`Material::estimated`] names the ones that are ours.
//!
//! The compiler checks every row ([`is_sound`]): a table that breaks a rule does not build.

mod fluid;
mod made_of;
mod table;
pub(crate) mod usd;
pub(crate) mod workshop;

pub use fluid::{Fluid, Frozen, fluid, fluids};
pub(crate) use made_of::MadeOf;

use crate::protocol::Design;

/// A material as it can be bought, in the condition its name states.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Material {
    /// Never changes once shipped: "aluminium-6061-t6".
    pub id: &'static str,
    /// What a person reads: "Aluminium 6061".
    pub name: &'static str,
    pub family: Family,
    /// kg/m³.
    pub density: f64,
    /// Stiffness in Pa. Along the grain for wood.
    pub young: Option<f64>,
    pub poisson: Option<f64>,
    /// Pa. `None`: it breaks before it yields, or nobody knows.
    pub yield_strength: Option<f64>,
    /// Pa.
    pub tensile_strength: Option<f64>,
    /// 0.12 is 12%.
    pub stretch_at_break: Option<f64>,
    /// Sliding, clean and dry, against itself.
    pub friction: f64,
    /// Share of the speed kept in a bounce, from 0 to 1.
    pub bounce: f64,
    /// Share of critical, for soft bodies.
    pub damping: f64,
    /// Which of the last three no source gives.
    pub estimated: &'static [Estimate],
    pub look: Look,
    /// Where the values above come from.
    pub source: &'static str,
    pub across: Across,
    pub heat: Heat,
    pub electric: Electric,
    /// The load that breaks it after so many cycles, from the greatest load to the least.
    pub fatigue: &'static [Fatigue],
    /// Where the four before this come from, and how warm it was. Empty when none is known.
    pub more_source: &'static str,
}

/// Across the grain of wood, and across the layers of a print. All `None` when it is alike in every direction or
/// nobody knows.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Across {
    /// Pa.
    pub young: Option<f64>,
    /// Pa.
    pub tensile_strength: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Heat {
    /// W/(m·K). Across the grain of wood and through the layers of a print, which is how they are measured.
    pub conductivity: Option<f64>,
    /// The same along the grain or the layers, where it differs.
    pub conductivity_along: Option<f64>,
    /// J/(kg·K).
    pub specific_heat: Option<f64>,
    /// Share of its length that it grows by for each kelvin.
    pub expansion: Option<f64>,
    /// °C. Where a plastic without crystals turns from soft to hard as it cools, its glass transition. One with crystals
    /// shrinks as they grow, which this does not say.
    pub sets_at: Option<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Electric {
    /// Ω·m.
    pub resistivity: Option<f64>,
    /// Against that of empty space.
    pub permittivity: Option<f64>,
    /// The field that breaks through it, in V/m.
    pub breakdown: Option<f64>,
    /// Against that of empty space. For iron and steel, the most it reaches. For a magnet, along its line of return.
    pub permeability: Option<f64>,
    /// What a magnet keeps when nothing magnetises it, in T.
    pub remanence: Option<f64>,
    /// The most that iron or steel adds to a field by itself, in T.
    pub saturation: Option<f64>,
}

/// A load swung evenly to both sides, and after about how many cycles it breaks the material.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fatigue {
    /// Pa, from the middle to the peak.
    pub stress: f64,
    pub cycles: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
    Metal,
    Plastic,
    Rubber,
    Wood,
    Glass,
    Ceramic,
    Stone,
    Foam,
    Fabric,
    Tissue,
    Food,
}

/// A value that is ours, and not from a source.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Estimate {
    Friction,
    Bounce,
    Damping,
}

/// How a material looks when nothing covers it.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Look {
    /// Red, green and blue as light, which is how USD states them. With a picture, its middle tone.
    pub color: [f32; 3],
    pub opacity: f32,
    pub metalness: f32,
    pub roughness: f32,
    pub picture: Option<Grain>,
}

/// A picture of a surface from `surfaces/`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Grain {
    pub file: &'static str,
    /// What the picture is multiplied by.
    pub tint: [f32; 3],
}

/// The id as the tables have it, of a material or of a fluid.
pub(crate) fn known_id(id: &str) -> Option<&'static str> {
    material(id).map(|row| row.id).or_else(|| fluid(id).map(|row| row.id))
}

impl Look {
    /// Red, green, blue and opacity as a screen takes them.
    pub(crate) fn shown(&self) -> [f32; 4] {
        let [r, g, b] = shown(self.color);
        [r, g, b, self.opacity]
    }
}

/// A colour as a screen takes it, from one stated as light.
pub(crate) fn shown(light: [f32; 3]) -> [f32; 3] {
    light.map(|channel| channel.max(0.0).powf(1.0 / 2.2))
}

pub fn material(id: &str) -> Option<&'static Material> {
    table::MATERIALS.iter().find(|material| material.id == id)
}

/// Whether a part of this material is made in the way of a `design`. In a project for printing, a brass insert is still
/// bought.
pub(crate) fn is_made_by(design: Design, row: &Material) -> bool {
    match design {
        Design::Realistic => false,
        Design::Printing => {
            matches!(row.id, "pla" | "petg" | "abs" | "nylon-6" | "nylon-12" | "polycarbonate" | "polypropylene" | "tpu-95a")
        }
        Design::Resin => row.id == "resin",
        Design::SheetMetal => matches!(row.family, Family::Metal),
        Design::Machining => matches!(row.family, Family::Metal | Family::Plastic | Family::Wood) && row.id != "resin",
        Design::Woodworking => matches!(row.family, Family::Wood) && !matches!(row.id, "cork" | "cardboard"),
    }
}

/// What a part of a project for a `design` is made of when nobody says. The assistant is told the same materials. `None`
/// where it could be anything.
pub(crate) fn usual(design: Design) -> Option<&'static Material> {
    material(match design {
        Design::Realistic => return None,
        Design::Printing => "pla",
        Design::Resin => "resin",
        Design::SheetMetal => "steel-s235",
        Design::Machining => "aluminium-6061-t6",
        Design::Woodworking => "pine-radiata",
    })
}

/// All there are, in the order a person should see them.
pub fn materials() -> &'static [Material] {
    table::MATERIALS
}

/// Whether a row can be true of a real material. The bounds are physics, but for the density, which only has to catch
/// a value in g/cm³: from the lightest foam to osmium.
const fn is_sound(material: &Material) -> bool {
    let Material { density, friction, bounce, damping, look, .. } = *material;
    is_id(material.id)
        && !material.name.is_empty()
        && !material.source.is_empty()
        && density >= 5.0
        && density <= 23_000.0
        && is_positive(material.young)
        && is_positive(material.yield_strength)
        && is_positive(material.tensile_strength)
        && is_positive(material.stretch_at_break)
        // A material that gives way keeps its volume at most.
        && match material.poisson { Some(ratio) => ratio >= 0.0 && ratio < 0.5, None => true }
        // It yields before it breaks.
        && match (material.yield_strength, material.tensile_strength) {
            (Some(gives), Some(breaks)) => gives <= breaks,
            _ => true,
        }
        // Stress in pascals and stiffness in megapascals would not get past this.
        && match (material.tensile_strength, material.young) {
            (Some(breaks), Some(young)) if !matches!(material.family, Family::Rubber | Family::Foam) => breaks < young,
            _ => true,
        }
        && is_positive(material.across.young)
        && is_positive(material.across.tensile_strength)
        && is_positive(material.heat.conductivity)
        && is_positive(material.heat.conductivity_along)
        // Water, at 4184, holds more heat than any solid here. This catches a value in J/(g·K).
        && match material.heat.specific_heat { Some(heat) => heat > 50.0 && heat < 4184.0, None => true }
        // This catches a value in millionths.
        && match material.heat.expansion { Some(share) => share > 0.0 && share < 1e-3, None => true }
        // A value in kelvin would get past no plastic here.
        && match material.heat.sets_at { Some(degrees) => degrees > 20.0 && degrees < 250.0, None => true }
        && is_positive(material.electric.resistivity)
        // Nothing solid is below empty space.
        && match material.electric.permittivity { Some(times) => times >= 1.0, None => true }
        && is_positive(material.electric.breakdown)
        && is_positive(material.electric.permeability)
        // More than iron itself can hold is a value in gauss.
        && match material.electric.remanence { Some(field) => field > 0.0 && field < 2.2, None => true }
        && match material.electric.saturation { Some(field) => field > 0.0 && field < 2.5, None => true }
        && wears_out(material)
        // What is known has a source.
        && (!material.more_source.is_empty() || knows_no_more(material))
        && friction > 0.0
        && friction <= 2.0
        && is_share(bounce as f32)
        && is_share(damping as f32)
        && is_share(look.color[0])
        && is_share(look.color[1])
        && is_share(look.color[2])
        && look.opacity > 0.0
        && is_share(look.opacity)
        && is_share(look.metalness)
        && is_share(look.roughness)
}

/// Less load lasts longer, and no load that takes many cycles is above the one that breaks it at once.
const fn wears_out(material: &Material) -> bool {
    let points = material.fatigue;
    let mut at = 0;
    while at < points.len() {
        let Fatigue { stress, cycles } = points[at];
        let below = match material.tensile_strength { Some(breaks) => stress < breaks, None => true };
        let falls = at == 0 || (stress < points[at - 1].stress && cycles > points[at - 1].cycles);
        if !(stress > 0.0 && cycles >= 1.0 && below && falls) {
            return false;
        }
        at += 1;
    }
    true
}

const fn knows_no_more(material: &Material) -> bool {
    let Material { across, heat, electric, fatigue, .. } = *material;
    fatigue.is_empty()
        && matches!(across, Across { young: None, tensile_strength: None })
        && matches!(
            heat,
            Heat { conductivity: None, conductivity_along: None, specific_heat: None, expansion: None, sets_at: None }
        )
        && matches!(
            electric,
            Electric { resistivity: None, permittivity: None, breakdown: None, permeability: None, remanence: None, saturation: None }
        )
}

const fn is_positive(value: Option<f64>) -> bool {
    match value {
        Some(value) => value > 0.0 && value.is_finite(),
        None => true,
    }
}

const fn is_share(value: f32) -> bool {
    value >= 0.0 && value <= 1.0
}

/// Small letters, digits and hyphens, so that it can stand in any file and any address.
const fn is_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        if !matches!(bytes[at], b'a'..=b'z' | b'0'..=b'9' | b'-') {
            return false;
        }
        at += 1;
    }
    !bytes.is_empty()
}

const fn is_same(one: &str, other: &str) -> bool {
    let (one, other) = (one.as_bytes(), other.as_bytes());
    if one.len() != other.len() {
        return false;
    }
    let mut at = 0;
    while at < one.len() {
        if one[at] != other[at] {
            return false;
        }
        at += 1;
    }
    true
}

const _: () = {
    let all = table::MATERIALS;
    let mut at = 0;
    while at < all.len() {
        assert!(is_sound(&all[at]), "a material breaks a rule of `is_sound`");
        let mut before = 0;
        while before < at {
            assert!(!is_same(all[before].id, all[at].id), "two materials have the same id");
            assert!(!is_same(all[before].name, all[at].name), "two materials have the same name");
            before += 1;
        }
        at += 1;
    }
};
