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

/// Where `property` moves up to, without the names that other registers have, whose length nothing bounds: `None` is the
/// starting file.
fn place_of(property: Property) -> Option<Property> {
    let up = core::mem::ManuallyDrop::new(moves_up(property));
    assert!(up.takes(None));
    match &*up {
        Register::Start => None,
        Register::Property { item: Item::FIRST, property } => Some(*property),
        _ => panic!("only the first item takes the place of the first"),
    }
}

/// Whatever the next item says has a place at the first one that takes it, and no two things share one, but for the file
/// it shows and that it is there, which one thing says of the first item.
#[kani::proof]
fn everything_moves_up_to_a_place_of_its_own() {
    let (one, other) = (any_property(), any_property());
    let is_start = |property| matches!(property, Property::Model | Property::There);
    assert!((place_of(one) == place_of(other)) == (one == other || is_start(one) && is_start(other)));
}
