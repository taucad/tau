//! A formula ends only with its own partner and prices stay words.

use crate::protocol::*;

/// Whatever comes, only the partner of what began a formula ends it, and no formula goes on after an empty line.
#[kani::proof]
fn only_its_partner_ends_a_formula() {
    let (fence, next): (Fence, Next) = kani::any();
    match sought(fence, next) {
        Sought::End => assert!(matches!(next, Next::End { fence: end, .. } if end == fence)),
        Sought::On => assert!(next != Next::EmptyLine),
        Sought::Never => assert!(matches!(next, Next::EmptyLine | Next::Tick)),
    }
}

/// The fences that nobody writes by accident always end with their partner.
#[kani::proof]
fn a_plain_fence_always_ends() {
    let (fence, before, after): (Fence, Beside, Beside) = kani::any();
    kani::assume(fence != Fence::Dollar);
    assert!(begins_formula(fence, after));
    assert!(sought(fence, Next::End { fence, before, after }) == Sought::End);
}

/// `$5 to $10`: the second dollar has a space before it and a digit after it, and either is enough. A price that is still being
/// given is not hidden, and neither is a sentence between two prices.
#[kani::proof]
fn prices_stay_words() {
    let (before, after): (Beside, Beside) = kani::any();
    let ends = sought(Fence::Dollar, Next::End { fence: Fence::Dollar, before, after }) == Sought::End;
    assert!(!ends || (before != Beside::Space && after != Beside::Digit));
    assert!(!is_meant(Fence::Dollar, false, true, true, false));
    let (digit, ended): (bool, bool) = kani::any();
    assert!(!is_meant(Fence::Dollar, false, false, digit, ended));
}

/// Nothing is taken out of a heading or a table, and what was written to stand alone does wherever it can.
#[kani::proof]
fn a_formula_stands_alone_only_among_words() {
    let (display, wide, can): (bool, bool, bool) = kani::any();
    assert!(!has_own_line(display, wide, can) || can);
    assert!(!(display && can) || has_own_line(display, wide, can));
}

/// No line begins or ends with nothing, and a minus that belongs to a number is never parted from it.
#[kani::proof]
fn a_line_ends_between_two_things() {
    let (short, before, here): (bool, Option<Link>, Link) = kani::any();
    let (place, count): (usize, usize) = kani::any();
    kani::assume(count < usize::MAX && place < count);
    if may_end_line(short, before, here, place, count) {
        assert!(place > 0 && place < count - 1);
        assert!(!short && here != Link::Else);
        assert!(here != Link::Operator || before == Some(Link::Else));
    }
}
