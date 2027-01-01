//! The bill of materials: what there is to buy and to make for a project, from what, and by whom
//! (docs/decisions/bill-of-materials.md).
//!
//! Nothing here decides. Which things are lines is in `protocol/part_bom.rs`, what a line is in `protocol/bom_list.rs`, whom it is
//! given to in `protocol/bom_say.rs`, what it is made from in `protocol/bom_stock.rs`, and what is sawn from what in
//! `protocol/timber.rs`. This measures the pieces, hands the rules the numbers and writes down what comes of it.

pub(crate) mod file;
mod said;
mod table;

pub use file::{BomRefusal, BomUnread, bom_differences, bom_picks, bom_piece, bom_title};
pub use said::{BomEdit, BomSaid, BomSubject};
pub(crate) use said::{lost, say};
pub use table::bom_table;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use serde_json::{Map, Value, json};

use crate::engine::{EngineError, Finish};
use crate::kernel::{Part, Plan, Stop};
use crate::listing::{self, Drawn, Needed, NeededPackage};
use crate::materials;
use crate::memo::Memo;
use crate::names::name_words;
use crate::parts::DisplayMode;
use crate::protocol::scene::Item;
use crate::protocol::{
    BOM_NOBODY, BomAbout, BomLine, BomPlaced, BomTarget, BomTo, Design, PART_WAYS, PartWay, StockClaim, StockNeed, StockPart, StockPiece, StockSum,
    bom_count, bom_is_unused, design_of_way, bom_line, bom_placed, bom_takes_stock, bom_way_place, grams_to_buy, packs_for, round_up, stock_claim, stock_micrograms,
    stock_need, stock_part,
};
use crate::scene_draw::called;
use crate::store::Store;
use crate::warehouse::datasheet::{self, Used, used_at};
use crate::warehouse::json as warehouse;
use crate::ways::Ways;
use crate::weigh::Scales;
use crate::wood::{self, Cut, Sawing};
use file::{Facts, about_words, joined, piece_name, row_name, selector};

/// Pieces that are got in one way, from one thing and by one hand.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BomEntry {
    /// As a person reads it. Empty for a model of one part that says no name for it: it is the project.
    pub title: String,
    /// Each one that is needed, by the name that facts know it by ([`BomSubject::Pieces`]).
    pub pieces: Vec<String>,
    /// All that is drawn of them, by the names of their [`Instance`](crate::Instance)s.
    pub names: Vec<String>,
    pub count: u32,
    pub line: BomLine,
    /// `None` when nobody can say.
    pub way: Option<PartWay>,
    /// As a person reads it. `None` when nobody said it and nothing is usual.
    pub material: Option<String>,
    /// Whether nobody said the material, and it is what such things are usually made of.
    pub is_assumed: bool,
    /// What it is sawn from and how long: `90 x 45, 1200 mm`.
    pub size: Option<String>,
    /// Why it cannot be made from what is sold, or could not be built.
    pub trouble: Option<String>,
    pub package: Option<NeededPackage>,
    /// What its facts about an order go by, where it is a part of the warehouse: `item:…`.
    pub item: Option<String>,
    /// Who makes or sells it, whether or not the project has one of that name.
    pub to: Option<String>,
    pub placed: BomPlaced,
    /// Whether that was said of the piece, and not of its way.
    pub is_own: bool,
    pub note: Option<String>,
    pub sku: Option<String>,
    pub url: Option<String>,
    /// How many are in a pack, and how many packs that makes.
    pub pack: Option<u32>,
    pub packs: Option<u32>,
}

/// Something that pieces are made from, and how much to have of it.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BomStock {
    /// What its facts go by: `stock:…`.
    pub about: String,
    /// `PLA filament`, or `90 x 45`.
    pub title: String,
    /// `about 120 g`, or `4.8 m`.
    pub amount: String,
    /// How many of it, where it is counted.
    pub count: Option<u32>,
    /// How many pieces take it. 0 for timber, which is sawn for all at once.
    pub pieces: u32,
    /// How many of them are not in the amount.
    pub missing: u32,
    pub is_timber: bool,
    pub to: Option<String>,
    pub placed: BomPlaced,
    pub note: Option<String>,
    pub sku: Option<String>,
    pub url: Option<String>,
}

/// A purchase that is in no model, such as glue.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BomExtra {
    pub about: String,
    pub name: String,
    pub count: Option<u32>,
    pub unit: Option<String>,
    pub to: Option<String>,
    pub placed: BomPlaced,
    pub note: Option<String>,
    pub sku: Option<String>,
    pub url: Option<String>,
}

/// A machine or a supplier of the project's.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BomMaker {
    pub about: String,
    pub name: String,
    pub is_machine: bool,
    /// What it makes or sells.
    pub ways: Vec<PartWay>,
    /// What goes to it when nobody says otherwise of a piece.
    pub usual: Vec<PartWay>,
    pub url: Option<String>,
    /// How many pieces are given to it.
    pub pieces: u32,
}

