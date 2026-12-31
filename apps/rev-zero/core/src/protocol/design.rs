//! What a project's models are designed for, and what follows from it for the kernel.

use super::Making;

/// The way of making a thing that its design keeps to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Design {
    /// Like the real product, whatever that is made of. What a project has until somebody says otherwise.
    Realistic,
    /// For a 3D printer at home, which lays melted plastic.
    Printing,
    /// For a 3D printer that hardens liquid resin with light.
    Resin,
    /// Cut from one flat sheet, then bent.
    SheetMetal,
    /// Cut from a block or a bar by a machine that follows the file.
    Machining,
    /// Sawn from timber and sheets that a shop sells, and put together with standard fittings.
    Woodworking,
}

/// Whether the kernel for a new model still depends on what is asked for.
#[cfg_attr(not(kani), uniffi::export)]
pub fn design_leaves_kernel_open(design: Design) -> bool {
    matches!(design, Design::Printing | Design::Resin)
}

/// The kernel for a new model while the person leaves it to Rev0. `likely` is what the words of the request suggest.
///
/// Rounded edges, even walls and lofts are what a real product looks like, and only exact shapes have
/// them. A sheet is bent about true cylinders, a cutter is led along true curves, and a workshop takes nothing but a
/// STEP file of them. Timber is cut at angles that exact shapes have as they are.
#[cfg_attr(not(kani), uniffi::export)]
pub fn making_for(design: Design, likely: Making) -> Making {
    if design_leaves_kernel_open(design) { likely } else { Making::Exact }
}

/// Whether models made in this way can be all that the design asks for. The person's own choice of a
/// kernel holds even when they cannot, and then they are told.
#[cfg_attr(not(kani), uniffi::export)]
pub fn design_suits(design: Design, made: Making) -> bool {
    !matches!(design, Design::SheetMetal | Design::Machining) || made != Making::Solids
}

/// Whether a finished shape is looked at for what would go wrong when it is made that way.
#[must_use]
pub fn design_is_judged(design: Design) -> bool {
    matches!(design, Design::Printing | Design::Resin | Design::Machining)
}

/// The widest underside that plastic spans between two sides without sagging much, in millimetres.
pub const BRIDGE: f64 = 10.0;
/// The furthest that it hangs out with one side held. The foot of a rounding of 2 mm does.
pub const LEDGE: f64 = 1.5;

/// Whether an underside flatter than 45 degrees comes out without supports. `wide` is in millimetres, and `is_bridge`
/// says that it is held on opposite sides.
pub fn prints_unheld(wide: f64, is_bridge: bool) -> bool {
    wide <= if is_bridge { BRIDGE } else { LEDGE }
}

/// Whether a body with this much of its underside on the bed stays there while it prints. Both are in whole square
/// millimetres; `foot` is the box around it, seen from above.
pub fn sticks_to_bed(contact: u32, foot: u32) -> bool {
    contact >= (foot / 20).min(400)
}

/// Within this of a body's lowest point a surface lies on the bed. As thick as a coarse first layer.
const FIRST_LAYER: f64 = 0.3;

/// Smaller undersides leave no mark that anybody would see.
const LEAST_AREA: f64 = 4.0;

pub fn lies_on_bed(height: f64, lowest: f64) -> bool {
    height <= lowest + FIRST_LAYER
}

/// Whether a face looks down and lies flatter than 45 degrees. `up` is the part of its normal that points up, and `long`
/// how long the normal is. A bevel of exactly 45 degrees prints, so there is a little to spare. A face without a size is
/// none.
pub fn needs_holding(up: f64, long: f64) -> bool {
    long >= 1e-12 && up <= -0.72 * long
}

/// Whether an underside is held like a bridge: on sides that face away from each other, and not only around a foot in its
/// middle. `held`: how much of its edge has something below. `lean`: how far those sides face one way, at most `held`.
/// `outward`: whether they face away from its middle, all in all.
pub fn is_bridge(held: f64, lean: f64, outward: f64) -> bool {
    held > 0.0 && lean < 0.5 * held && outward > 0.0
}

