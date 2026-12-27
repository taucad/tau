use crate::protocol::scene::*;

/// The list of items can hold the first item only once: nothing writes that it is there, or what it shows, not even unset.
#[kani::proof]
#[kani::unwind(3)]
fn the_first_item_is_there_by_the_starting_file_alone() {
    let property = if kani::any() { Property::There } else { Property::Model };
    let value = match kani::any::<u8>() % 3 {
        0 => None,
        1 => Some(Value::There),
        _ => Some(Value::Text(String::new())),
    };
    assert!(!Register::Property { item: Item::FIRST, property }.takes(value.as_ref()));
    let other = Item(kani::any());
    kani::assume(other != Item::FIRST);
    assert!(Register::Property { item: other, property: Property::There }.takes(Some(&Value::There)));
}