/// Something of the project that the list could not look at.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BomGap {
    pub title: String,
    pub why: String,
}

/// What is said of something that the model does not have.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BomUnused {
    pub about: String,
    pub title: String,
    /// The words, each with its value.
    pub said: Vec<BomWord>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BomWord {
    pub word: String,
    pub value: String,
}

/// All there is to buy and to make.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BomList {
    /// In the order the model has them.
    pub entries: Vec<BomEntry>,
    pub stock: Vec<BomStock>,
    pub extras: Vec<BomExtra>,
    pub makers: Vec<BomMaker>,
    /// What is missing from the list, and why. With any, nothing is told as unused.
    pub gaps: Vec<BomGap>,
    pub unused: Vec<BomUnused>,
    /// Where the timber is sold in these sizes. `None` when none is bought here.
    pub market: Option<String>,
    /// Why the project's facts are not in this list.
    pub unread: Option<BomUnread>,
    /// All of it for the assistant.
    pub json: String,
}

/// A model that the list is of.
#[derive(Clone)]
pub(crate) struct Model {
    pub item: Item,
    /// What people call it.
    pub title: String,
    pub plan: Arc<Plan>,
    /// What covers all of it, whatever its parts say.
    pub cover: Option<([f32; 4], Finish)>,
}

/// The project that the list is of.
#[derive(Clone)]
pub(crate) struct Project {
    pub models: Vec<Model>,
    /// The models that could not be looked at.
    pub gaps: Vec<BomGap>,
    /// `bom.json`.
    pub file: Option<Vec<u8>>,
    /// `parts/lock.json`.
    pub lock: Option<Vec<u8>>,
    pub design: Design,
}

/// All that is drawn of one name.
struct Group<'a> {
    parts: Vec<&'a Part>,
    /// The name of its instance.
    thing: String,
    model: usize,
    /// What people call it, where it is a whole model without a name of its own in it.
    title: Option<String>,
}

/// The things of a project, before anything is measured.
struct Gathered<'a> {
    drawn: Vec<Drawn<'a>>,
    used: Vec<Arc<Used>>,
    groups: HashMap<String, Group<'a>>,
    order: Vec<String>,
}

fn gather(models: &[Model]) -> Gathered<'_> {
    let mut all = Gathered { drawn: Vec::new(), used: Vec::new(), groups: HashMap::new(), order: Vec::new() };
    for (model, Model { item, plan, title, .. }) in models.iter().enumerate() {
        for part in plan.parts.iter().filter(|part| part.mode != DisplayMode::Background) {
            let thing = called(*item, part.name.as_deref().unwrap_or_default());
            let name = piece_name(&thing, part.within.as_deref());
            let material = part.made_of.as_ref().and_then(|made_of| made_of.id);
            all.drawn.push(Drawn { name: name.clone(), thing: thing.clone(), within: part.within.as_deref(), made: part.made, material });
            let order = &mut all.order;
            let group = all.groups.entry(name).or_insert_with_key(|name| {
                order.push(name.clone());
                // The model that a project starts with is called what its file calls itself.
                let title = || if *item == Item::FIRST { plan.title.clone() } else { title.clone() };
                let is_bare = part.within.is_none() && part.name.as_deref().is_none_or(str::is_empty);
                Group { parts: Vec::new(), thing, model, title: is_bare.then(title) }
            });
            group.parts.push(part);
        }
        let named = |one: &Arc<Used>| if *item == Item::FIRST { Arc::clone(one) } else { Arc::new(Used { name: called(*item, &one.name), ..Used::clone(one) }) };
        all.used.extend(plan.used.iter().map(named));
    }
    all
}

/// Why some of a model is not in its plan. One that has nothing at all to show and a warning is not one with nothing to make.
fn unseen(plan: &Plan) -> impl Iterator<Item = &String> {
    let is_empty = plan.parts.is_empty() && plan.errors.is_empty() && plan.hollow.is_empty();
    plan.errors.iter().chain(&plan.hollow).chain(plan.warnings.iter().filter(move |_| is_empty).take(1))
}

/// What facts know a thing by that is got as one. For a use of a part of the library that is the use, because which of its pieces
/// is drawn first can change with the part.
fn speaker<'a>(all: &'a Gathered<'_>, unit: &'a [String]) -> &'a str {
    let first = unit.first().map(String::as_str).unwrap_or_default();
    all.groups.get(first).and_then(|group| used_at(&all.used, &group.thing)).map_or(first, |used| &used.name)
}

/// What goes on the page for each thing that is needed.
struct Row {
    entry: BomEntry,
    /// Everything that makes two things one entry, as a text.
    key: String,
    /// What it is called where its piece has no name.
    alone: Option<String>,
    json: Map<String, Value>,
}

