//! The parts list: every part of a model once, with the places it is in.
//!
//! What a list needs is not in any one kernel, so it is worked out from the finished build. Two parts are the same one if
//!
//! 1. they are the same definition: the same shapes in the same arrangement, moved and turned. This is what a USD
//!    reference, a loop or a copy of a part comes down to, and nothing has to be measured for it; or
//! 2. they measure the same ([`Bulk`]), whichever kernel or file each came from.
//!
//! Either way they have to look the same, since a brass screw does not stand in for a black one, and a part and its
//! mirror image are two parts unless nobody could tell.

use std::collections::HashMap;

use crate::bulk::Bulk;
use crate::engine::Finish;
use crate::lines::lines;
use crate::matrix::Matrix;
use crate::parts::DisplayMode;

/// A part, however often the model has it.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct ListedPart {
    /// What to call any one of them, such as `Bolt` for `Bolt_1` to `Bolt_4`.
    pub title: String,
    /// The name of each, as its [`Instance`](crate::Instance)s have it, in the order the model has them.
    pub names: Vec<String>,
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) struct Look {
    pub color: Option<[f32; 4]>,
    pub finish: Finish,
    pub mode: DisplayMode,
}

/// What a part is drawn in. Most have one piece.
#[derive(Clone, Copy)]
pub(crate) struct Piece {
    pub mesh_key: u64,
    pub transform: Matrix,
    pub look: Look,
    pub bulk: Option<Bulk>,
}

struct Part {
    name: String,
    pieces: Vec<Piece>,
    /// All of it as one body, and what it has in each look. `None` when a piece has no bulk where it stands.
    bulk: Option<(Bulk, Vec<(Look, Bulk)>)>,
}

impl Part {
    fn weigh(&mut self) {
        let mut whole: Option<Bulk> = None;
        let mut looks: Vec<(Look, Bulk)> = Vec::new();
        for piece in &self.pieces {
            let Some(bulk) = piece.bulk.and_then(|bulk| bulk.placed(&piece.transform)) else { return };
            whole = Some(whole.map_or(bulk, |sum| sum.with(&bulk)));
            match looks.iter_mut().find(|(look, _)| *look == piece.look) {
                Some((_, sum)) => *sum = sum.with(&bulk),
                None => looks.push((piece.look, bulk)),
            }
        }
        self.bulk = whole.map(|whole| (whole, looks));
    }

    /// Only for the order they are compared in.
    fn size(&self) -> f64 {
        self.bulk.as_ref().map_or(f64::INFINITY, |(whole, _)| whole.area)
    }

    /// The same shapes in the same arrangement.
    fn is_copy(&self, other: &Self) -> bool {
        let both = || self.pieces.iter().zip(&other.pieces);
        if self.pieces.len() != other.pieces.len() || !both().all(|(a, b)| a.mesh_key == b.mesh_key && a.look == b.look) {
            return false;
        }
        let Some((first, second)) = both().next() else { return false };
        let Some(way) = first.transform.inverse().map(|back| second.transform.then_inside(&back)) else { return false };
        way.is_move() && both().all(|(a, b)| way.then_inside(&a.transform).is_near(&b.transform))
    }

    fn measures_like(&self, other: &Self) -> bool {
        let (Some((a, ours)), Some((b, theirs))) = (&self.bulk, &other.bulk) else { return false };
        ours.len() == theirs.len()
            && a.is_like(b)
            && ours.iter().all(|(look, bulk)| theirs.iter().any(|(other, found)| look == other && bulk.is_like(found)))
    }
}

