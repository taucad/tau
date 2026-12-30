//! What a project's models are designed for, and what follows from it for the kernel.

use super::Making;

/// The way of making a thing that its design keeps to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Design {
    /// Like the real product, whatever that is made of. What a project has until somebody says otherwise.
    Realistic,
    /// For a 3D printer at home.
    Printing,
    /// Cut from one flat sheet, then bent.
    SheetMetal,
}

/// Whether the kernel for a new model still depends on what is asked for.
#[cfg_attr(not(kani), uniffi::export)]
pub fn design_leaves_kernel_open(design: Design) -> bool {
    design == Design::Printing
}

/// The kernel for a new model while the person leaves it to Rev0. `likely` is what the words of the request suggest.
///
/// Rounded edges, even walls and lofts are what a real product looks like, and only exact shapes have
/// them. A sheet is bent about true cylinders, and a workshop takes nothing but a STEP file of them.
#[cfg_attr(not(kani), uniffi::export)]
pub fn making_for(design: Design, likely: Making) -> Making {
    if design_leaves_kernel_open(design) { likely } else { Making::Exact }
}

/// Whether models made in this way can be all that the design asks for. The person's own choice of a
/// kernel holds even when they cannot, and then they are told.
#[cfg_attr(not(kani), uniffi::export)]
pub fn design_suits(design: Design, made: Making) -> bool {
    design != Design::SheetMetal || made != Making::Solids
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
