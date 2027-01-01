//! How each part of a model is made, where that is not how the project is designed.
//!
//! A printed case has bought screws, and may have a lid of bent sheet. What a part weighs, what it takes and what would go
//! wrong with it depend on its own way, and not on the project's.

use super::{Design, design_is_judged};

/// How one part comes to be.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PartWay {
    /// Laid in layers of melted plastic.
    Printing,
    /// Hardened from liquid resin.
    Resin,
    /// Cut from flat sheet and bent.
    SheetMetal,
    /// Cut from a block or a bar.
    Machining,
    /// Sawn from timber or a sheet.
    Woodworking,
    /// Taken from a shelf as it is.
    Bought,
}

pub const PART_WAYS: [PartWay; 6] = [PartWay::Printing, PartWay::Resin, PartWay::SheetMetal, PartWay::Machining, PartWay::Woodworking, PartWay::Bought];

impl PartWay {
    /// As models and projects write it. All but the last are the names that designs have too.
    pub fn word(self) -> &'static str {
        match self {
            Self::Printing => "3d-printing",
            Self::Resin => "resin-printing",
            Self::SheetMetal => "sheet-metal",
            Self::Machining => "cnc-machining",
            Self::Woodworking => "woodworking",
            Self::Bought => "bought",
        }
    }

    pub fn named(word: &str) -> Option<Self> {
        PART_WAYS.into_iter().find(|way| way.word() == word)
    }
}

/// The way that a whole project of this design is made in. Real products are made in many.
pub fn way_of_design(design: Design) -> Option<PartWay> {
    match design {
        Design::Realistic => None,
        Design::Printing => Some(PartWay::Printing),
        Design::Resin => Some(PartWay::Resin),
        Design::SheetMetal => Some(PartWay::SheetMetal),
        Design::Machining => Some(PartWay::Machining),
        Design::Woodworking => Some(PartWay::Woodworking),
    }
}

/// The design whose rules count for a part. What nobody here makes is only what it is.
pub fn design_of_way(way: Option<PartWay>) -> Design {
    match way {
        None | Some(PartWay::Bought) => Design::Realistic,
        Some(PartWay::Printing) => Design::Printing,
        Some(PartWay::Resin) => Design::Resin,
        Some(PartWay::SheetMetal) => Design::SheetMetal,
        Some(PartWay::Machining) => Design::Machining,
        Some(PartWay::Woodworking) => Design::Woodworking,
    }
}

/// How a part is made, or `None` when nobody can say.
///
/// What the person `picked` goes before what the model has `stated`. Without either, a part `is_standard` when its name says
/// so, and is bought. The rest is made in the project's way if its material can be, which `suits` answers.
pub fn way_of(
    picked: Option<PartWay>,
    stated: Option<PartWay>,
    is_standard: bool,
    design: Design,
    suits: impl FnOnce(Design) -> bool,
) -> Option<PartWay> {
    if let Some(way) = picked.or(stated) {
        return Some(way);
    }
    if is_standard {
        return Some(PartWay::Bought);
    }
    way_of_design(design).filter(|_| suits(design))
}

/// What pieces that are one body are judged as together: the way of all that is made here, and `Err` when they have several.
/// What is bought or unknown has no say.
pub fn way_together(ways: impl IntoIterator<Item = Option<PartWay>>) -> Result<Option<PartWay>, ()> {
    ways.into_iter().filter(|way| design_of_way(*way) != Design::Realistic).try_fold(None, |so_far, way| match so_far {
        None => Ok(way),
        known if known == way => Ok(known),
        _ => Err(()),
    })
}

/// Whether anything of a model is looked at for what would go wrong when it is made: by its project's design, or because a
/// part has a way of its own among `ways`.
pub fn is_judged(design: Design, ways: impl IntoIterator<Item = PartWay>) -> bool {
    design_is_judged(design) || ways.into_iter().any(|way| design_is_judged(design_of_way(Some(way))))
}

/// Whether the rules of `goal` count for single parts of a model although its project is designed for something else, because
/// one of the `ways` its parts have is of that design.
pub fn is_besides(goal: Design, design: Design, ways: impl IntoIterator<Item = PartWay>) -> bool {
    goal != design && goal != Design::Realistic && ways.into_iter().any(|way| design_of_way(Some(way)) == goal)
}

/// [`is_besides`], for the app.
#[cfg(not(kani))]
#[uniffi::export]
pub fn is_design_of_some(goal: Design, design: Design, ways: Vec<PartWay>) -> bool {
    is_besides(goal, design, ways)
}

/// [`is_judged`], for the app.
#[cfg(not(kani))]
#[uniffi::export]
pub fn making_is_judged(design: Design, ways: Vec<PartWay>) -> bool {
    is_judged(design, ways)
}

/// `3d-printing`, as projects keep it.
#[cfg(not(kani))]
#[uniffi::export]
pub fn part_way_word(way: PartWay) -> String {
    way.word().to_owned()
}

/// `None` for a word that this app does not know, such as a newer one's.
#[cfg(not(kani))]
#[uniffi::export]
pub fn part_way_named(word: &str) -> Option<PartWay> {
    PartWay::named(word)
}
