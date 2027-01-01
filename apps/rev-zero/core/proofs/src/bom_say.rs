//! What is said of pieces. A row here has up to four pieces; `specs/bom-lean/Say.lean` has the same for any number.

use crate::any_below;
use crate::protocol::*;

const PIECES: usize = 4;

/// **A word reaches exactly the pieces that are meant**: afterwards each of them has it, and for every other piece holds what
/// held before, whatever was said before of any of them and of their row.
#[kani::proof]
#[kani::unwind(6)]
fn a_word_reaches_only_who_is_meant() {
    let count = any_below(PIECES + 1);
    let before: [Option<u8>; PIECES] = kani::any();
    let (row_before, value): (Option<u8>, Option<u8>) = (kani::any(), kani::any());
    let is_meant: [bool; PIECES] = kani::any();
    let (mut own, mut row) = (before, row_before);
    bom_say(&mut own[..count], &mut row, &is_meant[..count], value);
    let at = any_below(PIECES);
    kani::assume(at < count);
    let now = bom_said(&own[at], &row);
    if is_meant[at] {
        assert!(now == value);
    } else {
        assert!(now == bom_said(&before[at], &row_before));
    }
    kani::cover!(!is_meant[at] && value.is_none() && row_before.is_some() && row.is_none() && before[at].is_none());
}

/// What is said of a whole row is said of the row alone, so it holds for a copy that comes later. Said of some, a word that is
/// set leaves the row as it was. When nobody is meant, nothing changes.
#[kani::proof]
#[kani::unwind(6)]
fn a_later_copy_is_meant_with_its_row() {
    let count = any_below(PIECES + 1);
    let before: [Option<u8>; PIECES] = kani::any();
    let (row_before, value): (Option<u8>, Option<u8>) = (kani::any(), kani::any());
    let is_meant: [bool; PIECES] = kani::any();
    let (mut own, mut row) = (before, row_before);
    bom_say(&mut own[..count], &mut row, &is_meant[..count], value);
    let (mut all, mut none) = (true, true);
    for at in 0..count {
        all &= is_meant[at];
        none &= !is_meant[at];
    }
    if count > 0 && all {
        assert!(bom_said(&None, &row) == value);
        assert!(own[..count].iter().all(Option::is_none));
    }
    if none {
        assert!(own == before && row == row_before);
    }
    if !all && value.is_some() {
        assert!(row == row_before);
    }
}

fn any_way() -> Option<PartWay> {
    if kani::any() { Some(PART_WAYS[any_below(PART_WAYS.len())]) } else { None }
}

fn any_to() -> BomTo {
    match any_below(4) {
        0 => BomTo::Unsaid,
        1 => BomTo::Nobody,
        2 => BomTo::Target(None),
        _ => BomTo::Target(Some(BomTarget { is_machine: kani::any(), ways: kani::any() })),
    }
}

/// Something is given only to somebody who is there and makes or sells it in that way: a machine is never given anything to
/// sell, and nobody is given a piece of which the way is not known. Everything else has a reason of its own.
#[kani::proof]
fn given_only_to_who_does_it() {
    let (to, way) = (any_to(), any_way());
    let placed = bom_placed(to, way);
    match to {
        BomTo::Unsaid => assert!(placed == BomPlaced::Open),
        BomTo::Nobody => assert!(placed == BomPlaced::Nobody),
        BomTo::Target(None) => assert!(placed == BomPlaced::Missing),
        BomTo::Target(Some(target)) => {
            let does = match way {
                None => false,
                Some(way) => (0..PART_WAYS.len()).any(|at| PART_WAYS[at] == way && target.ways[at]) && !(way == PartWay::Bought && target.is_machine),
            };
            assert!(placed == if does { BomPlaced::Given } else { BomPlaced::Unfit });
        }
    }
    kani::cover!(placed == BomPlaced::Given && way == Some(PartWay::Bought));
}

/// Material is left off the list only for what is made by a supplier who does make it. What is bought takes none.
#[kani::proof]
fn material_is_left_out_only_for_a_supplier() {
    let (to, way) = (any_to(), any_way());
    let takes = bom_takes_stock(to, way);
    let is_made = way.is_some() && way != Some(PartWay::Bought);
    let is_sent = bom_placed(to, way) == BomPlaced::Given && matches!(to, BomTo::Target(Some(BomTarget { is_machine: false, .. })));
    assert!(takes == (is_made && !is_sent));
    kani::cover!(is_made && !takes);
}