/// The facts, and who makes and sells.
struct Book {
    facts: Facts,
    makers: Vec<BomMaker>,
    targets: HashMap<String, BomTarget>,
}

/// Whom something is given to.
struct Given {
    to: BomTo,
    name: Option<String>,
    is_own: bool,
}

impl Book {
    fn of(facts: Facts) -> Self {
        let (mut makers, mut targets) = (Vec::new(), HashMap::new());
        for (about, name) in named(&facts, BomAbout::Target) {
            let has = |word: &str| facts.of(BomAbout::Target, &name, word);
            let ways: Vec<PartWay> = PART_WAYS.into_iter().filter(|way| has(way.word()) == Some("yes")).collect();
            // What is not known to be a supplier keeps what it is made from on the list.
            let is_machine = has("kind") != Some("supplier");
            let mut target = BomTarget { is_machine, ways: [false; 6] };
            ways.iter().for_each(|way| target.ways[bom_way_place(*way)] = true);
            let usual = PART_WAYS.into_iter().filter(|way| facts.of(BomAbout::Way, way.word(), "to") == Some(&name)).collect();
            makers.push(BomMaker { about, name: name.clone(), is_machine, ways, usual, url: link(has("url")), pieces: 0 });
            targets.insert(name, target);
        }
        Self { facts, makers, targets }
    }

    fn given(&self, own: Option<String>, way: Option<PartWay>) -> Given {
        let is_own = own.is_some();
        let name = own.or_else(|| self.facts.of(BomAbout::Way, way?.word(), "to").map(str::to_owned));
        let to = match name.as_deref() {
            None => BomTo::Unsaid,
            Some(BOM_NOBODY) => BomTo::Nobody,
            Some(name) => BomTo::Target(self.targets.get(name).copied()),
        };
        Given { to, name: name.filter(|name| name != BOM_NOBODY), is_own }
    }
}

/// Everything of one kind that there are facts about, as the file writes it and by its name.
fn named(facts: &Facts, kind: BomAbout) -> Vec<(String, String)> {
    let of_kind = facts.abouts().filter_map(|(about, of)| of.filter(|(one, _)| *one == kind).map(|(_, name)| (about.to_owned(), name.to_owned())));
    of_kind.collect()
}

/// Only what opens in a browser.
fn link(url: Option<&str>) -> Option<String> {
    url.filter(|url| url.starts_with("https://")).map(str::to_owned)
}

/// What a use of a part of the warehouse is called in facts: the part and its values, and not where it stands.
fn item_name(used: &Used) -> String {
    let values: Vec<String> = used.resolved.iter().map(|held| datasheet::text(&held.value)).collect();
    joined([used.part.as_str()].into_iter().chain(values.iter().map(String::as_str)))
}

/// What a group is made of, as far as somebody said.
fn material(parts: &[&Part]) -> Option<String> {
    let first = parts.first()?.made_of.as_ref()?;
    parts.iter().all(|part| part.made_of.as_ref() == Some(first)).then(|| first.name.as_deref().map(str::to_owned))?
}

/// A piece that is made here or by somebody: what it takes.
struct Made {
    /// The place in the rows.
    row: usize,
    need: StockNeed,
    way: PartWay,
    density: f64,
    is_bought: bool,
    /// Of wood, whether the model says that it is a sheet. `None` when it does not say what it is.
    is_sheet: Option<bool>,
}

