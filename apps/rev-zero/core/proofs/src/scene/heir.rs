use crate::protocol::scene::*;

fn any_property() -> Property {
    match kani::any::<u8>() % 5 {
        0 => Property::Place,
        1 => Property::Model,
        2 => Property::Material,
        3 => Property::Name,
        _ => Property::There,
    }
}

/// Whatever the next item says has a place at the first one that takes it, and no two things share one, but for the file
/// it shows and that it is there, which one thing says of the first item.
#[kani::proof]
fn everything_moves_up_to_a_place_of_its_own() {
    let (one, other) = (any_property(), any_property());
    let (up, next) = (moves_up(one), moves_up(other));
    assert!(up.takes(None));
    let is_start = |property| matches!(property, Property::Model | Property::There);
    assert!((up == next) == (one == other || is_start(one) && is_start(other)));
}
