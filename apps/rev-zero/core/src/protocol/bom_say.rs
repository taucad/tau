//! What a project says of its pieces, and who makes or sells them (docs/decisions/bill-of-materials.md, D1023 to D1027).
//!
//! The project's file holds facts: what a fact is about, a word and a value. A piece is named by itself and with its row,
//! which is all pieces whose names differ only in a copy's number. What is said of the piece itself goes first, word by
//! word. `specs/bom-lean/Say.lean` has the rules for rows of any size. Nothing here knows a shape.

use super::PartWay;

/// What holds for a piece for one word: what is said of it, and without that what is said of its row.
pub fn bom_said<V: Clone>(own: &Option<V>, row: &Option<V>) -> Option<V> {
    if own.is_some() { own.clone() } else { row.clone() }
}

/// Says a word of some pieces of a row, or takes it back with `None`, and changes nothing that holds for the others.
///
/// `own` has what is said of each piece of the row by itself, and `is_meant` which of them it is about. When all are meant,
/// it is said of the row, so that copies which the model gets later are meant too. To take back what was said of the row for
/// some of them only, the others get it by themselves first.
pub fn bom_say<V: Clone>(own: &mut [Option<V>], row: &mut Option<V>, is_meant: &[bool], value: Option<V>) {
    let (mut is_any, mut is_all, mut at) = (false, true, 0);
    while at < own.len() {
        let is_this = at < is_meant.len() && is_meant[at];
        is_any |= is_this;
        is_all &= is_this;
        at += 1;
    }
    if !is_any {
        return;
    }
    let hands_down = !is_all && value.is_none() && row.is_some();
    at = 0;
    while at < own.len() {
        if is_all {
            own[at] = None;
        } else if is_meant[at] {
            own[at] = value.clone();
        } else if hands_down && own[at].is_none() {
            own[at] = row.clone();
        }
        at += 1;
    }
    if is_all {
        *row = value;
    } else if hands_down {
        *row = None;
    }
}

/// Whom the word `to` gives a piece to, once it is looked up among the machines and suppliers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BomTo {
    /// Nobody said it.
    Unsaid,
    /// It was said on purpose, and stops what is usual for its way.
    Nobody,
    /// A machine or a supplier is named. `None` when the file has none of that name.
    Target(Option<BomTarget>),
}

/// The value of `to` that gives a piece to nobody.
pub const BOM_NOBODY: &str = "nobody";

/// What the file says of a machine or a supplier, as far as the list reads it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BomTarget {
    pub is_machine: bool,
    /// What it makes or sells, in the order of `PART_WAYS`.
    pub ways: [bool; 6],
}

/// Every way is named here, so that a new one does not build before it has a place.
pub fn bom_way_place(way: PartWay) -> usize {
    match way {
        PartWay::Printing => 0,
        PartWay::Resin => 1,
        PartWay::SheetMetal => 2,
        PartWay::Machining => 3,
        PartWay::Woodworking => 4,
        PartWay::Bought => 5,
    }
}

/// Whether a target makes or sells what is got in this way. A machine sells nothing, whatever the file says of it, because two
/// devices can each write half of a target. Nothing fits a piece of which nobody can say the way.
pub fn bom_fits(target: BomTarget, way: Option<PartWay>) -> bool {
    match way {
        Some(PartWay::Bought) => !target.is_machine && target.ways[bom_way_place(PartWay::Bought)],
        Some(way) => target.ways[bom_way_place(way)],
        None => false,
    }
}

/// Where something stands in the list by who makes or sells it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum BomPlaced {
    Given,
    /// Nobody said anything of it.
    Open,
    /// Given to nobody on purpose.
    Nobody,
    /// The project has no machine or supplier of that name.
    Missing,
    /// That one does not make or sell it.
    Unfit,
}

pub fn bom_placed(to: BomTo, way: Option<PartWay>) -> BomPlaced {
    match to {
        BomTo::Unsaid => BomPlaced::Open,
        BomTo::Nobody => BomPlaced::Nobody,
        BomTo::Target(None) => BomPlaced::Missing,
        BomTo::Target(Some(target)) => {
            if bom_fits(target, way) { BomPlaced::Given } else { BomPlaced::Unfit }
        }
    }
}

/// Whether what a piece is made from is the person's to buy: it is made, and not by a supplier. Where the list cannot say that a
/// supplier makes it, the material stays on the list, so that nothing to buy goes missing.
pub fn bom_takes_stock(to: BomTo, way: Option<PartWay>) -> bool {
    let is_made = match way {
        None | Some(PartWay::Bought) => false,
        Some(PartWay::Printing | PartWay::Resin | PartWay::SheetMetal | PartWay::Machining | PartWay::Woodworking) => true,
    };
    let is_sent = match to {
        BomTo::Target(Some(target)) => !target.is_machine && bom_fits(target, way),
        _ => false,
    };
    is_made && !is_sent
}