pub(crate) fn list(project: &Project, store: Option<&Store>, stop: &Stop) -> Result<BomList, EngineError> {
    let (facts, unread) = match Facts::read(project.file.as_deref()) {
        Ok(facts) => (facts, None),
        Err(why) => (Facts::default(), Some(why)),
    };
    let ways = Ways { design: project.design, picked: bom_picks(project.file.clone()) };
    let mut book = Book::of(facts);
    let mut gaps = project.gaps.clone();
    for Model { title, plan, .. } in &project.models {
        // A use of a part that is wrong is told by its own name below.
        let of_parts: HashSet<String> = plan.used.iter().flat_map(|used| used.told()).collect();
        gaps.extend(unseen(plan).filter(|why| !of_parts.contains(*why)).map(|why| BomGap { title: title.clone(), why: why.clone() }));
    }

    let mut all = gather(&project.models);
    for used in all.used.iter().filter(|used| !used.faults.is_empty()) {
        gaps.push(BomGap { title: words_of(&used.name), why: used.told().collect::<Vec<_>>().join(" ") });
    }
    let memo = Memo::default();
    let mut scales = Scales::new(store, memo.until(stop));
    // Only what is no part of the warehouse is told apart by its shape.
    let mut pieces = Vec::new();
    let mut nothing: HashSet<String> = HashSet::new();
    let mut unbuilt: HashMap<String, String> = HashMap::new();
    for name in &all.order {
        let group = &all.groups[name];
        if used_at(&all.used, &group.thing).is_some() {
            continue;
        }
        let cover = project.models[group.model].cover;
        let before = pieces.len();
        let mut warned: Option<String> = None;
        for part in &group.parts {
            match scales.shapes.listed(part, stop) {
                Ok(listed) => pieces.extend(listed.into_iter().map(|mut piece| {
                    if let Some((color, finish)) = cover {
                        (piece.look.color, piece.look.finish) = (Some(color), finish);
                    }
                    (name.as_str(), piece)
                })),
                Err(EngineError::Geometry { reason }) => {
                    unbuilt.insert(name.clone(), reason);
                }
                Err(error) => return Err(error),
            }
            warned = warned.or_else(|| scales.shapes.warnings(part).first().cloned());
        }
        if pieces.len() == before && !unbuilt.contains_key(name) {
            nothing.insert(name.clone());
            // A cut can take a part away on purpose. One that could not open its file is missing. A model says such a thing of itself,
            // and an assembly with the name of the prim before it.
            let plan = &project.models[group.model].plan;
            let own = group.parts.first().and_then(|part| part.name.as_deref()).map(|name| format!("{name}: "));
            let is_all = plan.parts.len() == group.parts.len();
            let warned = warned.or_else(|| plan.warnings.iter().find(|why| is_all || own.as_ref().is_some_and(|own| why.starts_with(own))).cloned());
            gaps.extend(warned.map(|why| BomGap { title: group.title.clone().unwrap_or_else(|| words_of(name)), why }));
        }
    }
    let shapes = listing::list(pieces);
    // What a cut took away altogether is no thing to make.
    all.drawn.retain(|drawn| !nothing.contains(&drawn.name));
    let pins = project.lock.as_deref().map(warehouse::pins).unwrap_or_default();
    let needed = listing::needed(&shapes, &all.drawn, &all.used, &|part| pins.get(part).cloned(), &ways);

    let (mut rows, mut made): (Vec<Row>, Vec<Made>) = (Vec::new(), Vec::new());
    let mut there: HashSet<String> = HashSet::new();
    for needed in &needed {
        let item = needed.package.as_ref().map(|(used, _)| item_name(used));
        there.extend(item.iter().map(|item| selector(BomAbout::Item, item)));
        for unit in &needed.line.units {
            let (row, of) = row(needed, unit, item.as_deref(), &book, &all, &unbuilt, &ways, &mut scales, stop)?;
            if let Some(of) = of {
                made.push(Made { row: rows.len(), ..of });
            }
            rows.push(row);
        }
    }
    let (stock, market) = taken(&mut rows, &made, &book);

    for name in all.order.iter().filter(|name| !nothing.contains(*name)).chain(rows.iter().flat_map(|row| &row.entry.pieces)).chain(all.used.iter().map(|used| &used.name)) {
        there.insert(selector(BomAbout::Piece, name));
        there.insert(selector(BomAbout::Row, &row_name(name)));
    }
    let entries = together(rows);
    for maker in &mut book.makers {
        let given = entries.iter().filter(|(entry, _)| entry.placed == BomPlaced::Given && entry.to.as_ref() == Some(&maker.name));
        maker.pieces = given.map(|(entry, _)| entry.count).sum();
    }
    let extras = extras(&book);
    // A part that could not be looked at may be what a fact is about.
    let unused = if gaps.is_empty() { unused(&book.facts, &there) } else { Vec::new() };
    let json = told(&entries, &stock, &extras, &book.makers, &gaps, &unused, market, unread);
    let entries = entries.into_iter().map(|(entry, _)| entry).collect();
    Ok(BomList { entries, stock, extras, makers: book.makers, gaps, unused, market: market.map(str::to_owned), unread, json })
}

/// What a name of a prim says to a person.
fn words_of(name: &str) -> String {
    name_words(listing::own(name))
}

