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
