//! What is selected by a tap on the model, and the name beside the place that was tapped. The first tap on a part
//! selects it, and another one on the same part lets go of it again. Which taps are two at once is in `tap.rs`.

use super::touch::{TouchSpot, words_beside};

/// What a tap met, beside what is selected at that moment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct PickFacts {
    /// A part is under the finger.
    pub is_on: bool,
    /// That part is selected, all of it and nothing else. One of several copies that are selected is not.
    pub is_selected: bool,
    /// What is selected has its colour. A part that is shown alone has not.
    pub is_coloured: bool,
    /// It was selected by a tap, so its name is beside it.
    pub is_named: bool,
    /// The parts list is open, and its row is marked.
    pub lists_parts: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PickAct {
    /// Select the part, and put its name where it was tapped.
    Select,
    /// Nothing is selected any more.
    Clear,
}

/// A tap lets go of a part only when somebody can see that it is selected. Otherwise the tap would seem to do nothing.
#[cfg_attr(not(kani), uniffi::export)]
pub fn pick_act(facts: PickFacts) -> PickAct {
    let is_seen = facts.is_coloured || facts.is_named || facts.lists_parts;
    if facts.is_on && !(facts.is_selected && is_seen) { PickAct::Select } else { PickAct::Clear }
}

/// What decides whether the name of a part stands beside the place where it was tapped.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct NameFacts {
    /// The part that was tapped is still what is selected.
    pub is_selected: bool,
    /// The parts list is open, which says it already.
    pub lists_parts: bool,
    /// The name and the value of a part are beside a finger.
    pub is_in_hand: bool,
    /// A result or a cut is shown, and what is on the model is about that.
    pub has_result: bool,
    /// Another part is in front of the place, and the name would seem to be that one's.
    pub is_covered: bool,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn name_shows(facts: NameFacts) -> bool {
    facts.is_selected && !(facts.lists_parts || facts.is_in_hand || facts.has_result || facts.is_covered)
}

/// From the place that was tapped to the nearest edge of the name, in tenths of a point. No finger is there any more.
pub const NAME_CLEAR: i32 = 120;

/// Where the name stands, by its middle, in tenths of a point from the top left. `None` once the place has left the view
/// or is under the top row. Above the place, or beside or below it where the top row is near.
#[cfg_attr(not(kani), uniffi::export)]
pub fn name_place(tapped: TouchSpot, width: i32, height: i32, view_width: i32, view_height: i32, top: i32) -> Option<TouchSpot> {
    let is_seen = (0..=view_width).contains(&tapped.across) && (top..=view_height).contains(&tapped.down);
    is_seen.then(|| words_beside(tapped, NAME_CLEAR, width, height, view_width, view_height, top))
}