/// One thing that is needed, and what it takes when it is made.
#[expect(clippy::too_many_arguments, reason = "all of it is what one thing is looked up in")]
fn row(
    needed: &Needed,
    unit: &[String],
    item: Option<&str>,
    book: &Book,
    all: &Gathered<'_>,
    unbuilt: &HashMap<String, String>,
    ways: &Ways,
    scales: &mut Scales<'_>,
    stop: &Stop,
) -> Result<(Row, Option<Made>), EngineError> {
    let first = speaker(all, unit);
    let way = needed.line.made;
    let groups: Vec<&Group<'_>> = unit.iter().filter_map(|name| all.groups.get(name)).collect();
    let parts: Vec<&Part> = groups.iter().flat_map(|group| group.parts.iter().copied()).collect();
    let mut trouble = unit.iter().find_map(|name| unbuilt.get(name)).cloned();
    let (mut material, mut is_assumed, mut of) = (material(&parts), false, None);
    let given = book.given(book.facts.of_piece(first, "to"), way);
    let is_bought = bom_takes_stock(given.to, way);
    if let Some(way) = way.filter(|way| *way != PartWay::Bought && trouble.is_none() && !parts.is_empty()) {
        match measured(&parts, way, ways, scales, stop) {
            Ok(found) => {
                is_assumed = found.is_assumed;
                material = material.or(found.material);
                let is_sheet = parts.first().and_then(|part| part.made_of.as_ref()?.id).map(|id| id.starts_with("plywood"));
                of = Some(Made { row: 0, need: stock_need(way, &found.piece), way, density: found.density, is_bought, is_sheet });
            }
            Err(EngineError::Geometry { reason }) => trouble = Some(reason),
            Err(error) => return Err(error),
        }
    }
    let line = bom_line(false, trouble.is_none(), way);
    // It takes something all the same, which is missing from the amount.
    if let (BomLine::NotBuilt, Some(way)) = (line, way) {
        // Of what it would be made, so that it is missing from the amount of that.
        if material.is_none() && parts.iter().all(|part| part.made_of.is_none()) {
            material = materials::usual(design_of_way(Some(way))).map(|usual| usual.name.to_owned());
            is_assumed = material.is_some();
        }
        of = Some(Made { row: 0, need: StockNeed::Unknown, way, density: 0.0, is_bought, is_sheet: None });
    }
    // Of what is bought by its looks alone the size is all there is to go by.
    let size = match line {
        BomLine::Buy if needed.package.is_none() && trouble.is_none() => match scales.sides(&parts, false, stop) {
            Ok(sides) => sides.map(wood::tenths).map(|[a, b, c]| format!("{} x {} x {} mm", mm(c), mm(b), mm(a))),
            Err(EngineError::Geometry { .. }) => None,
            Err(error) => return Err(error),
        },
        _ => None,
    };
    let said = |word: &str| book.facts.of_piece(first, word);
    // What is written on an order is the same for every use of a part of the warehouse.
    let ordered = |word: &str| item.map_or_else(|| said(word), |item| book.facts.of(BomAbout::Item, item, word).map(str::to_owned));
    // A model of one part has no name for it but its own. All of one line are called something once they are together.
    let alone = groups.first().and_then(|group| group.title.clone());
    let mut names: Vec<String> = groups.iter().map(|group| group.thing.clone()).collect();
    names.dedup();
    let entry = BomEntry {
        title: needed.line.title.clone(),
        pieces: vec![first.to_owned()],
        names,
        count: 1,
        line,
        way,
        material,
        is_assumed,
        size,
        trouble,
        package: needed.line.package.clone(),
        item: item.map(|item| selector(BomAbout::Item, item)),
        placed: bom_placed(given.to, way),
        to: given.name,
        is_own: given.is_own,
        note: said("note"),
        sku: ordered("sku"),
        url: link(ordered("url").as_deref()),
        pack: ordered("pack").and_then(|pack| bom_count(pack.as_bytes())),
        packs: None,
    };
    // The line of the list it is on: its first thing is on no other.
    let line = needed.line.units.first().and_then(|unit| unit.first()).cloned().unwrap_or_default();
    Ok((Row { entry, key: line, alone, json: warehouse::line(needed) }, of))
}

/// From tenths to the whole millimetre, and to the tenth what is thinner than ten.
fn mm(tenths: u32) -> String {
    if tenths < 100 { (f64::from(tenths) / 10.0).to_string() } else { ((tenths + 5) / 10).to_string() }
}

struct Found {
    material: Option<String>,
    is_assumed: bool,
    density: f64,
    piece: StockPiece,
}

/// What the rules for material ask of a piece.
fn measured(parts: &[&Part], way: PartWay, ways: &Ways, scales: &mut Scales<'_>, stop: &Stop) -> Result<Found, EngineError> {
    // Counted as it is got, whatever the parts of it say one by one.
    let weighed = scales.weigh_as(parts, Some(way), ways, stop)?;
    let whole = |value: f64| (value >= 1.0 && value < f64::from(u32::MAX)).then(|| value.round() as u32);
    let sides = match way {
        PartWay::Machining | PartWay::Woodworking => scales.sides(parts, way == PartWay::Woodworking, stop)?.map(wood::tenths),
        _ => None,
    };
    let flat = match &weighed {
        // Of several sheets nobody can say one size.
        Some(weighed) => match weighed.sheets.as_slice() {
            [[long, wide, thick]] => whole(long * 10.0).zip(whole(wide * 10.0)).zip(whole(thick * 100.0)).map(|((long, wide), thick)| [long, wide, thick]),
            _ => None,
        },
        None => None,
    };
    let bought = weighed.as_ref().and_then(|weighed| weighed.bought);
    let (material, is_assumed, density) =
        weighed.map_or((None, false, 0.0), |weighed| (weighed.part.material, weighed.part.is_guessed, weighed.density));
    Ok(Found { material, is_assumed, density, piece: StockPiece { bought, sides, flat } })
}

