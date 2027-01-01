//! The timber of a model: what each piece is cut from, and what has to be bought for all of them.
//!
//! Nothing here decides. What is sold, whether a piece comes out of it and what a board or a sheet still gives is in
//! `protocol/timber.rs`, and is proved. This measures the pieces and hands the rules the numbers.

use std::cmp::Reverse;
use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::sync::LazyLock;

use openrscad_geom::Mesh;
use serde_json::json;

use crate::engine::EngineError;
use crate::kernel::{Part, Plan, Stop};
use crate::listing;
use crate::parts::DisplayMode;
use crate::protocol::{
    NO_ROW, OnSheet, PartWay, Sawn, SheetRow, Stock, StudyMet, TIMBER_MARKETS, Timber, TimberCut, TimberMarket, cut_from, in_order, length_to_buy,
    market_for, put_on_sheet,
};
use crate::store::Store;
use crate::usd::Placed;
use crate::ways::Ways;
use crate::weigh;

/// Pieces that are cut alike.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TimberPiece {
    /// What they are called, each name once and without its number: `Joist, Head`.
    pub title: String,
    /// The names of the parts.
    pub names: Vec<String>,
    /// What they are cut from, as a shop calls it: `90 x 45`, or `12 mm plywood`.
    pub from: String,
    /// In millimetres, along the board or the sheet.
    pub long: f64,
    /// Where it is not that of the board: a piece of a sheet, or one that is sawn along its length.
    pub wide: Option<f64>,
}

/// A line of what to ask for in the shop.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TimberBought {
    pub what: String,
    /// `4.8 m`, `16 ft` or `2400 x 1200 mm`.
    pub size: String,
    pub count: u32,
}

/// Wood that no shop has in that size.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TimberOdd {
    pub name: String,
    pub why: String,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TimberList {
    /// Where it is sold in these sizes, as a person reads it.
    pub market: String,
    pub pieces: Vec<TimberPiece>,
    pub bought: Vec<TimberBought>,
    pub odd: Vec<TimberOdd>,
    /// All of it for the assistant.
    pub json: String,
}

/// A piece of the model that is made of wood.
struct Piece {
    name: String,
    /// In tenths of a millimetre, from the shortest to the longest.
    sides: [u32; 3],
    /// `None` when the model does not say what it is made of.
    is_sheet: Option<bool>,
}

impl Piece {
    fn cut(&self, stock: &Stock) -> Option<TimberCut> {
        cut(self.sides, self.is_sheet, stock)
    }
}

fn cut(sides: [u32; 3], is_sheet: Option<bool>, stock: &Stock) -> Option<TimberCut> {
    match is_sheet {
        Some(is_sheet) => cut_from(sides, is_sheet, stock),
        None => {
            let board = cut_from(sides, false, stock);
            board.filter(|cut| matches!(cut, TimberCut::Length { .. })).or_else(|| cut_from(sides, true, stock)).or(board)
        }
    }
}

/// Everything of wood that is made here. `None` when there is nothing of it.
pub(crate) fn list(plan: &Plan, store: Option<&Store>, ways: &Ways, stop: &Stop) -> Result<Option<TimberList>, EngineError> {
    if let Some(problem) = plan.errors.first() {
        return Err(EngineError::Geometry { reason: problem.clone() });
    }
    let mut shapes = Placed::from(store);
    let mut pieces = Vec::new();
    for group in pieces_of(plan) {
        if weigh::way(&group, ways) != Some(PartWay::Woodworking) || group.iter().any(|part| part.given.is_some()) {
            continue;
        }
        let mut all = Vec::with_capacity(group.len());
        for part in &group {
            let (mesh, errors) = shapes.part(part, stop)?;
            if let Some(problem) = errors.first() {
                return Err(EngineError::Geometry { reason: problem.clone() });
            }
            all.push(mesh);
        }
        let Some(sides) = own_box(&all).map(tenths) else { continue };
        let material = group.first().and_then(|part| part.made_of.as_ref()).and_then(|made_of| made_of.id);
        let name = group.first().and_then(|part| part.within.as_deref().or(part.name.as_deref())).unwrap_or_default().to_owned();
        pieces.push(Piece { name, sides, is_sheet: material.map(|id| id.starts_with("plywood")) });
    }
    Ok((!pieces.is_empty()).then(|| sorted(&pieces)))
}