/// `pieces` in the order they are drawn, each with the name of its part.
pub(crate) fn list(pieces: Vec<(&str, Piece)>) -> Vec<ListedPart> {
    let mut places: HashMap<&str, usize> = HashMap::new();
    let mut parts: Vec<Part> = Vec::new();
    for (name, piece) in pieces {
        let place = *places.entry(name).or_insert(parts.len());
        match parts.get_mut(place) {
            Some(part) => part.pieces.push(piece),
            None => parts.push(Part { name: name.to_owned(), pieces: vec![piece], bulk: None }),
        }
    }
    parts.iter_mut().for_each(Part::weigh);
    let mut order: Vec<usize> = (0..parts.len()).collect();
    order.sort_by(|a, b| parts[*a].size().total_cmp(&parts[*b].size()));
    let found = lines(&order, |leader, part| {
        let (leader, part) = (&parts[leader], &parts[part]);
        // Those before this leader are smaller still.
        let is_past = part.size() - leader.size() > 1e-3 * part.size();
        (!is_past).then(|| leader.is_copy(part) || leader.measures_like(part))
    });
    let mut listed: Vec<ListedPart> = Vec::new();
    for (part, line) in parts.into_iter().zip(found) {
        match listed.get_mut(line) {
            Some(listed) => listed.names.push(part.name),
            None => listed.push(ListedPart { title: String::new(), names: vec![part.name] }),
        }
    }
    for part in &mut listed {
        part.title = title(&part.names);
    }
    listed
}

/// The last part of a name such as `/HeatExchanger/Top/Bolts/Bolt_1`.
fn own(name: &str) -> &str {
    name.rsplit('/').next().unwrap_or(name)
}

/// The words of a name without its numbers. `Bolt_1`, `bolt1` and `Bolt 1` all give one word.
fn words(name: &str) -> Vec<String> {
    let mut words = vec![String::new()];
    let mut last = ' ';
    for letter in own(name).chars() {
        if !letter.is_alphabetic() || letter.is_uppercase() && last.is_lowercase() {
            words.push(String::new());
        }
        if letter.is_alphabetic()
            && let Some(word) = words.last_mut()
        {
            word.push(letter);
        }
        last = letter;
    }
    words.retain(|word| !word.is_empty());
    words
}

/// The words two names share, in their order.
fn shared(a: &[String], b: &[String]) -> Vec<String> {
    let is_same = |i: usize, j: usize| a[i].to_lowercase() == b[j].to_lowercase();
    let mut lengths = vec![vec![0; b.len() + 1]; a.len() + 1];
    for i in (0..a.len()).rev() {
        for j in (0..b.len()).rev() {
            lengths[i][j] =
                if is_same(i, j) { lengths[i + 1][j + 1] + 1 } else { lengths[i + 1][j].max(lengths[i][j + 1]) };
        }
    }
    let (mut i, mut j, mut found) = (0, 0, Vec::new());
    while i < a.len() && j < b.len() {
        if is_same(i, j) {
            found.push(a[i].clone());
            (i, j) = (i + 1, j + 1);
        } else if lengths[i + 1][j] >= lengths[i][j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    found
}

/// A name without the number that tells copies apart: `M3_screw` for `M3_screw_2`.
fn unnumbered(name: &str) -> &str {
    let rest = own(name).trim_end_matches(|letter: char| letter.is_ascii_digit());
    let bare = rest.trim_end_matches(['_', ' ']);
    if bare.is_empty() || bare.len() == rest.len() { own(name) } else { bare }
}

/// What all of them are called. Copies are told apart by a number or a side, and what is left is the part. If nothing
/// is left, the first speaks for all.
fn title(names: &[String]) -> String {
    let Some((first, rest)) = names.split_first() else { return String::new() };
    if rest.iter().all(|name| own(name) == own(first)) {
        return own(first).to_owned();
    }
    if rest.iter().all(|name| unnumbered(name) == unnumbered(first)) {
        return unnumbered(first).to_owned();
    }
    let alone = words(first);
    let common = rest.iter().fold(alone.clone(), |common, name| shared(&common, &words(name)));
    let found = if common.is_empty() { alone } else { common };
    if found.is_empty() {
        return own(first).to_owned();
    }
    // As it was written, so that it is read the same way as the name of a single part.
    found.join(if own(first).contains(' ') { " " } else { "_" })
}