/// What one material of one form comes to.
struct Sum {
    about: String,
    title: String,
    sum: StockSum,
    /// Of sheets, the least size that holds each of the pieces.
    largest: [u32; 2],
    need: StockNeed,
    way: PartWay,
    pieces: u32,
    /// Whether nobody said the material of one of them.
    is_assumed: bool,
}

/// What is bought for all that is made, and where the timber is sold. Writes into the rows what their wood is sawn from.
fn taken(rows: &mut [Row], made: &[Made], book: &Book) -> (Vec<BomStock>, Option<&'static str>) {
    let mut sums: Vec<Sum> = Vec::new();
    let (mut woods, mut of_wood) = (Vec::new(), Vec::new());
    for Made { row, need, way, density, is_bought, is_sheet } in made {
        let entry = &mut rows[*row].entry;
        if let StockNeed::Wood { sides } = need {
            woods.push(wood::Piece { sides: *sides, is_sheet: *is_sheet, is_bought: *is_bought });
            of_wood.push(*row);
            continue;
        }
        if !is_bought {
            continue;
        }
        let Some(part) = stock_part(need, entry.is_assumed) else { continue };
        let material = entry.material.clone().unwrap_or_default();
        let words = entry.material.clone().unwrap_or_else(|| "Material not known".to_owned());
        let (size, title, part) = match need {
            StockNeed::Bulk { .. } => {
                // In weight, as it is sold. The density goes up, so that what is bought is enough.
                let weight = |volume| stock_micrograms(volume, density.ceil() as u32).filter(|_| *density > 0.0);
                let part = match part {
                    StockPart::Sure(volume) => weight(volume).map_or(StockPart::Missing, StockPart::Sure),
                    StockPart::Guess(volume) => weight(volume).map_or(StockPart::Missing, StockPart::Guess),
                    StockPart::Missing => StockPart::Missing,
                };
                (String::new(), spool(*way, &words), part)
            }
            StockNeed::Plate { thick, .. } => (thick.to_string(), format!("{} mm {words}, sheet", f64::from(*thick) / 100.0), part),
            StockNeed::Block { sides } => (sides.map(|side| side.to_string()).join("x"), format!("{words}, block"), part),
            _ => match way {
                PartWay::Printing | PartWay::Resin => (String::new(), spool(*way, &words), part),
                PartWay::SheetMetal => (String::new(), format!("{words}, sheet"), part),
                PartWay::Woodworking => (String::new(), format!("{words}, timber"), part),
                _ => (String::new(), format!("{words}, block"), part),
            },
        };
        let about = selector(BomAbout::Stock, &joined([way.word(), material.as_str(), size.as_str()]));
        let at = sums.iter().position(|sum| sum.about == about).unwrap_or_else(|| {
            sums.push(Sum { about, title, sum: StockSum::default(), largest: [0; 2], need: *need, way: *way, pieces: 0, is_assumed: false });
            sums.len() - 1
        });
        let sum = &mut sums[at];
        sum.sum = sum.sum.with(part);
        sum.pieces += 1;
        sum.is_assumed |= entry.is_assumed;
        if let StockNeed::Plate { long, wide, .. } = need {
            sum.largest = [sum.largest[0].max(*long), sum.largest[1].max(*wide)];
        }
    }
    let mut stock: Vec<BomStock> = sums.into_iter().map(|sum| sum.told(book)).collect();
    if woods.is_empty() {
        return (stock, None);
    }
    let Sawing { market, cuts, bought } = wood::sawing(&woods);
    for (row, cut) in of_wood.into_iter().zip(cuts) {
        let row = &mut rows[row];
        match cut {
            Ok(cut) => {
                row.entry.size = Some(cut_words(&cut));
                // Pieces that are cut alike are one line, whatever they are for and however their joints are cut (D1004).
                // A part of the library has an order of its own.
                row.key = format!("{cut:?} {:?}", row.entry.item);
            }
            Err(why) => row.entry.trouble = Some(why),
        }
    }
    let is_bought = !bought.is_empty();
    for board in bought {
        let about = selector(BomAbout::Stock, &joined([PartWay::Woodworking.word(), &board.what, &board.size]));
        let one = BomStock { count: Some(board.count), is_timber: true, ..of_stock(book, about, board.what, board.size) };
        stock.push(one);
    }
    (stock, is_bought.then_some(market))
}

fn spool(way: PartWay, material: &str) -> String {
    format!("{material}, {}", if way == PartWay::Resin { "liquid" } else { "filament" })
}

fn cut_words(cut: &Cut) -> String {
    match cut.wide {
        Some(wide) => format!("{}, {} x {wide} mm", cut.from, cut.long),
        None => format!("{}, {} mm", cut.from, cut.long),
    }
}