/// Every part with its solids, and those of a file that stands in an assembly as one part each by itself: a frame that is one
/// part there is still many boards.
fn pieces_of(plan: &Plan) -> Vec<Vec<&Part>> {
    let mut places: HashMap<(Option<&str>, Option<&str>), usize> = HashMap::new();
    let mut groups: Vec<Vec<&Part>> = Vec::new();
    for part in plan.parts.iter().filter(|part| part.mode != DisplayMode::Background) {
        let at = *places.entry((part.name.as_deref(), part.within.as_deref())).or_insert(groups.len());
        match groups.get_mut(at) {
            Some(group) => group.push(part),
            None => groups.push(vec![part]),
        }
    }
    groups
}

/// What pieces that are cut alike have in common: whether that is a sheet, which one, the length and the width.
type Alike = (bool, usize, Reverse<u32>, Option<u32>);

fn sorted(pieces: &[Piece]) -> TimberList {
    let fitting = TIMBER_MARKETS.map(|market| pieces.iter().filter(|piece| piece.cut(market.stock()).is_some()).count() as u32);
    let market = market_for(fitting);
    let stock = market.stock();
    let mut alike: BTreeMap<Alike, Vec<String>> = BTreeMap::new();
    let mut boards: BTreeMap<usize, Vec<u32>> = BTreeMap::new();
    let mut sheets: BTreeMap<usize, Vec<(u32, u32)>> = BTreeMap::new();
    let mut odd = Vec::new();
    for piece in pieces {
        // To the whole millimetre, which is as well as a pencil marks it.
        let mm = |tenths: u32| (tenths + 5) / 10;
        let key = match piece.cut(stock) {
            Some(TimberCut::Length { timber, long }) => {
                boards.entry(timber).or_default().push(long);
                (false, timber, Reverse(mm(long)), None)
            }
            Some(TimberCut::Ripped { timber, long }) => {
                boards.entry(timber).or_default().push(long);
                (false, timber, Reverse(mm(long)), Some(mm(piece.sides[1])))
            }
            Some(TimberCut::Sheet { sheet, long, wide }) => {
                // As large as the sheet at most: what is off by less than wood moves is no reason to buy another.
                sheets.entry(sheet).or_default().push((long.min(stock.sheet.long), wide.min(stock.sheet.wide)));
                (true, sheet, Reverse(mm(long)), Some(mm(wide)))
            }
            None => {
                odd.push(TimberOdd { name: listing::unnumbered(&piece.name).to_owned(), why: why_odd(piece.sides, piece.is_sheet, market) });
                continue;
            }
        };
        alike.entry(key).or_default().push(piece.name.clone());
    }
    let mut bought = Vec::new();
    for (timber, lengths) in boards {
        let timber = &stock.timbers[timber];
        for (length, count) in sawn(lengths, timber) {
            bought.push(TimberBought { what: timber.name.to_owned(), size: length_words(length, market), count });
        }
    }
    for (sheet, pieces) in sheets {
        let size = stock.sheet;
        let words = format!("{} x {} mm", size.long / 10, size.wide / 10);
        bought.push(TimberBought { what: sheet_words(stock.sheets[sheet]), size: words, count: laid(pieces, stock).1 });
    }
    let pieces: Vec<TimberPiece> = alike
        .into_iter()
        .map(|((is_sheet, at, Reverse(long), wide), names)| TimberPiece {
            title: called(&names),
            names,
            from: if is_sheet { sheet_words(stock.sheets[at]) } else { stock.timbers[at].name.to_owned() },
            long: f64::from(long),
            wide: wide.map(f64::from),
        })
        .collect();
    let json = json!({
        "market": market.word(),
        "cut": pieces.iter().map(|piece| json!({ "name": piece.title, "count": piece.names.len(), "from": piece.from, "long": piece.long, "wide": piece.wide })).collect::<Vec<_>>(),
        "buy": bought.iter().map(|line| json!({ "what": line.what, "size": line.size, "count": line.count })).collect::<Vec<_>>(),
        "not_sold": odd.iter().map(|one| json!({ "name": one.name, "why": one.why })).collect::<Vec<_>>(),
    });
    TimberList { market: place(market).to_owned(), pieces, bought, odd, json: json.to_string() }
}

/// How many of each length to buy, the longest first. The longest pieces are sawn first, each from the first board that has
/// room for it.
fn sawn(mut pieces: Vec<u32>, timber: &Timber) -> Vec<(u32, u32)> {
    let most = timber.lengths.last().copied().unwrap_or(0);
    pieces.sort_unstable_by(|a, b| b.cmp(a));
    let mut boards: Vec<Sawn> = Vec::new();
    for piece in pieces {
        let room = boards.iter().enumerate().find_map(|(at, board)| Some((at, board.with(piece, most)?)));
        match room {
            Some((at, board)) => boards[at] = board,
            // Each piece is known to be no longer than the longest.
            None => boards.extend(Sawn::default().with(piece, most)),
        }
    }
    let mut lengths: BTreeMap<u32, u32> = BTreeMap::new();
    for length in boards.iter().filter_map(|board| length_to_buy(board.used, timber.lengths)) {
        *lengths.entry(length).or_default() += 1;
    }
    lengths.into_iter().rev().collect()
}

