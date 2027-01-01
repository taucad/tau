//! Which kernel makes a new model, and whose instructions the assistant gets.

/// What a model is made of, or is best made of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Making {
    /// Not decided: the assistant chooses.
    Either,
    /// OpenSCAD.
    Solids,
    /// Exact shapes, with Replicad.
    Exact,
}

/// Turn likelihoods, in thousandths, into a kernel for a new model. One that does not suit the
/// object costs the person a model made again, so whatever is not nearly certain is left open.
#[cfg_attr(not(kani), uniffi::export)]
pub fn making(solids: u32, exact: u32) -> Making {
    if solids >= 850 && exact < 150 {
        Making::Solids
    } else if exact >= 850 && solids < 150 {
        Making::Exact
    } else {
        Making::Either
    }
}

/// Whose instructions the assistant needs: only the decided kernel's, until a model is open that is
/// made in another way. `open` is `None` while there is no model.
#[cfg_attr(not(kani), uniffi::export)]
pub fn making_to_explain(decided: Making, open: Option<Making>) -> Making {
    match open {
        Some(made) if made != decided => Making::Either,
        _ => decided,
    }
}

/// Whether a guide that is about one kernel alone, `about`, is of use to who is explained `explained`.
#[cfg_attr(not(kani), uniffi::export)]
pub fn needs_guide(explained: Making, about: Making) -> bool {
    explained == Making::Either || about == Making::Either || explained == about
}