/// With what the project says of it.
fn of_stock(book: &Book, about: String, title: String, amount: String) -> BomStock {
    let said: BTreeMap<&str, &str> = book.facts.said(&about).collect();
    let of = |word: &str| said.get(word).map(|value| (*value).to_owned());
    let given = book.given(of("to"), None);
    let (note, sku, url) = (of("note"), of("sku"), link(said.get("url").copied()));
    let placed = bom_placed(given.to, Some(PartWay::Bought));
    BomStock { title, amount, count: None, pieces: 0, missing: 0, is_timber: false, to: given.name, placed, note, sku, url, about }
}

impl Sum {
    fn told(self, book: &Book) -> BomStock {
        let Sum { about, title, sum, largest, need, way, pieces, is_assumed } = self;
        let claim = stock_claim(sum);
        let least = match claim {
            StockClaim::Exact => "",
            StockClaim::Guess => "about ",
            StockClaim::AtLeast { .. } => "at least ",
            StockClaim::Nothing => "",
        };
        let mut count = None;
        let amount = match (claim, need) {
            (StockClaim::Nothing, _) => "How much cannot be told".to_owned(),
            (_, StockNeed::Plate { .. }) => {
                // In hundredths of a square metre, from square tenths of a millimetre.
                let area = round_up(sum.amount, 1_000_000) as f64 / 100.0;
                format!("{least}{area} m², in sheets of at least {} x {} mm", round_up(largest[0].into(), 10), round_up(largest[1].into(), 10))
            }
            (_, StockNeed::Block { sides: [a, b, c] }) => {
                count = u32::try_from(sum.amount).ok();
                let assumed = if sum.guessed > 0 && is_assumed { ", material assumed" } else { "" };
                format!("{} x {} x {} mm{assumed}", a / 10, b / 10, c / 10)
            }
            _ if matches!(way, PartWay::Printing | PartWay::Resin) => format!("{least}{} g", grams_to_buy(sum.amount)),
            _ => String::new(),
        };
        BomStock { count, pieces, missing: sum.missing, ..of_stock(book, about, title, amount) }
    }
}

/// Things of one line that are got alike and of which the same is said, as one entry.
fn together(rows: Vec<Row>) -> Vec<(BomEntry, Map<String, Value>)> {
    let mut entries: Vec<(BomEntry, Map<String, Value>)> = Vec::new();
    let mut places: HashMap<String, usize> = HashMap::new();
    // What each piece of an entry is called.
    let mut called: Vec<Vec<String>> = Vec::new();
    for Row { entry, key, alone, json } in rows {
        let names = |entry: &BomEntry| entry.pieces.iter().map(|piece| alone.clone().unwrap_or_else(|| listing::own(piece).to_owned())).collect::<Vec<_>>();
        let BomEntry { line, way, material, is_assumed, size, trouble, to, placed, is_own, note, sku, url, pack, .. } = &entry;
        let key = format!("{:?}", (key, line, way, material, is_assumed, size, trouble, to, placed, is_own, (note, sku, url, pack)));
        let at = *places.entry(key).or_insert(entries.len());
        let Some((known, _)) = entries.get_mut(at) else {
            called.push(names(&entry));
            entries.push((entry, json));
            continue;
        };
        called[at].extend(names(&entry));
        known.count += 1;
        known.names.extend(entry.names);
        known.pieces.extend(entry.pieces);
    }
    for ((entry, _), mut called) in entries.iter_mut().zip(called) {
        entry.names.dedup();
        if entry.package.is_none() {
            // A model that says no name is called after the others, and alone it is the project.
            if called.iter().any(|name| !name.is_empty()) {
                called.retain(|name| !name.is_empty());
            }
            entry.title = title(entry, &called);
        }
        entry.packs = entry.pack.map(|pack| packs_for(entry.count, pack));
    }
    entries
}

/// What an entry is called: each name once and without its number, so `Joist, Head` for wood that is cut alike. What is of one
/// shape has one name for all.
fn title(entry: &BomEntry, called: &[String]) -> String {
    if entry.size.is_none() || entry.line != BomLine::Make {
        return name_words(&listing::title_of(&called.iter().map(String::as_str).collect::<Vec<_>>()));
    }
    let mut names: Vec<String> = Vec::new();
    for piece in called {
        let name = name_words(listing::without_number(piece));
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names.join(", ")
}

fn extras(book: &Book) -> Vec<BomExtra> {
    let one = |(about, name): (String, String)| {
        let of = |word: &str| book.facts.of(BomAbout::Extra, &name, word).map(str::to_owned);
        let given = book.given(of("to"), None);
        BomExtra {
            count: of("count").and_then(|count| bom_count(count.as_bytes())),
            unit: of("unit"),
            placed: bom_placed(given.to, Some(PartWay::Bought)),
            to: given.name,
            note: of("note"),
            sku: of("sku"),
            url: link(of("url").as_deref()),
            about,
            name,
        }
    };
    named(&book.facts, BomAbout::Extra).into_iter().map(one).collect()
}

fn unused(facts: &Facts, there: &HashSet<String>) -> Vec<BomUnused> {
    let of = |(about, of): (&str, Option<(BomAbout, &str)>)| {
        let (kind, name) = of?;
        bom_is_unused(Some(kind), there.contains(about)).then(|| BomUnused {
            about: about.to_owned(),
            title: about_words(kind, name),
            said: facts.said(about).map(|(word, value)| BomWord { word: word.to_owned(), value: value.to_owned() }).collect(),
        })
    };
    facts.abouts().filter_map(of).collect()
}

/// An object without what is not there.
fn bare(value: Value) -> Value {
    match value {
        Value::Object(of) => of.into_iter().filter(|(_, value)| !value.is_null()).collect::<Map<_, _>>().into(),
        other => other,
    }
}

fn place_word(placed: BomPlaced) -> Option<&'static str> {
    match placed {
        BomPlaced::Given | BomPlaced::Open => None,
        BomPlaced::Nobody => Some("given to nobody on purpose"),
        BomPlaced::Missing => Some("the project has no machine or supplier of that name"),
        BomPlaced::Unfit => Some("that one does not make or sell it"),
    }
}