/// Where each piece lies, in the order they are cut, and how many sheets that takes.
fn laid(mut pieces: Vec<(u32, u32)>, stock: &Stock) -> (Vec<OnSheet>, u32) {
    pieces.sort_unstable_by_key(|(long, wide)| Reverse((*wide, *long)));
    let mut row: SheetRow = NO_ROW;
    let mut places = Vec::with_capacity(pieces.len());
    for (long, wide) in pieces {
        if let Some((next, place)) = put_on_sheet(row, long, wide, stock.sheet) {
            row = next;
            places.push(place);
        }
    }
    let count = places.last().map_or(0, |last| last.sheet + 1);
    (places, count)
}

fn called(names: &[String]) -> String {
    let mut each: Vec<&str> = Vec::new();
    for name in names.iter().map(|name| listing::unnumbered(name)) {
        if !each.contains(&name) {
            each.push(name);
        }
    }
    each.join(", ")
}

fn sheet_words(thick: u32) -> String {
    format!("{} mm plywood", f64::from(thick) / 10.0)
}

fn length_words(length: u32, market: TimberMarket) -> String {
    match market {
        TimberMarket::NorthAmerica => format!("{} ft", (length + 1_524) / 3_048),
        _ => format!("{} m", f64::from(length) / 10_000.0),
    }
}

/// Within a line: "sold in New Zealand and Australia".
fn place(market: TimberMarket) -> &'static str {
    match market {
        TimberMarket::Australasia => "New Zealand and Australia",
        TimberMarket::NorthAmerica => "North America",
        TimberMarket::UnitedKingdom => "the United Kingdom",
    }
}

fn size([a, b, c]: [u32; 3]) -> String {
    let mm = |tenths: u32| f64::from(tenths) / 10.0;
    format!("{} x {} x {} mm", mm(a), mm(b), mm(c))
}

/// Why nothing that is sold gives this piece, and what comes nearest.
fn why_odd(sides: [u32; 3], is_sheet: Option<bool>, market: TimberMarket) -> String {
    let stock = market.stock();
    let [thick, wide, long] = in_order(sides);
    let start = format!("It measures {}, which is not sold in {}.", size([thick, wide, long]), place(market));
    if is_sheet == Some(true) {
        let nearest = stock.sheets.iter().min_by_key(|sheet| sheet.abs_diff(thick)).copied().unwrap_or(0);
        return format!("{start} The nearest is {}, in sheets of {} x {} mm.", sheet_words(nearest), stock.sheet.long / 10, stock.sheet.wide / 10);
    }
    if let Some(TimberCut::Sheet { sheet, .. }) = cut_from(sides, true, stock) {
        return format!("{start} It would come from {}, if it is made of that.", sheet_words(stock.sheets[sheet]));
    }
    let off = |timber: &&Timber| u64::from(timber.thick.abs_diff(thick)) + u64::from(timber.wide.abs_diff(wide));
    let Some(nearest) = stock.timbers.iter().min_by_key(off) else { return start };
    let longest = nearest.lengths.last().map(|length| length_words(*length, market)).unwrap_or_default();
    format!("{start} The nearest is {}, which is {} x {} mm and up to {longest} long.", nearest.name, f64::from(nearest.thick) / 10.0, f64::from(nearest.wide) / 10.0)
}

/// Whether one part can be sawn from something that is sold anywhere, for the test of it.
pub(crate) fn sold(mesh: &Mesh) -> (StudyMet, String) {
    let Some(sides) = own_box(std::slice::from_ref(mesh)).map(tenths) else { return (StudyMet::No, "There is nothing of it.".to_owned()) };
    for market in TIMBER_MARKETS {
        let stock = market.stock();
        let words = match cut(sides, None, stock) {
            Some(TimberCut::Length { timber, .. }) => format!("It is {}, cut to length.", stock.timbers[timber].name),
            Some(TimberCut::Sheet { sheet, .. }) => format!("It is cut from {}.", sheet_words(stock.sheets[sheet])),
            _ => continue,
        };
        return (StudyMet::Yes, format!("{words} That is sold in {}.", place(market)));
    }
    for market in TIMBER_MARKETS {
        if let Some(TimberCut::Ripped { timber, .. }) = cut(sides, None, market.stock()) {
            return (StudyMet::Yes, format!("It is sawn along its length from {}, which is sold in {}.", market.stock().timbers[timber].name, place(market)));
        }
    }
    // Somebody may plane or carve it from more, so this is no failure as long as there is more.
    let [thick, wide, long] = sides;
    let holds = |timber: &Timber| thick <= timber.thick && wide <= timber.wide && timber.lengths.last().is_some_and(|most| long <= *most);
    let least = TIMBER_MARKETS.iter().flat_map(|market| market.stock().timbers.iter().map(move |timber| (market, timber))).filter(|(_, timber)| holds(timber));
    match least.min_by_key(|(_, timber)| timber.thick * timber.wide) {
        Some((market, timber)) => {
            let words = format!("It measures {}, and no timber is sold like that. It would have to be planed or carved from {}, sold in {}.", size(sides), timber.name, place(*market));
            (StudyMet::TooClose, words)
        }
        None => (StudyMet::No, format!("{} It is larger than any timber here, so it has to be joined from several pieces.", why_odd(sides, None, TimberMarket::Australasia))),
    }
}

