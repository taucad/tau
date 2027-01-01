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
//!
//! That is the list of what is on the screen. The list of what somebody has to buy and make, [`needed`], goes by what a part is
//! where the project says so: a part of the warehouse is a line by its package, its pin, how it is made and its values, and the
//! rest are the lines of the first list (docs/decisions/warehouse.md, D720). What counts there is in `protocol/part_bom.rs`.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::bulk::Bulk;
use crate::engine::Finish;
use crate::lines::lines;
use crate::matrix::Matrix;
use crate::parts::DisplayMode;
use crate::protocol::{PART_CODE, PART_ON_NO_LINE, PartKey, PartPlaced, PartWay, part_bom};
use crate::warehouse::datasheet::{Used, is_at, used_at};
use crate::warehouse::json;
use crate::warehouse::page::{PartsShop, suppliers};
use crate::ways::Ways;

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

/// A line of the list of what to buy and to make.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct NeededPart {
    /// What the part is called, or for what is no part of the warehouse what the project calls it.
    pub title: String,
    /// Everything that is drawn of it, by the names of the [`Instance`](crate::Instance)s. What is inside a part that is bought
    /// is among it. It can be more than `count`.
    pub names: Vec<String>,
    pub count: u32,
    /// `None` when nobody can say.
    pub made: Option<PartWay>,
    /// What stands on an order. `None` for what is no part of the warehouse.
    pub package: Option<NeededPackage>,
}

/// What a part of the warehouse says for its line.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct NeededPackage {
    /// `<library>/<part>`.
    pub part: String,
    /// `None` for a part of the project's own.
    pub pin: Option<String>,
    pub designation: Option<String>,
    pub standard: Vec<String>,
    pub maker: Option<String>,
    /// The maker's own number of it.
    pub mpn: Option<String>,
    pub licence: Option<String>,
    pub author: Option<String>,
    /// Who sells it, as the part and the uses of it say.
    pub shops: Vec<PartsShop>,
}

/// [`NeededPart`]s with the same as JSON, for the assistant.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct NeededParts {
    pub parts: Vec<NeededPart>,
    pub json: String,
    /// The uses of parts that are not in it, because something is wrong with them and they are not built.
    pub left_out: Vec<String>,
}

/// A line with the use that it is about, which has all that its part says.
pub(crate) struct Needed {
    pub line: NeededPart,
    /// The first use of it, and every line of a supplier that any of its uses has.
    pub package: Option<(Arc<Used>, Vec<(String, String)>)>,
}

/// Something that is drawn, in the order of the drawing.
pub(crate) struct Drawn<'a> {
    pub name: String,
    pub made: Option<PartWay>,
    pub material: Option<&'a str>,
}

/// A thing of the project: a use of a part, or something that is drawn and is in none.
struct Thing<'a> {
    name: &'a str,
    /// The first that is drawn at it or in it.
    first: usize,
    used: Option<&'a Arc<Used>>,
}

