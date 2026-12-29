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
