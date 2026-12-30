//! How the result of an analysis is looked at: which field, cut open or not, and bent how far.

/// Where a cut begins.
const MIDDLE: f64 = 0.5;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum CutSide {
    Front,
    Right,
    Top,
}

/// A cut through the model, with the near side taken away.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct CheckCut {
    pub side: CutSide,
    /// How much of the model is behind it, from 0 to 1.
    pub share: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct CheckLook {
    /// Which of the fields is on the model.
    pub field: u32,
    pub cut: Option<CheckCut>,
    /// What goes on around a model has nothing on its surface, so there is a cut as long as it is shown.
    pub needs_cut: bool,
    /// Bending is drawn as far as it can be seen, and not as far as it is.
    pub is_enlarged: bool,
}

#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum CheckLookEvent {
    /// The person picks one of so many fields.
    Field { place: u32, count: u32 },
    /// The colours of the field are on the model.
    Painted { has_surface: bool },
    Cut,
    Turn,
    Move { share: f64 },
    Enlarge,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn check_look_initial() -> CheckLook {
    CheckLook { field: 0, cut: None, needs_cut: false, is_enlarged: true }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn check_look_step(look: CheckLook, event: CheckLookEvent) -> CheckLook {
    let cut = |side| Some(CheckCut { side, share: MIDDLE });
    match event {
        CheckLookEvent::Field { place, count } if place < count => CheckLook { field: place, ..look },
        // From above, where what flows past is seen best.
        CheckLookEvent::Painted { has_surface: false } => CheckLook { needs_cut: true, cut: cut(CutSide::Top), ..look },
        CheckLookEvent::Painted { .. } if look.needs_cut => CheckLook { needs_cut: false, cut: None, ..look },
        CheckLookEvent::Cut if look.cut.is_none() => CheckLook { cut: cut(CutSide::Front), ..look },
        CheckLookEvent::Cut if !look.needs_cut => CheckLook { cut: None, ..look },
        CheckLookEvent::Turn => CheckLook {
            cut: look.cut.and_then(|now| {
                cut(match now.side {
                    CutSide::Front => CutSide::Right,
                    CutSide::Right => CutSide::Top,
                    CutSide::Top => CutSide::Front,
                })
            }),
            ..look
        },
        CheckLookEvent::Move { share } => {
            // What is no number is nothing.
            let share = if share >= 0.0 { share.min(1.0) } else { 0.0 };
            CheckLook { cut: look.cut.map(|now| CheckCut { share, ..now }), ..look }
        }
        CheckLookEvent::Enlarge => CheckLook { is_enlarged: !look.is_enlarged, ..look },
        _ => look,
    }
}

/// How many times as far as it does the model is drawn to bend. In a cut it is drawn as it is, because the face of the cut
/// does not bend with it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn bending_drawn(look: CheckLook, bends: bool, enlarged: u32) -> u32 {
    match (bends && look.cut.is_none(), look.is_enlarged) {
        (false, _) => 0,
        (true, false) => 1,
        (true, true) => enlarged,
    }
}

/// Where between the two ends of the model it is cut. Not quite at either end, where there would be nothing left or
/// nothing cut.
#[cfg_attr(not(kani), uniffi::export)]
pub fn cut_offset(share: f64, least: f64, most: f64) -> f64 {
    let at = least + (most - least) * (0.01 + 0.98 * share);
    // Rounding never leads out of the model.
    if at < least {
        least
    } else if at > most {
        most
    } else {
        at
    }
}

/// How far a number can be from the true one, as a share of it. It is known only when both halves are: what the grid does,
/// and what the solver leaves.
#[cfg_attr(not(kani), uniffi::export)]
pub fn off_in_all(solver: Option<f64>, grid: Option<f64>) -> Option<f64> {
    match (solver, grid) {
        (Some(solver), Some(grid)) if solver >= 0.0 && grid >= 0.0 => Some((solver + grid).next_up()),
        _ => None,
    }
}

/// Of moments that follow each other the last is shown: what it came to. So many bytes at the end are its own.
#[cfg_attr(not(kani), uniffi::export)]
pub fn last_moment(bytes: u32, moments: u32) -> u32 {
    bytes / moments.max(1)
}