/// A file may always be read, made smaller and changed in place, and nothing that the app writes makes it larger than it may be.
/// Anything can be taken away, however long it is.
#[kani::proof]
fn a_full_file_can_be_emptied() {
    let (before, after): (usize, usize) = (kani::any(), kani::any());
    assert!(bom_has_room(before, after) || after > before);
    assert!(!bom_has_room(before, after) || after <= BOM_MOST_FACTS || after <= before);
    assert!(bom_is_short(kani::any(), kani::any(), None));
    let (name, word, value) = (kani::any(), kani::any(), kani::any());
    assert!(bom_is_short(name, word, Some(value)) == (name <= 512 && word <= 64 && value <= 2_000));
    let is_there = kani::any();
    assert!(!bom_is_unused(None, is_there) && !bom_is_unused(Some(BomAbout::Extra), is_there) && !bom_is_unused(Some(BomAbout::Target), is_there));
    for about in [BomAbout::Piece, BomAbout::Row, BomAbout::Item] {
        assert!(bom_is_unused(Some(about), is_there) != is_there);
    }
    for about in [BomAbout::Way, BomAbout::Stock] {
        assert!(!bom_is_unused(Some(about), is_there));
    }
}

/// A name means the pieces that it is closest to and no other: every piece that is meant is as close as any, every piece that is as
/// close as one that is meant is meant too, and when it fits any at all then somebody is meant.
#[kani::proof]
#[kani::unwind(6)]
fn a_name_means_the_closest() {
    let called: [Option<BomCalled>; PIECES] = std::array::from_fn(|_| match any_below(5) {
        0 => Some(BomCalled::Itself),
        1 => Some(BomCalled::Within),
        2 => Some(BomCalled::Copies),
        3 => Some(BomCalled::Alone),
        _ => None,
    });
    let count = any_below(PIECES + 1);
    let mut meant = [false; PIECES];
    bom_meant(&called[..count], &mut meant[..count]);
    let (one, other) = (any_below(PIECES), any_below(PIECES));
    kani::assume(one < count && other < count);
    if meant[one] {
        assert!(called[one].is_some());
        assert!(called[other].is_none() || called[one] <= called[other]);
        assert!(meant[other] == (called[other] == called[one]));
    }
    if called[one].is_some() {
        assert!((0..count).any(|at| meant[at]));
    }
    kani::cover!(meant[one] && !meant[other] && called[other].is_some());
}

/// The words of each kind are those of the table in D1022, each with what it holds there. A word of another kind is refused, and so
/// are two that are no words. What a
/// part of the library is called on an order goes by the part, and whom it goes to by the piece.
#[kani::proof]
#[kani::unwind(20)]
fn every_word_has_its_kinds() {
    const ALL: [&str; 17] =
        ["to", "way", "note", "sku", "url", "pack", "count", "unit", "kind", "3d-printing", "resin-printing", "sheet-metal", "cnc-machining", "woodworking", "bought", "", "colour"];
    let word = ALL[any_below(ALL.len())];
    let about = BOM_ABOUTS[any_below(BOM_ABOUTS.len())];
    let words: &[&str] = match about {
        BomAbout::Piece | BomAbout::Row => &["to", "way", "note", "sku", "url", "pack"],
        BomAbout::Way => &["to"],
        BomAbout::Target => &["kind", "url", "3d-printing", "resin-printing", "sheet-metal", "cnc-machining", "woodworking", "bought"],
        BomAbout::Item => &["sku", "url", "pack"],
        BomAbout::Stock => &["to", "note", "sku", "url"],
        BomAbout::Extra => &["to", "count", "unit", "note", "sku", "url"],
    };
    let holds = bom_takes(about, word);
    assert!(holds.is_some() == words.iter().any(|one| *one == word));
    if let Some(holds) = holds {
        assert!((holds == BomValue::Count) == (word == "pack" || word == "count"));
        assert!((holds == BomValue::Link) == (word == "url"));
        assert!((holds == BomValue::Yes) == PartWay::named(word).is_some());
        assert!((holds == BomValue::Way) == (word == "way") && (holds == BomValue::Kind) == (word == "kind"));
    }
}

/// A number is read as what its digits say, and everything else is no number: a sign, a nought before it, a space, one that is
/// too large. Each number has one way to be written.
#[kani::proof]
#[kani::unwind(13)]
fn a_count_is_what_its_digits_say() {
    let bytes: [u8; 11] = kani::any();
    let long = any_below(12);
    let text = &bytes[..long];
    let (mut meant, mut is_number) = (0u64, long > 0 && bytes[0] != b'0');
    for at in 0..long {
        if text[at] < b'0' || text[at] > b'9' {
            is_number = false;
        } else {
            meant = meant * 10 + (text[at] - b'0') as u64;
        }
    }
    match bom_count(text) {
        Some(count) => assert!(is_number && u64::from(count) == meant && count > 0),
        None => assert!(!is_number || meant > u64::from(u32::MAX)),
    }
}
