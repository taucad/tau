//! Names that the facts of a project go by (docs/decisions/bill-of-materials.md, D1022 and D1023).
//!
//! A fact is about a kind, a colon and a name: `piece:/Coop>/Model/Rafter 3`, `row:/Coop>/Model/Rafter`, `way:woodworking`,
//! `target:Shed saw`. The name is everything after the first colon, as it is, so it may hold anything. Only where several texts
//! make one name (`|`) are they written with `bom_escaped`, so that no two lists of texts are written alike.
//! `specs/bom-lean/Text.lean` has that for texts of any length.

use super::BomAbout;

/// How much is left of one part of a name without the number of a copy: `Rafter_3` is `Rafter`, and `Ramp cleat 12` is
/// `Ramp cleat`. It is a copy's only when a number ends it and `_` or a space stands between that and the rest, so `M3`,
/// `Bolt1` and `Bracket` are whole.
pub fn bom_unnumbered(part: &[u8]) -> usize {
    let mut digits = part.len();
    while digits > 0 && part[digits - 1].is_ascii_digit() {
        digits -= 1;
    }
    let mut bare = digits;
    while bare > 0 && (part[bare - 1] == b'_' || part[bare - 1] == b' ') {
        bare -= 1;
    }
    if digits < part.len() && bare < digits && bare > 0 { bare } else { part.len() }
}

/// The name of the row that a piece is in, byte by byte into `put`: every part of its name without the number of a copy. So the
/// bolts of two brackets are one row, `/Bracket_1/Bolt_2` and `/Bracket_2/Bolt_1`.
pub fn bom_row_name(name: &[u8], mut put: impl FnMut(u8)) {
    let (mut start, mut at) = (0, 0);
    while at <= name.len() {
        if at == name.len() || name[at] == b'/' || name[at] == BOM_WITHIN as u8 {
            let (_, part) = name.split_at(start);
            let (part, _) = part.split_at(at - start);
            let left = bom_unnumbered(part);
            let mut byte = 0;
            while byte < left {
                put(part[byte]);
                byte += 1;
            }
            if at < name.len() {
                put(name[at]);
            }
            start = at + 1;
        }
        at += 1;
    }
}

/// What stands between the name of a thing and that of a piece within it: `/ChickenCoop/Coop>/Model/Rafter 3`. The name of a
/// thing that holds pieces is a path of USD names, which never have it.
pub const BOM_WITHIN: char = '>';

/// What stands between the texts of one name.
pub const BOM_BETWEEN: u8 = b'|';
const MARK: u8 = b'%';

/// One text of a name of several, byte by byte into `put`: `|` and `%` are written as `%7C` and `%25`, and all else as
/// it is. So what is written never holds a `|`.
pub fn bom_escaped(text: &[u8], mut put: impl FnMut(u8)) {
    let mut at = 0;
    while at < text.len() {
        match text[at] {
            BOM_BETWEEN => {
                put(MARK);
                put(b'7');
                put(b'C');
            }
            MARK => {
                put(MARK);
                put(b'2');
                put(b'5');
            }
            byte => put(byte),
        }
        at += 1;
    }
}

/// The text that `bom_escaped` wrote, byte by byte into `put`. `false` for what it never writes, of which nothing can be
/// said: such a name is kept in the file and matches nothing.
pub fn bom_unescaped(written: &[u8], mut put: impl FnMut(u8)) -> bool {
    let mut at = 0;
    while at < written.len() {
        match written[at] {
            BOM_BETWEEN => return false,
            MARK => {
                let byte = match (written.get(at + 1), written.get(at + 2)) {
                    (Some(b'7'), Some(b'C')) => BOM_BETWEEN,
                    (Some(b'2'), Some(b'5')) => MARK,
                    _ => return false,
                };
                put(byte);
                at += 3;
            }
            byte => {
                put(byte);
                at += 1;
            }
        }
    }
    true
}

/// What stands before the colon.
pub const fn bom_word(about: BomAbout) -> &'static [u8] {
    match about {
        BomAbout::Piece => b"piece",
        BomAbout::Row => b"row",
        BomAbout::Item => b"item",
        BomAbout::Way => b"way",
        BomAbout::Stock => b"stock",
        BomAbout::Target => b"target",
        BomAbout::Extra => b"extra",
    }
}

pub const BOM_ABOUTS: [BomAbout; 7] =
    [BomAbout::Piece, BomAbout::Row, BomAbout::Item, BomAbout::Way, BomAbout::Stock, BomAbout::Target, BomAbout::Extra];

/// What a fact is about, and where the name starts. `None` for a kind that this version does not know, which is kept as it is.
pub fn bom_about(text: &[u8]) -> Option<(BomAbout, usize)> {
    let mut colon = 0;
    while colon < text.len() && text[colon] != b':' {
        colon += 1;
    }
    if colon == text.len() {
        return None;
    }
    let mut kind = 0;
    while kind < BOM_ABOUTS.len() {
        let word = bom_word(BOM_ABOUTS[kind]);
        if word.len() == colon {
            let mut at = 0;
            while at < colon && word[at] == text[at] {
                at += 1;
            }
            if at == colon {
                return Some((BOM_ABOUTS[kind], colon + 1));
            }
        }
        kind += 1;
    }
    None
}
