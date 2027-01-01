//! The rules behind the assistant's tools for parts, for every answer there is.

use crate::protocol::{PartShelf, part_is_brought, part_shelf};

/// A part that is there is read somewhere, one that is not is not, and the library is never asked about what the project holds. So
/// what is checked before something is placed is what is built afterwards.
#[kani::proof]
fn what_the_project_holds_is_what_is_told() {
    let (is_held, is_offered): (bool, bool) = (kani::any(), kani::any());
    let shelf = part_shelf(is_held, is_offered);
    assert!(shelf.is_some() == (is_held || is_offered));
    assert!((shelf == Some(PartShelf::Project)) == is_held);
}

/// A change after which nothing new is missing is left as it is, and one that names a part for the first time never lands without it.
/// Once the part is held, or was missing before, the same change brings nothing.
#[kani::proof]
fn a_change_brings_what_it_is_the_first_to_lack() {
    let (is_used, is_held, was_used, was_held): (bool, bool, bool, bool) = (kani::any(), kani::any(), kani::any(), kani::any());
    let was_missing = was_used && !was_held;
    let is_missing = is_used && !is_held;
    let brought = part_is_brought(is_used, is_held, was_missing);
    let after = is_missing && !brought;
    assert!(!after || was_missing, "nothing is missing that was not before");
    assert!(!brought || is_missing, "and nothing is brought that is there or that nobody names");
}
