//! Which line of the list a piece is on (docs/decisions/bill-of-materials.md, D1021).
//!
//! `specs/bom-lean/Lines.lean` has that every piece is on exactly one line or named gap, or inside a bought thing that is on
//! one, for a model of any size.

use super::PartWay;

/// Where a piece is in the list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum BomLine {
    /// Inside a thing that is bought whole, which is on a line itself (D720). It is counted there and nowhere else.
    Inside,
    Buy,
    Make,
    /// Nobody can say how it is made or got. It is never "to make".
    Unclear,
    /// It could not be built, so nothing of it is known but its name.
    NotBuilt,
}

/// The line of a piece. `is_inside` is D720's answer (`part_bom`), and `is_built` whether the piece has a shape.
pub fn bom_line(is_inside: bool, is_built: bool, way: Option<PartWay>) -> BomLine {
    if is_inside {
        return BomLine::Inside;
    }
    match way {
        Some(PartWay::Bought) => BomLine::Buy,
        // What is bought needs no shape to be bought. What is made does.
        _ if !is_built => BomLine::NotBuilt,
        None => BomLine::Unclear,
        Some(PartWay::Printing | PartWay::Resin | PartWay::SheetMetal | PartWay::Machining | PartWay::Woodworking) => BomLine::Make,
    }
}