/// What a fact is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum BomAbout {
    /// One piece, by its name.
    Piece,
    /// All pieces whose names differ only in a copy's number.
    Row,
    /// A part of the warehouse at its values, wherever it is used.
    Item,
    /// All that is made or got in one way.
    Way,
    /// Something that pieces are made from.
    Stock,
    /// A machine or a supplier.
    Target,
    /// A purchase that is in no model, such as glue.
    Extra,
}

/// What a word holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BomValue {
    Text,
    /// A whole number from 1 ([`bom_count`]).
    Count,
    /// It begins with `https://`.
    Link,
    /// A way of making, in its word.
    Way,
    /// `machine` or `supplier`.
    Kind,
    /// Only `yes`. Without it, it is not so.
    Yes,
}

/// What a word holds where it is said of this, and `None` where the list would not read it: nobody is told that something is said
/// which nothing comes of. This is the table of D1022.
pub fn bom_takes(about: BomAbout, word: &str) -> Option<BomValue> {
    let (is_piece, is_ordered, is_given) = match about {
        BomAbout::Piece | BomAbout::Row => (true, true, true),
        BomAbout::Item => (false, true, false),
        BomAbout::Stock | BomAbout::Extra => (false, true, true),
        BomAbout::Way | BomAbout::Target => (false, false, false),
    };
    match word {
        "to" if is_given || matches!(about, BomAbout::Way) => Some(BomValue::Text),
        "note" if is_given => Some(BomValue::Text),
        "sku" if is_ordered => Some(BomValue::Text),
        "url" if is_ordered || matches!(about, BomAbout::Target) => Some(BomValue::Link),
        "pack" if is_piece || matches!(about, BomAbout::Item) => Some(BomValue::Count),
        "way" if is_piece => Some(BomValue::Way),
        "count" if matches!(about, BomAbout::Extra) => Some(BomValue::Count),
        "unit" if matches!(about, BomAbout::Extra) => Some(BomValue::Text),
        "kind" if matches!(about, BomAbout::Target) => Some(BomValue::Kind),
        _ => match PartWay::named(word) {
            Some(_) if matches!(about, BomAbout::Target) => Some(BomValue::Yes),
            _ => None,
        },
    }
}

/// Why a name may mean a piece, the closest first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum BomCalled {
    /// It is the piece's whole name.
    Itself,
    /// It is that of the thing that the piece is in.
    Within,
    /// It is what people call all copies, so it means all of them, also where the first copy has no number of its own.
    Copies,
    /// It is what people call this one, with its number.
    Alone,
}

/// Which pieces a name means: those that it is closest to, and all that are as close. `meant` has a place for every piece.
pub fn bom_meant(called: &[Option<BomCalled>], meant: &mut [bool]) {
    let (mut closest, mut at) = (None, 0);
    while at < called.len() {
        if let Some(this) = called[at] {
            closest = Some(match closest {
                Some(known) if known <= this => known,
                _ => this,
            });
        }
        at += 1;
    }
    at = 0;
    while at < called.len() && at < meant.len() {
        meant[at] = called[at].is_some() && called[at] == closest;
        at += 1;
    }
}

/// Whether a fact is told as about nothing in the model. `is_there` is whether the model has what it names. Material comes and
/// goes with who makes the pieces, and the last three stand by themselves. `None` is a kind that a newer app wrote, which is kept
/// and not judged.
pub fn bom_is_unused(about: Option<BomAbout>, is_there: bool) -> bool {
    match about {
        Some(BomAbout::Piece | BomAbout::Row | BomAbout::Item) => !is_there,
        Some(BomAbout::Way | BomAbout::Stock | BomAbout::Target | BomAbout::Extra) | None => false,
    }
}

/// The most facts that the app writes into a file, and the longest name, word and value in bytes.
pub const BOM_MOST_FACTS: usize = 10_000;
pub const BOM_LONGEST: [usize; 3] = [512, 64, 2_000];

/// Whether a file may be written with `after` facts where it had `before`. One that a merge made fuller can still be read,
/// changed and made smaller.
pub fn bom_has_room(before: usize, after: usize) -> bool {
    after <= BOM_MOST_FACTS || after <= before
}

/// Whether these lengths in bytes may be written. Taking a word away is always allowed, so that anything can be removed.
pub fn bom_is_short(name: usize, word: usize, value: Option<usize>) -> bool {
    match value {
        None => true,
        Some(value) => name <= BOM_LONGEST[0] && word <= BOM_LONGEST[1] && value <= BOM_LONGEST[2],
    }
}

/// A whole number from 1, in digits without a sign and without a nought before it: how many of a purchase, or how many in a
/// pack. `None` for anything else, which is told as unsaid.
pub fn bom_count(text: &[u8]) -> Option<u32> {
    if text.is_empty() || text[0] == b'0' {
        return None;
    }
    let (mut count, mut at) = (0u32, 0);
    while at < text.len() {
        if !text[at].is_ascii_digit() {
            return None;
        }
        count = count.checked_mul(10)?.checked_add((text[at] - b'0') as u32)?;
        at += 1;
    }
    Some(count)
}
