//! Projects of at most six things that lie in each other in any way. `specs/warehouse-lean/Bom.lean` has it for any number.

use crate::any_below;
use crate::protocol::{
    PART_ON_NO_LINE, PART_WAYS, PartKey, PartKind, PartOnLine, PartParameter, PartPlaced, PartValue, PartWay, part_bom, part_counted, part_resolved,
};

fn any_way() -> Option<PartWay> {
    if kani::any() { Some(PART_WAYS[any_below(PART_WAYS.len())]) } else { None }
}

/// Nothing is left out in silence: what is no line is opened, and what is not opened is a line. Only what is bought hides
/// what is in it.
#[kani::proof]
fn nothing_is_left_out() {
    let (way, shaped) = (any_way(), kani::any());
    let counted = part_counted(shaped, way);
    assert!(counted.line || counted.inside);
    assert!(counted.inside == (way != Some(PartWay::Bought)));
    assert!(!shaped || counted.line);
}

const MOST: usize = 6;
/// As many as six things can have, and one that none of them has. Keys are only ever compared.
const KEYS: usize = MOST + 1;

fn any_thing(at: usize) -> PartPlaced<u8> {
    let holder = if at > 0 && kani::any() { Some(any_below(at)) } else { None };
    PartPlaced { holder, key: any_below(KEYS) as u8, shaped: kani::any(), way: any_way() }
}

/// `need` of `Bom.lean`, said from the thing up: it is counted when it is made or bought itself and nothing around it is
/// bought.
fn is_needed(things: &[PartPlaced<u8>], at: usize) -> bool {
    let bought = |at: usize| things[at].way == Some(PartWay::Bought);
    let (mut hidden, mut now) = (false, things[at].holder);
    for _ in 0..MOST {
        if let Some(holder) = now {
            hidden |= bought(holder);
            now = things[holder].holder;
        }
    }
    !hidden && (things[at].shaped || bought(at))
}

fn needed(things: &[PartPlaced<u8>], key: u8) -> usize {
    let mut count = 0;
    for at in 0..things.len() {
        count += usize::from(things[at].key == key && is_needed(things, at));
    }
    count
}

/// How many lines the list has for a key, and how many things are on them.
fn listed(things: &[PartPlaced<u8>], on: &[PartOnLine], key: u8) -> (usize, usize) {
    let (mut lines, mut count) = (0, 0);
    for at in 0..things.len() {
        if let Some(first) = on[at].first {
            lines += usize::from(first == at && things[at].key == key);
            count += usize::from(things[first].key == key);
        }
    }
    (lines, count)
}

/// Every key has the number that the project needs of it, on one line, and one that it does not need has none (`bom_counts`,
/// `bom_one_line`, `bom_no_empty_line`). Which key is Kani's to pick, so it is every one. A project with fewer things is one with
/// some that hold nothing and are on no line.
#[kani::proof]
#[kani::unwind(8)]
fn the_list_has_what_the_project_needs() {
    let things: [PartPlaced<u8>; MOST] = std::array::from_fn(any_thing);
    let mut on = [PART_ON_NO_LINE; MOST];
    part_bom(&things, &mut on);
    let key = any_below(KEYS) as u8;
    let need = needed(&things, key);
    assert!(listed(&things, &on, key) == (usize::from(need > 0), need));
}

/// Each thing is on the line of its key, or on none when it is not counted.
#[kani::proof]
#[kani::unwind(8)]
fn a_thing_is_on_the_line_of_its_key() {
    let things: [PartPlaced<u8>; MOST] = std::array::from_fn(any_thing);
    let mut on = [PART_ON_NO_LINE; MOST];
    part_bom(&things, &mut on);
    let at = any_below(MOST);
    assert!(on[at].first.is_some() == is_needed(&things, at));
    if let Some(first) = on[at].first {
        assert!(first <= at && on[first].first == Some(first) && things[first].key == things[at].key);
    }
}

/// Two things that stand side by side can stand the other way round (`need_swapped`).
#[kani::proof]
#[kani::unwind(8)]
fn the_order_of_things_changes_no_number() {
    let (a, b) = (PartPlaced { holder: None, ..any_thing(0) }, PartPlaced { holder: None, ..any_thing(0) });
    let (there, back) = ([a.clone(), b.clone()], [b, a]);
    let key = any_below(KEYS) as u8;
    let of = |things: &[PartPlaced<u8>; 2]| {
        let mut on = [PART_ON_NO_LINE; 2];
        part_bom(things, &mut on);
        listed(things, &on, key)
    };
    assert!(of(&there) == of(&back));
}

