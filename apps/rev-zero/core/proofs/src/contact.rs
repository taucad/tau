use crate::protocol::*;

/// Lengths of a model, in nanometres: up to a kilometre, so that no sum saturates.
fn length() -> u64 {
    let length: u64 = kani::any();
    kani::assume(length <= 1_000_000_000_000);
    length
}

/// Two surfaces, each within its stray of its triangles: `gap` is how far the triangles are apart and `real` the surfaces.
/// By the triangle inequality the two differ by no more than both strays (`specs/contact`).
#[kani::proof]
fn what_is_said_of_triangles_holds_for_the_surfaces() {
    let (gap, real, strays) = (length(), length(), [length(), length()]);
    kani::assume(real <= gap + strays[0] + strays[1] && gap <= real + strays[0] + strays[1]);
    match nearness(gap, strays) {
        Nearness::Touching => assert!(real <= TOUCHING),
        Nearness::Apart => assert!(real > 0),
        Nearness::Unsure => {}
    }
}

/// The order of the two does not matter, and a wider gap never makes parts touch.
#[kani::proof]
fn nearness_is_fair() {
    let (gap, wider, a, b) = (length(), length(), length(), length());
    assert!(nearness(gap, [a, b]) == nearness(gap, [b, a]));
    if wider >= gap && nearness(wider, [a, b]) == Nearness::Touching {
        assert!(nearness(gap, [a, b]) == Nearness::Touching);
    }
}

/// What a tree of boxes leaves out would have been called apart, for every triangle in a box.
#[kani::proof]
fn what_is_out_of_reach_is_apart() {
    let (gap, own, most) = (length(), [length(), length()], [length(), length()]);
    kani::assume(own[0] <= most[0] && own[1] <= most[1]);
    if gap > near_reach(most) {
        assert!(nearness(gap, own) == Nearness::Apart);
    }
}

/// Triangles this fine leave nothing open.
#[kani::proof]
fn fine_triangles_always_say() {
    let (gap, a, b) = (length(), length(), length());
    // The kernel adds a nanometre for rounding.
    kani::assume(a <= SURE + 1 && b <= SURE + 1);
    assert!(nearness(gap, [a, b]) != Nearness::Unsure);
}

/// However the cores take from it, no more is looked at than there is room for.
#[kani::proof]
fn looks_are_never_overspent() {
    let (left, wanted): (u64, u64) = (kani::any(), kani::any());
    match spend(left, wanted) {
        Some(rest) => assert!(rest + wanted == left),
        None => assert!(wanted > left),
    }
}

/// Parts of a large model are joined at the end of the work at most, and never where nobody asks for it.
#[kani::proof]
fn a_large_model_is_never_joined_for_a_change() {
    let (design, parts, is_last) = (crate::design::any_design(), kani::any(), kani::any());
    let joined = needs_joined_check(design, parts, is_last);
    assert!(!joined || design_is_judged(design));
    assert!(!(joined && parts > JOINED_AT_ONCE) || is_last);
    // What is judged for how it is made is looked at whole before the work ends.
    assert!(!design_is_judged(design) || needs_joined_check(design, parts, true));
}