/// Whether an underside is as wide as the shorter side of its box. Otherwise it is a ring or a long bent strip, which is as
/// wide as its area makes it.
pub fn fills_its_box(area: f64, sides: [f64; 2]) -> bool {
    area > 0.6 * sides[0] * sides[1]
}

pub fn is_worth_telling(area: f64) -> bool {
    area >= LEAST_AREA
}

/// Whether a cutter that comes along a way can cut a face. `lean` is the cosine between the way back out and the face's
/// own direction, so it is below nothing from behind. `is_free` looks whether nothing of the part stands in the way, which takes long.
/// Along a face, as in a hole, the side of the cutter does it.
pub fn cutter_comes_to(lean: f64, is_free: impl FnOnce() -> bool) -> bool {
    lean > -1e-3 && is_free()
}

/// Whether a place that no cutter comes to is worth a word, in square millimetres. Smaller ones are engraving and noise.
pub fn unreached_counts(area: f64) -> bool {
    area >= 30.0
}

/// Whether a sharp inside corner is, in millimetres. Shorter ones are those of a key's hole in a screw or a nut.
pub fn sharp_corner_counts(long: f64) -> bool {
    long >= 3.0
}

/// How a printer that lays melted plastic fills a part.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Filling {
    /// Thickness of its walls, floors and lids, in thousandths of a millimetre.
    pub walls: u16,
    /// How much of the space inside them is plastic, in hundredths.
    pub infill: u8,
}

/// What slicers do when nobody changes them: three lines of 0.4 mm, and 15 in 100 inside.
pub const USUAL_FILLING: Filling = Filling { walls: 1_200, infill: 15 };
/// Resin that goes into supports, in hundredths of the part.
const RESIN_SUPPORTS: u64 = 20;
/// What a block or a bar is larger than the part, on each side, to be held and faced, in hundredths of a millimetre.
const ALLOWANCE: u64 = 300;
/// Longer sides count as this, so that the product of three fits. It is 21 metres.
const LONGEST: u32 = 1 << 21;

/// How much material a part takes, in cubic millimetres.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct MaterialNeeded {
    /// What the finished part holds. Its weight comes from this.
    pub in_part: u64,
    /// What has to be there to make it: the block, the piece of sheet, or the part with its supports.
    pub bought: u64,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn usual_filling() -> Filling {
    USUAL_FILLING
}

/// The plastic in a print of `solid` whose walls take `walls` of it.
pub fn printed(walls: u64, solid: u64, infill: u8) -> u64 {
    walls + (solid - walls) * u64::from(infill.min(100)) / 100
}

/// How much material a part takes when it is made as `design` says. `volume` is what its shape encloses in cubic
/// millimetres, `area` its surface in square millimetres, and `sides` the box around it. For sheet metal that is
/// the box around the flat pattern, whose height is the thickness.
#[cfg_attr(not(kani), uniffi::export)]
pub fn material_needed(design: Design, volume: u32, area: u32, sides: Sides, filling: Filling) -> MaterialNeeded {
    let solid = u64::from(volume);
    let block = |more: u64| {
        let [x, y, z] = [sides.x, sides.y, sides.z].map(|side| u64::from(side.min(LONGEST)) + more);
        x * y * z / 1_000_000
    };
    let (in_part, bought) = match design {
        Design::Realistic => (solid, solid),
        Design::Printing => {
            let walls = (u64::from(area) * u64::from(filling.walls) / 1_000).min(solid);
            let all = printed(walls, solid, filling.infill);
            (all, all)
        }
        Design::Resin => (solid, solid + solid * RESIN_SUPPORTS / 100),
        Design::SheetMetal => (solid, block(0)),
        Design::Machining => (solid, block(2 * ALLOWANCE)),
        // The piece before its ends are cut at an angle. What is left of a board counts in the list of timber and not here.
        Design::Woodworking => (solid, block(0)),
    };
    // A box that is too small for its part was measured wrong, and nobody gets a part out of less than it holds.
    MaterialNeeded { in_part, bought: bought.max(in_part) }
}

/// The lengths of a box, in hundredths of a millimetre.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Sides {
    pub x: u32,
    pub y: u32,
    pub z: u32,
}