/// The project of `Bom.lean`: two boards with a chip on each, and two brackets with two bolts in each.
#[kani::proof]
#[kani::unwind(12)]
fn the_project_of_the_brief_has_three_lines() {
    const CHIP: u8 = 0;
    const PICO: u8 = 1;
    const BRACKET: u8 = 2;
    const BOLT: u8 = 3;
    let bought = |key, holder| PartPlaced { holder, key, shaped: true, way: Some(PartWay::Bought) };
    let printed = |key| PartPlaced { holder: None, key, shaped: true, way: Some(PartWay::Printing) };
    let things = [
        bought(PICO, None),
        bought(CHIP, Some(0)),
        printed(BRACKET),
        bought(BOLT, Some(2)),
        bought(BOLT, Some(2)),
        bought(PICO, None),
        bought(CHIP, Some(5)),
        printed(BRACKET),
        bought(BOLT, Some(7)),
        bought(BOLT, Some(7)),
    ];
    let mut on = [PART_ON_NO_LINE; 10];
    part_bom(&things, &mut on);
    assert!(listed(&things, &on, PICO) == (1, 2));
    assert!(listed(&things, &on, BRACKET) == (1, 2));
    assert!(listed(&things, &on, BOLT) == (1, 4));
    assert!(listed(&things, &on, CHIP) == (0, 0));
}

type Key = PartKey<u8, u8>;

/// As `core/src/listing.rs` makes one, from what the part is in the end.
fn part_key(part: u8, pin: Option<u8>, way: Option<PartWay>, declared: &[PartParameter<u8>], values: &[(u8, PartValue<u8>)]) -> Key {
    let mut all = Vec::with_capacity(3);
    part_resolved(declared, values, &mut |_, value| all.push(*value));
    PartKey::Package { part, pin, way, values: all }
}

fn number(name: u8, own: i8, free: bool) -> PartParameter<u8> {
    let own = PartValue::Number(i64::from(own));
    PartParameter { name, kind: PartKind::Number, own, free, least: None, most: None, step: None, among: None }
}

/// Values in another order, and one written out that the part has anyway, make the same key (`resolved_reordered`,
/// `resolved_restated`). Another value, another package, another pin or another way makes another.
#[kani::proof]
#[kani::unwind(6)]
fn equal_parts_have_one_key() {
    let declared = [number(0, kani::any(), true), number(1, kani::any(), true)];
    let any = |name: u8| (name, PartValue::Number(i64::from(kani::any::<i8>())));
    let (a, b) = (any(0), any(1));
    let (part, pin, way) = (kani::any::<u8>(), kani::any::<Option<u8>>(), any_way());
    let key = |values: &[(u8, PartValue<u8>)]| -> Key { part_key(part, pin, way, &declared, values) };
    let one = key(&[a, b]);
    assert!(one == key(&[b, a]));
    assert!(key(&[a]) == key(&[a, (1, declared[1].own)]));
    assert!(key(&[a]) == key(&[(1, declared[1].own), a]));
    let (c, d) = (any(0), any(1));
    assert!((one == key(&[c, d])) == (a == c && b == d));
    let (part2, pin2, way2) = (kani::any::<u8>(), kani::any::<Option<u8>>(), any_way());
    let other: Key = part_key(part2, pin2, way2, &declared, &[a, b]);
    assert!((one == other) == (part == part2 && pin == pin2 && way == way2));
    assert!(one != Key::Shape { line: 0, way });
}

/// Two bolts written in different orders, and one with its own length written out, are one line of three, and a spacer that
/// is printed is another line than the one that is bought (`made_is_another_line`).
#[kani::proof]
#[kani::unwind(6)]
fn three_ways_to_write_a_bolt_are_one_line() {
    let declared = [number(0, 3, false), number(1, 10, true), number(2, 1, true)];
    let value = |name: u8, number: i64| (name, PartValue::Number(number));
    let bolt = |values: &[(u8, PartValue<u8>)], way| PartPlaced {
        holder: None,
        key: part_key(4, Some(1), Some(way), &declared, values),
        shaped: true,
        way: Some(way),
    };
    let things = [
        bolt(&[value(2, 5)], PartWay::Bought),
        bolt(&[value(1, 10), value(2, 5)], PartWay::Bought),
        bolt(&[value(2, 5), value(1, 10)], PartWay::Bought),
        bolt(&[value(2, 5)], PartWay::Printing),
    ];
    let mut on = [PART_ON_NO_LINE; 4];
    part_bom(&things, &mut on);
    assert!(on.map(|one| one.first) == [Some(0), Some(0), Some(0), Some(3)]);
}