/// What somebody has to buy and to make for what is drawn. `parts` is the list of the same drawing ([`list`]), and `pin` says
/// at which pin the project holds a part.
pub(crate) fn needed(
    parts: &[ListedPart],
    drawn: &[Drawn<'_>],
    used: &[Arc<Used>],
    pin: &dyn Fn(&str) -> Option<String>,
    ways: &Ways,
) -> Vec<Needed> {
    let shapes: HashMap<&str, usize> = parts.iter().enumerate().flat_map(|(line, part)| part.names.iter().map(move |name| (name.as_str(), line))).collect();
    let mut things: Vec<Thing<'_>> = Vec::new();
    let mut known: HashSet<&str> = HashSet::new();
    let mut seen: HashMap<&str, usize> = HashMap::new();
    for (first, piece) in drawn.iter().enumerate() {
        if seen.contains_key(piece.name.as_str()) {
            continue;
        }
        seen.insert(&piece.name, first);
        // Also the parts around the innermost one: a part can be made of nothing but others.
        let around = used.iter().filter(|one| is_at(&one.name, &piece.name));
        let mut names: Vec<_> = around.map(|one| (one.name.as_str(), Some(one))).collect();
        if names.is_empty() {
            names.push((&piece.name, None));
        }
        for (name, used) in names {
            if known.insert(name) {
                things.push(Thing { name, first, used });
            }
        }
    }
    // What is around a thing comes before it.
    things.sort_by_key(|thing| (thing.first, thing.name.len()));
    let places: HashMap<&str, usize> = things.iter().enumerate().map(|(place, thing)| (thing.name, place)).collect();
    let placed: Vec<_> = things.iter().map(|thing| place(thing, &places, &shapes, drawn, used, pin, ways)).collect();
    let mut on = vec![PART_ON_NO_LINE; placed.len()];
    part_bom(&placed, &mut on);

    let mut lines: Vec<Needed> = Vec::new();
    let mut line_of: HashMap<usize, usize> = HashMap::new();
    for (at, thing) in things.iter().enumerate() {
        let Some(first) = on[at].first else { continue };
        let line = *line_of.entry(first).or_insert_with(|| {
            lines.push(Needed::of(thing, placed[at].way, pin));
            lines.len() - 1
        });
        lines[line].line.count += 1;
        if let (Some(used), Some((_, suppliers))) = (thing.used, &mut lines[line].package) {
            for (key, value) in used.supply.lines.iter().chain(&used.card.lines) {
                if !suppliers.iter().any(|(known, _)| known == key) {
                    suppliers.push((key.clone(), value.clone()));
                }
            }
        }
    }
    let mut names: Vec<(&str, usize)> = seen.into_iter().collect();
    names.sort_by_key(|(_, first)| *first);
    for (name, _) in names {
        // Up to the first that is on a line, which is not the nearest inside a part that is bought.
        let mut now = nearest(name, true, &places);
        while let Some(at) = now {
            if let Some(line) = on[at].first.and_then(|first| line_of.get(&first)) {
                lines[*line].line.names.push(name.to_owned());
                break;
            }
            now = placed[at].holder;
        }
    }
    for needed in lines.iter_mut().filter(|needed| needed.package.is_none()) {
        needed.line.title = title(&needed.line.names);
    }
    for Needed { line, package } in &mut lines {
        if let (Some(shown), Some((_, lines))) = (&mut line.package, package) {
            shown.shops = suppliers(lines);
        }
    }
    lines
}

impl NeededParts {
    /// `lock` is the project's `parts/lock.json`, where it has one.
    pub(crate) fn of(parts: &[ListedPart], drawn: &[Drawn<'_>], used: &[Arc<Used>], lock: Option<&[u8]>, ways: &Ways) -> Self {
        let pins = lock.map(json::pins).unwrap_or_default();
        let lines = needed(parts, drawn, used, &|part| pins.get(part).cloned(), ways);
        let left_out = used.iter().filter(|one| !one.faults.is_empty()).map(|one| one.name.clone()).collect();
        Self { json: json::list(&lines).to_string(), parts: lines.into_iter().map(|needed| needed.line).collect(), left_out }
    }
}

/// Where a project says at which pin it holds each part.
pub(crate) const LOCK: &str = "parts/lock.json";

impl Needed {
    fn of(thing: &Thing<'_>, made: Option<PartWay>, pin: &dyn Fn(&str) -> Option<String>) -> Self {
        let package = thing.used.map(|used| NeededPackage {
            part: used.part.clone(),
            pin: pin(&used.part),
            designation: used.card.designation.clone(),
            standard: used.card.standard.clone(),
            maker: used.card.maker.clone(),
            mpn: used.card.mpn.clone(),
            licence: used.card.licence.clone(),
            author: used.card.author.clone(),
            shops: Vec::new(),
        });
        let title = thing.used.map(|used| used.card.name.clone()).unwrap_or_default();
        let line = NeededPart { title, names: Vec::new(), count: 0, made, package };
        Self { line, package: thing.used.map(|used| (Arc::clone(used), Vec::new())) }
    }
}

/// The thing at this name, or the one that it lies in.
fn nearest(name: &str, itself: bool, places: &HashMap<&str, usize>) -> Option<usize> {
    let mut now = if itself { Some(name) } else { name.rsplit_once('/').map(|(around, _)| around) };
    while let Some(name) = now {
        if let Some(place) = places.get(name) {
            return Some(*place);
        }
        now = name.rsplit_once('/').map(|(around, _)| around);
    }
    None
}

/// One thing as the rule sees it.
fn place(
    thing: &Thing<'_>,
    places: &HashMap<&str, usize>,
    shapes: &HashMap<&str, usize>,
    drawn: &[Drawn<'_>],
    used: &[Arc<Used>],
    pin: &dyn Fn(&str) -> Option<String>,
    ways: &Ways,
) -> PartPlaced<PartKey<String, String>> {
    let holder = nearest(thing.name, false, places);
    let Some(one) = thing.used else {
        let piece = &drawn[thing.first];
        let way = ways.of(Some(&piece.name), piece.made, piece.material);
        let line = shapes.get(thing.name).copied().unwrap_or(usize::MAX);
        return PartPlaced { holder, key: PartKey::Shape { line, way }, shaped: true, way };
    };
    // A person picks for what they see of it, which has the name of a prim inside where the part's model stands there.
    let is_its_own = |piece: &&Drawn<'_>| used_at(used, &piece.name).is_some_and(|inner| inner.name == one.name);
    let piece = drawn[thing.first..].iter().find(is_its_own);
    let name = piece.map_or(thing.name, |piece| &piece.name);
    let way = ways.of(Some(name), PartWay::named(&one.made), piece.and_then(|piece| piece.material));
    let values = one.resolved.iter().map(|held| held.value.clone()).collect();
    PartPlaced { holder, key: PartKey::Package { part: one.part.clone(), pin: pin(&one.part), way, values }, shaped: one.made != PART_CODE, way }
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
pub(crate) fn unnumbered(name: &str) -> &str {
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