#[expect(clippy::too_many_arguments, reason = "these are the parts of the list")]
fn told(
    entries: &[(BomEntry, Map<String, Value>)],
    stock: &[BomStock],
    extras: &[BomExtra],
    makers: &[BomMaker],
    gaps: &[BomGap],
    unused: &[BomUnused],
    market: Option<&str>,
    unread: Option<BomUnread>,
) -> String {
    /// How many pieces of a line are named one by one.
    const NAMED: usize = 12;
    let words = |ways: &[PartWay]| ways.iter().map(|way| way.word()).collect::<Vec<_>>();
    let entry = |(entry, package): &(BomEntry, Map<String, Value>)| {
        let line = match entry.line {
            BomLine::Inside | BomLine::Buy => "buy",
            BomLine::Make => "make",
            BomLine::Unclear => "nobody said how",
            BomLine::NotBuilt => "not built",
        };
        let mut of = bare(json!({
            "name": entry.title, "count": entry.count, "do": line, "made": entry.way.map(PartWay::word), "material": entry.material,
            "materialIsAssumed": entry.is_assumed.then_some(true), "cut": entry.size, "trouble": entry.trouble,
            "pieces": &entry.pieces[..entry.pieces.len().min(NAMED)], "about": entry.item, "to": entry.to, "toIs": place_word(entry.placed),
            "note": entry.note, "sku": entry.sku, "url": entry.url, "pack": entry.pack, "packs": entry.packs,
        }));
        if let Value::Object(of) = &mut of {
            of.extend(package.iter().filter(|(_, value)| !value.is_null()).map(|(key, value)| (key.clone(), value.clone())));
        }
        of
    };
    let stocked = |stock: &BomStock| {
        let missing = (stock.missing > 0).then_some(stock.missing);
        bare(json!({
            "about": stock.about, "name": stock.title, "amount": stock.amount, "count": stock.count, "piecesNotMeasured": missing, "to": stock.to,
            "toIs": place_word(stock.placed), "note": stock.note, "sku": stock.sku, "url": stock.url,
        }))
    };
    let extra = |extra: &BomExtra| {
        bare(json!({
            "about": extra.about, "name": extra.name, "count": extra.count, "unit": extra.unit, "to": extra.to, "toIs": place_word(extra.placed),
            "note": extra.note, "sku": extra.sku, "url": extra.url,
        }))
    };
    let maker = |maker: &BomMaker| {
        let kind = if maker.is_machine { "machine" } else { "supplier" };
        bare(json!({ "about": maker.about, "name": maker.name, "kind": kind, "ways": words(&maker.ways), "usualFor": words(&maker.usual), "url": maker.url, "pieces": maker.pieces }))
    };
    let gap = |gap: &BomGap| json!({ "name": gap.title, "why": gap.why });
    let about_nothing = |unused: &BomUnused| json!({ "about": unused.about, "said": unused.said.iter().map(|said| (said.word.clone(), json!(said.value))).collect::<Map<_, _>>() });
    let unread = unread.map(|why| match why {
        BomUnread::Newer => "bom.json was written by a newer app, so nothing of it is in this list and nothing can be said here",
        BomUnread::Broken => "bom.json is not a table of facts, so nothing of it is in this list",
    });
    let list = |all: Vec<Value>| (!all.is_empty()).then_some(all);
    bare(json!({
        "parts": entries.iter().map(entry).collect::<Vec<_>>(),
        "materials": list(stock.iter().map(stocked).collect()),
        "timberSoldIn": market,
        "otherPurchases": list(extras.iter().map(extra).collect()),
        "makersAndSuppliers": list(makers.iter().map(maker).collect()),
        "notInThisList": list(gaps.iter().map(gap).collect()),
        "saidAboutNothing": list(unused.iter().map(about_nothing).collect()),
        "unread": unread,
    }))
    .to_string()
}
