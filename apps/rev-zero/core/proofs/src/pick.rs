//! Taps on the parts of a model, over every way in which the list, the tree or the assistant can have left it.

use crate::protocol::*;

/// What can be selected: nothing, one part, or several things at once such as all copies of a screw.
#[derive(Clone, Copy, PartialEq, Eq, kani::Arbitrary)]
enum Chosen {
    Nothing,
    Part(u32),
    Several,
}

/// The project on the screen, as far as a tap can change or see it.
#[derive(Clone, Copy, PartialEq, Eq, kani::Arbitrary)]
struct Seen {
    chosen: Chosen,
    /// What is selected is all that is shown, so it is not coloured.
    is_alone: bool,
    /// The part that was tapped last, whose name goes with it for as long as it is selected.
    tapped: Option<u32>,
    lists_parts: bool,
}

impl Seen {
    fn is_coloured(self) -> bool {
        self.chosen != Chosen::Nothing && !self.is_alone
    }

    /// The name that is beside a part, if nothing else is in its way.
    fn name(self) -> Option<u32> {
        let named = self.tapped.filter(|part| self.chosen == Chosen::Part(*part));
        let facts = NameFacts { is_selected: named.is_some(), lists_parts: self.lists_parts, is_in_hand: false, has_result: false, is_covered: false };
        named.filter(|_| name_shows(facts))
    }

    /// The row that is marked in the parts list.
    fn row(self) -> Option<Chosen> {
        self.lists_parts.then_some(self.chosen)
    }

    fn tap(self, met: Option<u32>) -> Self {
        let is_selected = met.is_some_and(|part| self.chosen == Chosen::Part(part));
        let act = pick_act(PickFacts {
            is_on: met.is_some(),
            is_selected,
            is_coloured: self.is_coloured(),
            is_named: is_selected && self.tapped == met,
            lists_parts: self.lists_parts,
        });
        match (act, met) {
            (PickAct::Select, Some(part)) => Self { chosen: Chosen::Part(part), tapped: met, ..self },
            (PickAct::Select, None) => panic!("nothing is under the finger"),
            (PickAct::Clear, _) => Self { chosen: Chosen::Nothing, tapped: None, ..self },
        }
    }
}

/// Whatever was selected before and by whom: a part that a tap has just selected is let go of by the next tap on it, and
/// one after that selects it again.
#[kani::proof]
fn another_tap_on_a_part_lets_it_go() {
    let (seen, part): (Seen, u32) = kani::any();
    let first = seen.tap(Some(part));
    if first.chosen == Chosen::Part(part) {
        let second = first.tap(Some(part));
        assert!(second.chosen == Chosen::Nothing && second.name().is_none());
        assert!(second.tap(Some(part)) == first);
    } else {
        // It was selected already, and that was seen.
        assert!(seen.chosen == Chosen::Part(part) && first.chosen == Chosen::Nothing);
        assert!(first.tap(Some(part)).chosen == Chosen::Part(part));
    }
}

/// A tap on another part goes to that one at once, one copy out of several too, and a tap beside the model lets go of all.
#[kani::proof]
fn a_tap_goes_to_what_it_met() {
    let (seen, part): (Seen, u32) = kani::any();
    if seen.chosen != Chosen::Part(part) {
        assert!(seen.tap(Some(part)).chosen == Chosen::Part(part));
    }
    assert!(seen.tap(None).chosen == Chosen::Nothing);
}

/// Every tap on a part can be seen: its colour, its name or its row is not what it was before.
#[kani::proof]
fn every_tap_on_a_part_is_seen() {
    let (seen, part): (Seen, u32) = kani::any();
    let after = seen.tap(Some(part));
    let coloured = |seen: Seen| seen.is_coloured().then_some(seen.chosen);
    assert!(coloured(after) != coloured(seen) || after.name() != seen.name() || after.row() != seen.row());
}

/// The name is that of the part that is selected, the part that was tapped, and never there while the list is open.
#[kani::proof]
fn the_name_is_of_what_was_tapped() {
    let (seen, part): (Seen, u32) = kani::any();
    let after = seen.tap(Some(part));
    assert!(after.name().is_none() || (after.name() == Some(part) && after.chosen == Chosen::Part(part)));
    assert!((after.name() == Some(part)) == (after.chosen == Chosen::Part(part) && !after.lists_parts));
    // Opening the list hides it, and closing the list brings it back.
    assert!(Seen { lists_parts: true, ..after }.name().is_none());
    assert!((Seen { lists_parts: false, ..after }.name() == Some(part)) == (after.chosen == Chosen::Part(part)));
    // Something else was selected meanwhile, in the list or by the assistant.
    let other: Chosen = kani::any();
    let later = Seen { chosen: other, ..after };
    assert!(other == Chosen::Part(part) || later.name().is_none());
}

/// The name makes way for the list, a finger that has a part, a result, and a part in front of it, and for nothing else.
#[kani::proof]
fn a_name_is_alone_on_the_model() {
    let facts: NameFacts = kani::any();
    let shows = name_shows(facts);
    assert!(!shows || (facts.is_selected && !facts.lists_parts && !facts.is_in_hand && !facts.has_result && !facts.is_covered));
    let free = NameFacts { is_selected: true, lists_parts: false, is_in_hand: false, has_result: false, is_covered: false };
    assert!(shows == (facts == free));
}

/// The name is whole in the view, under the top row and clear of the place that was tapped, which stays in sight. Where
/// that place is out of sight, there is no name.
#[kani::proof]
fn a_name_stands_beside_its_place() {
    let size = || {
        let size: i32 = kani::any();
        kani::assume((0..=40_000).contains(&size));
        size
    };
    let (view_width, view_height, top, width, height) = (size(), size(), size(), size(), size());
    let tapped = TouchSpot { across: kani::any(), down: kani::any() };
    kani::assume(width % 2 == 0 && height % 2 == 0);
    kani::assume(width + 2 * CHIP_EDGE <= view_width && top + 2 * (height + NAME_CLEAR) <= view_height);
    let is_seen = tapped.across >= 0 && tapped.across <= view_width && tapped.down >= top && tapped.down <= view_height;
    let Some(at) = name_place(tapped, width, height, view_width, view_height, top) else {
        return assert!(!is_seen);
    };
    assert!(is_seen);
    assert!(at.across - width / 2 >= CHIP_EDGE && at.across + width / 2 <= view_width - CHIP_EDGE);
    assert!(at.down - height / 2 >= top && at.down + height / 2 <= view_height);
    let (across, down) = ((at.across - tapped.across).abs(), (at.down - tapped.down).abs());
    assert!(across >= width / 2 + NAME_CLEAR || down >= height / 2 + NAME_CLEAR);
}