fn tenths(sides: [f64; 3]) -> [u32; 3] {
    in_order(sides.map(|side| (side * 10.0).round() as u32))
}

/// Two faces this near to one direction are one face of the board: the cosine of about a degree.
const SAME: f64 = 0.999_85;
/// The cosine up to which two faces stand at a right angle.
const SQUARE: f64 = 0.02;
/// Directions that are told apart. A board has three and a mitre one or two more; the rest are the sides of holes.
const DIRECTIONS: usize = 64;

type Way = [f64; 3];

fn dot(a: Way, b: Way) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn cross(a: Way, b: Way) -> Way {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

fn unit(a: Way) -> Option<(Way, f64)> {
    let long = dot(a, a).sqrt();
    (long > 1e-9).then(|| (a.map(|c| c / long), long))
}

fn corners(mesh: &Mesh) -> impl Iterator<Item = [Way; 3]> {
    mesh.tris.iter().map(|t| t.map(|v| mesh.verts[v as usize]))
}

/// The box around a piece along its own edges, however it stands: its largest face lies along the box, and so does the
/// largest that is at a right angle to that. A rafter is as long as its board and not as its shadow.
pub(crate) fn own_box(meshes: &[Mesh]) -> Option<[f64; 3]> {
    let mut faces: Vec<(Way, f64)> = Vec::new();
    for [a, b, c] in meshes.iter().flat_map(corners) {
        let edge = |p: Way| std::array::from_fn(|axis| p[axis] - a[axis]);
        let Some((way, area)) = unit(cross(edge(b), edge(c))) else { continue };
        match faces.iter().position(|(known, _)| dot(*known, way).abs() >= SAME) {
            Some(at) => faces[at].1 += area,
            None if faces.len() < DIRECTIONS => faces.push((way, area)),
            None => {}
        }
    }
    let largest = |of: &mut dyn Iterator<Item = &(Way, f64)>| of.max_by(|a, b| a.1.total_cmp(&b.1)).map(|face| face.0);
    let first = largest(&mut faces.iter())?;
    let beside = largest(&mut faces.iter().filter(|(way, _)| dot(*way, first).abs() <= SQUARE))
        // A round thing has no second face, so any direction will do.
        .unwrap_or(if first[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] });
    let (third, _) = unit(cross(first, beside))?;
    let second = cross(third, first);
    Some([first, second, third].map(|axis| {
        let along = || meshes.iter().flat_map(corners).flatten().map(|corner| dot(corner, axis));
        along().fold(f64::NEG_INFINITY, f64::max) - along().fold(f64::INFINITY, f64::min)
    }))
}

/// The file that every project has as `workshop/timber.ts`, with the tables of the rules written into it.
pub(crate) fn script() -> &'static [u8] {
    static SCRIPT: LazyLock<String> = LazyLock::new(|| {
        let mm = |tenths: &u32| (f64::from(*tenths) / 10.0).to_string();
        let all = |tenths: &[u32]| tenths.iter().map(mm).collect::<Vec<_>>().join(", ");
        let mut table = String::new();
        // Writing to a String cannot fail.
        for market in TIMBER_MARKETS {
            let stock = market.stock();
            let _ = writeln!(table, "  '{}': {{\n    timbers: [", market.word());
            for one in stock.timbers {
                let _ = writeln!(table, "      ['{}', {}, {}, [{}]],", one.name, mm(&one.thick), mm(&one.wide), all(one.lengths));
            }
            let size = stock.sheet;
            let _ = writeln!(table, "    ],\n    sheets: [{}],\n    sheet: [{}, {}],\n  }},", all(stock.sheets), mm(&size.long), mm(&size.wide));
        }
        include_str!("../workshop/timber.ts").replacen("  /* TABLE */\n", &table, 1)
    });
    SCRIPT.as_bytes()
}
