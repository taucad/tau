use crate::protocol::scene::*;

const LINES: usize = 3;

fn any_register() -> Register {
    let item = Item(kani::any());
    match kani::any::<u8>() % 5 {
        0 => Register::Start,
        1 => Register::File(String::new()),
        2 => Register::Parameter { item, name: String::new() },
        3 => Register::Property { item, property: Property::Place },
        _ => Register::Property { item, property: Property::There },
    }
}

/// The items of a version are the first one while the starting file is set, and every other one that is there. Each comes
/// once, and in the order of the names, so the list does not depend on how the registers are listed.
#[kani::proof]
#[kani::unwind(6)]
fn the_items_are_those_that_are_there_in_one_order() {
    let mut set = List::new();
    for _ in 0..crate::any_below(LINES + 1) {
        set.push(any_register());
    }
    let listed = items(&set);
    let item = Item(kani::any());
    let there = set.iter().any(|register| match register {
        Register::Start => item == Item::FIRST,
        Register::Property { item: other, property: Property::There } => *other == item && item != Item::FIRST,
        _ => false,
    });
    assert_eq!(listed.iter().any(|other| *other == item), there);
    for place in 1..listed.len() {
        assert!(listed.get(place - 1) < listed.get(place));
    }
}
