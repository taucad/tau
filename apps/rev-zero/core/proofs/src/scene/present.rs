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

type Shown = Watched<u8, u8, u8>;

const REGISTERS: usize = 2;

fn any_read() -> List<(u8, u8)> {
    let mut read = List::new();
    for _ in 0..crate::any_below(REGISTERS + 1) {
        read.push((crate::any_below(REGISTERS) as u8, kani::any()));
    }
    read
}

fn any_watched(item: u8) -> Shown {
    Watched { item, read: if kani::any() { Some(any_read()) } else { None }, looking: kani::any() }
}

fn any_watched_list(most: usize) -> List<Shown> {
    let mut list = List::new();
    let mut from = 0u8;
    for _ in 0..crate::any_below(most + 1) {
        let item: u8 = kani::any();
        kani::assume(item >= from && item < 8);
        list.push(any_watched(item));
        from = item + 1;
    }
    list
}

/// An item needs a look exactly when none is in progress and it shows nothing yet or read a register that has changed.
#[kani::proof]
#[kani::unwind(6)]
fn an_item_needs_a_look_when_something_it_read_has_changed() {
    let now: [u8; REGISTERS] = kani::any();
    let shown = any_watched(0);
    let mut changed = shown.read.is_none();
    if let Some(read) = &shown.read {
        for (register, value) in read.iter() {
            changed |= now[*register as usize] != *value;
        }
    }
    assert_eq!(shown.needs_look(|register| now[*register as usize]), changed && !shown.looking);
}

/// A look that ends is taken exactly when the item is still out of date. When nothing that it read has changed since it
/// began, the item needs no other. When it is not taken, what is shown stays.
#[kani::proof]
#[kani::unwind(6)]
fn a_look_that_ends_is_taken_when_it_is_still_needed() {
    let now: [u8; REGISTERS] = kani::any();
    let before = any_watched(0);
    let read = any_read();
    let mut after = before.clone();
    let taken = after.look_ended(read.clone(), |register| now[*register as usize]);
    assert!(!after.looking);
    assert_eq!(taken, before.is_stale(|register| now[*register as usize]));
    if taken {
        let current = read.iter().all(|(register, value)| now[*register as usize] == *value);
        assert_eq!(after.needs_look(|register| now[*register as usize]), !current);
        assert!(after.read == Some(read));
    } else {
        assert!(after.read == before.read);
        assert!(!after.needs_look(|register| now[*register as usize]));
    }
}

/// After a turn the surface has exactly the items it reads, in their order, and those that stay are as they were.
#[kani::proof]
#[kani::unwind(6)]
fn a_turn_keeps_what_stays() {
    let before = any_watched_list(2);
    let mut items = List::new();
    for _ in 0..crate::any_below(3) {
        items.push(crate::any_below(8) as u8);
    }
    let after = turn(&before, &items);
    assert_eq!(after.len(), items.len());
    let place = crate::any_below(3);
    if let (Some(shown), Some(item)) = (after.get(place), items.get(place)) {
        assert_eq!(shown.item, *item);
        match before.iter().find(|other| other.item == *item) {
            Some(old) => assert!(shown == old),
            None => assert!(shown.read.is_none() && !shown.looking),
        }
    }
}

fn any_drawing(most: usize) -> List<(u8, u8)> {
    let mut list = List::new();
    let mut from = 0u8;
    for _ in 0..crate::any_below(most + 1) {
        let item: u8 = kani::any();
        kani::assume(item >= from && item < 8);
        list.push((item, kani::any()));
        from = item + 1;
    }
    list
}

fn drawn(list: &List<(u8, u8)>, item: u8) -> Option<u8> {
    list.iter().find(|(other, _)| *other == item).map(|(_, drawing)| *drawing)
}

/// The patches name each item that differs once, with what it is to be, and no other item.
#[kani::proof]
#[kani::unwind(6)]
fn the_patches_are_what_differs() {
    let before = any_drawing(2);
    let after = any_drawing(2);
    let patches = diff(&before, &after);
    let item = crate::any_below(8) as u8;
    let mut named = 0;
    for patch in patches.iter() {
        match patch {
            Patch::Put(other, drawing) if *other == item => {
                named += 1;
                assert_eq!(drawn(&after, item), Some(*drawing));
            }
            Patch::Remove(other) if *other == item => {
                named += 1;
                assert_eq!(drawn(&after, item), None);
            }
            _ => (),
        }
    }
    assert_eq!(named, usize::from(drawn(&before, item) != drawn(&after, item)));
}
