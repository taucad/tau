//! What the catalogue and the sheet of one part show, and the words that a person reads of parts in a project.
//!
//! Nothing here decides: what is found is in `protocol/part_search.rs`, what fits in `protocol/part_datasheet.rs`, and what typed
//! words mean, what a sheet keeps and what can be done about a part that is not built in `protocol/part_page.rs`.
//!
//! No text from here has the name of a file, a folder or a value in it (docs/decisions/warehouse.md, D738).

use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use serde_json::Value;

use super::datasheet::{self, DATASHEET, Notes, Sheet, Supply};
use super::index::{Index, Indexed};
use super::search::{Asked, Search};
use super::store::{APP_LIBRARY, PARTS, PartsRefusal, PartsWhy};
use crate::name_words;
use crate::protocol::{PartValue, part_asked_words, part_chosen, part_fitting, part_meant, part_question, part_words};
use crate::source::{Parameter, ParameterOverride};
use crate::usd::part_controls;

/// The parts that the app comes with, as a person looks through them. It belongs to no project.
#[derive(uniffi::Object)]
pub struct PartsPage {
    index: Index,
    search: Search,
    /// The kinds in their order, each with its varieties.
    kinds: Vec<(String, Vec<String>)>,
    /// Where the packages lie, each in a folder of its own.
    folder: PathBuf,
    /// Those that were read. All of them together take a few megabytes.
    sheets: Mutex<HashMap<String, Arc<Sheet>>>,
}

/// Why there is no catalogue.
#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum PartsPageError {
    #[error("The catalogue cannot be read: {reason}")]
    Unreadable { reason: String },
}

/// A kind, such as fasteners, with those of its varieties that have parts.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct PartsKind {
    pub id: String,
    pub title: String,
    pub varieties: Vec<PartsVariety>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct PartsVariety {
    /// `<kind>/<variety>`.
    pub id: String,
    pub title: String,
    pub parts: Vec<PartsTile>,
}

/// One part in a list.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct PartsTile {
    /// `<library>/<part>`.
    pub part: String,
    pub kind: String,
    pub title: String,
    /// How it is written on an order where the words that were typed chose something, and else what it is.
    pub detail: String,
    /// What the words chose.
    pub values: Vec<ParameterOverride>,
}

/// One part as it would be added.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct PartsSheet {
    pub part: String,
    pub kind: String,
    pub title: String,
    pub summary: String,
    /// How it is written on an order with these choices.
    pub designation: Option<String>,
    /// What can be chosen, within what there is under the choices made.
    pub controls: Vec<Parameter>,
    /// What was chosen and fits, for the thing that is added.
    pub values: Vec<ParameterOverride>,
    /// What else is known of it.
    pub facts: Vec<PartsFact>,
    /// Why the last value was not taken.
    pub refused: Option<String>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct PartsFact {
    pub title: String,
    pub value: String,
    /// The address that it leads to.
    pub link: Option<String>,
}

/// What a thing that is made of a part shows.
#[uniffi::export]
pub fn parts_place(part: String) -> String {
    format!("{PARTS}{part}/{DATASHEET}")
}

#[uniffi::export]
impl PartsPage {
    /// Opens the catalogue from the text of the library's index, the list of categories, and the folder that the packages lie in.
    #[uniffi::constructor]
    pub fn open(index: String, categories: String, folder: String) -> Result<Self, PartsPageError> {
        let unreadable = |reason| PartsPageError::Unreadable { reason };
        let index = Index::read(&index).map_err(unreadable)?;
        let list: Value = serde_json::from_str(&categories).map_err(|error| unreadable(error.to_string()))?;
        let named = |of: &Value| of.as_array().into_iter().flatten().filter_map(|one| one.as_str().map(str::to_owned)).collect::<Vec<_>>();
        let kinds = list["categories"].as_object().ok_or_else(|| unreadable("there are no categories".to_owned()))?;
        // In the order of the file.
        let kinds = kinds.iter().map(|(kind, of)| (kind.clone(), [named(&of["now"]), named(&of["later"])].concat())).collect();
        let mut search = Search::default();
        search.put(&index);
        Ok(Self { index, search, kinds, folder: PathBuf::from(folder), sheets: Mutex::default() })
    }

    /// Everything there is, by kind. A variety without a part is left out.
    pub fn kinds(&self) -> Vec<PartsKind> {
        let mut of: BTreeMap<&str, Vec<PartsTile>> = BTreeMap::new();
        for (id, part) in self.index.parts.iter().filter(|(_, part)| is_placed(part)) {
            of.entry(&part.category).or_default().push(self.plain(id, part));
        }
        let kinds = self.kinds.iter().map(|(kind, varieties)| {
            let varieties = varieties.iter().filter_map(|variety| {
                let id = format!("{kind}/{variety}");
                let mut parts = of.remove(id.as_str())?;
                parts.sort_by(|one, other| one.title.cmp(&other.title));
                Some(PartsVariety { title: variety_title(variety), id, parts })
            });
            PartsKind { id: kind.clone(), title: kind_title(kind), varieties: varieties.collect() }
        });
        kinds.filter(|kind| !kind.varieties.is_empty()).collect()
    }

    /// The parts that the words mean, best first, each with the choices that the words make: “M3 screw 12” has its thread and its
    /// length.
    pub fn find(&self, query: String) -> Vec<PartsTile> {
        let mut question = Vec::with_capacity(2 * query.len());
        part_question(query.as_bytes(), |sign| question.push(sign));
        let question = String::from_utf8_lossy(&question).into_owned();
        let found = self.search.find(&Asked { query: &question, limit: Some(10), ..Asked::default() });
        let asked = part_asked_words(question.as_bytes());
        let tile = |id: &str| {
            let part = self.index.parts.get(id).filter(|part| is_placed(part))?;
            let plain = self.plain(id, part);
            let Some(sheet) = self.read(id) else { return Some(plain) };
            // A number that the part is called by is no size of it, as in a 2020 profile.
            let names: Vec<_> = part.words.iter().chain([&part.name]).flat_map(|name| part_words(name.as_bytes())).collect();
            let supply = meant(&sheet, &asked, &names);
            if supply.picks.is_empty() && supply.values.is_empty() {
                return Some(plain);
            }
            let shown = shown(&plain.part, &sheet, supply, None);
            Some(PartsTile { title: shown.title, detail: shown.designation.unwrap_or(plain.detail), values: shown.values, ..plain })
        };
        found.iter().filter_map(|found| tile(&found.part)).collect()
    }

    /// One part with these values. Those that do not fit are left out, and the part's own stand in their place.
    pub fn sheet(&self, part: String, values: Vec<ParameterOverride>) -> Option<PartsSheet> {
        let sheet = self.read(part.strip_prefix(APP_LIBRARY)?.strip_prefix('/')?)?;
        Some(shown(&part, &sheet, supply(&sheet, &values), None))
    }

    /// The same after one of them was set to something else. A value that the part does not come in changes nothing, and the answer
    /// says why. A choice that takes others away has the part's own in their place.
    pub fn choose(&self, part: String, values: Vec<ParameterOverride>, name: String, literal: String) -> Option<PartsSheet> {
        let sheet = self.read(part.strip_prefix(APP_LIBRARY)?.strip_prefix('/')?)?;
        let mut wanted = values.clone();
        wanted.retain(|one| one.name != name);
        let others = supply(&sheet, &wanted);
        wanted.push(ParameterOverride { name: name.clone(), literal });
        let given = pairs(&wanted);
        let (supply, notes) = datasheet::supply_of_values(&sheet, &given);
        let (picks, held) = fitting(&sheet, supply.picks.clone(), supply.values.clone());
        if picks.iter().chain(&held).any(|(one, _)| *one == name) {
            return Some(shown(&part, &sheet, Supply { picks, values: held, ..Supply::default() }, None));
        }
        // Against the other choices as they stand, or what is said would be about those.
        let only: Vec<_> = supply.picks.into_iter().filter(|(one, _)| *one == name || others.picks.iter().any(|(kept, _)| kept == one)).collect();
        let value = supply.values.into_iter().filter(|(one, _)| *one == name).collect();
        let told = datasheet::used(String::new(), part.clone(), &sheet, Supply { picks: only, values: value, ..Supply::default() }, &notes, Vec::new());
        let refused = told.faults.first().map(|fault| sentence(&fault.said)).unwrap_or_else(|| "It does not come in this size.".to_owned());
        Some(shown(&part, &sheet, self::supply(&sheet, &values), Some(refused)))
    }
}

impl PartsPage {
    fn plain(&self, id: &str, part: &Indexed) -> PartsTile {
        PartsTile {
            part: format!("{APP_LIBRARY}/{id}"),
            kind: kind_of(&part.category).to_owned(),
            title: part.name.clone(),
            detail: [for_person(&part.summary), part.standard.join(", "), variety_title(part.category.rsplit('/').next().unwrap_or_default())]
                .into_iter()
                .find(|words| !words.is_empty())
                .unwrap_or_default(),
            values: Vec::new(),
        }
    }

    fn read(&self, id: &str) -> Option<Arc<Sheet>> {
        self.index.parts.get(id)?;
        if let Some(sheet) = self.sheets.lock().unwrap_or_else(PoisonError::into_inner).get(id) {
            return Some(Arc::clone(sheet));
        }
        let folder = self.folder.clone();
        let read = move |path: &str| std::fs::read(folder.join(path.strip_prefix(APP_LIBRARY)?.strip_prefix('/')?)).ok();
        let sheet = Arc::new(datasheet::open(&format!("{APP_LIBRARY}/{id}/{DATASHEET}"), read).ok()?);
        self.sheets.lock().unwrap_or_else(PoisonError::into_inner).insert(id.to_owned(), Arc::clone(&sheet));
        Some(sheet)
    }
}

/// Code that only other parts read is nothing to place.
fn is_placed(part: &Indexed) -> bool {
    part.made != crate::protocol::PART_CODE
}

fn kind_of(category: &str) -> &str {
    category.split('/').next().unwrap_or_default()
}

fn pairs(values: &[ParameterOverride]) -> Vec<(String, String)> {
    values.iter().map(|one| (one.name.clone(), one.literal.clone())).collect()
}

type Given = Vec<(String, PartValue<String>)>;

/// What of these fits together.
fn fitting(sheet: &Sheet, mut picks: Given, mut values: Given) -> (Given, Given) {
    let (count, held) = part_fitting(sheet, &mut picks, &mut values);
    picks.truncate(count);
    values.truncate(held);
    (picks, values)
}

/// What of these values fits.
fn supply(sheet: &Sheet, values: &[ParameterOverride]) -> Supply {
    let (supply, _) = datasheet::supply_of_values(sheet, &pairs(values));
    let (picks, values) = fitting(sheet, supply.picks, supply.values);
    Supply { picks, values, ..Supply::default() }
}

/// What the words choose: a label of each choice first, and then a number of each size that comes only in some. A size that takes
/// any number between two ends takes a number that is left when it is the only such size, because else nobody knows which is meant, and
/// when the part is not called by it.
fn meant(sheet: &Sheet, asked: &[Vec<u8>], names: &[Vec<u8>]) -> Supply {
    let mut used = 0;
    let (mut picks, mut values, mut seen) = (Vec::new(), Vec::new(), Vec::new());
    loop {
        let choice = part_chosen(sheet, &picks);
        let Some((set, _)) = sheet.in_force(&choice).find(|(set, _)| !seen.contains(&set.name)) else { break };
        seen.push(set.name.clone());
        let words = |label: &PartValue<String>| if let PartValue::Text(label) = label { part_words(label.as_bytes()) } else { Vec::new() };
        let labels: Vec<_> = set.labels.iter().map(words).collect();
        picks.extend(part_meant(asked, &mut used, &labels).map(|at| (set.name.clone(), set.labels[at].clone())));
    }
    let choice = part_chosen(sheet, &picks);
    let sizes: Vec<_> = sheet.says(&choice).into_iter().flat_map(|says| &says.declared).filter(|one| one.free && one.kind == crate::protocol::PartKind::Number).collect();
    for one in sizes.iter().filter(|one| one.among.is_some()) {
        let among = one.among.as_deref().unwrap_or_default();
        let labels: Vec<_> = among.iter().map(|ticks| part_words(datasheet::number(*ticks).to_string().as_bytes())).collect();
        values.extend(part_meant(asked, &mut used, &labels).map(|at| (one.name.clone(), PartValue::Number(among[at]))));
    }
    let mut ranged = sizes.iter().filter(|one| one.among.is_none());
    if let (Some(one), None) = (ranged.next(), ranged.next()) {
        let number = |word: &Vec<u8>| std::str::from_utf8(word).ok()?.parse().ok().and_then(crate::protocol::part_ticks);
        let numbers: Vec<(Vec<u8>, i64)> = asked.iter().filter(|word| !names.contains(word)).filter_map(|word| Some((word.clone(), number(word)?))).collect();
        let labels: Vec<_> = numbers.iter().map(|(word, _)| vec![word.clone()]).collect();
        values.extend(part_meant(asked, &mut used, &labels).map(|at| (one.name.clone(), PartValue::Number(numbers[at].1))));
    }
    let (picks, values) = fitting(sheet, picks, values);
    Supply { picks, values, ..Supply::default() }
}

/// A sheet with values that fit.
fn shown(part: &str, sheet: &Sheet, supply: Supply, refused: Option<String>) -> PartsSheet {
    let says = sheet.says(&part_chosen(sheet, &supply.picks));
    let controls = part_controls(sheet, &supply);
    let used = datasheet::used(String::new(), part.to_owned(), sheet, supply, &Notes::new(), Vec::new());
    let given = used.supply.picks.iter().chain(&used.supply.values);
    let values = given.filter_map(|(name, value)| Some(ParameterOverride { name: name.clone(), literal: datasheet::literal(value)? })).collect();
    let mut facts = Vec::new();
    let mut fact = |title: &str, value: Option<String>, link: Option<String>| {
        facts.extend(value.filter(|value| !value.is_empty()).map(|value| PartsFact { title: title.to_owned(), value, link }));
    };
    let card = &used.card;
    fact("Standard", Some(card.standard.join(", ")), None);
    fact("Maker", card.maker.clone(), None);
    fact("Maker’s number", card.mpn.clone(), None);
    fact("Weight", used.mass.filter(|mass| *mass > 0.0).map(grams), None);
    for shop in suppliers(&card.lines) {
        fact("Where to buy", Some(shop.name), shop.link);
    }
    fact("Drawn by", card.author.clone(), None);
    fact("Licence", card.licence.clone(), None);
    PartsSheet {
        part: part.to_owned(),
        kind: kind_of(&card.category).to_owned(),
        title: card.name.clone(),
        summary: says.map(|says| for_person(&says.summary)).unwrap_or_default(),
        designation: card.designation.clone(),
        controls,
        values,
        facts,
        refused,
    }
}

/// `3.2 g`, with three digits at most.
fn grams(kilograms: f64) -> String {
    let grams = kilograms * 1000.0;
    let places = if grams >= 100.0 { 0 } else if grams >= 10.0 { 1 } else { 2 };
    let text = format!("{grams:.places$}");
    let text = if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.') } else { &text };
    format!("{text} g")
}

/// Somebody who sells a part.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq)]
pub struct PartsShop {
    /// With its own number of the part.
    pub name: String,
    pub link: Option<String>,
}

/// The suppliers in lines such as `shop:sku`.
pub(crate) fn suppliers(lines: &[(String, String)]) -> Vec<PartsShop> {
    let mut all: Vec<(&str, [Option<&str>; 3])> = Vec::new();
    for (line, value) in lines {
        let Some((shop, field)) = line.rsplit_once(':') else { continue };
        let Some(at) = ["name", "sku", "url"].iter().position(|one| *one == field) else { continue };
        let place = all.iter().position(|(one, _)| *one == shop).unwrap_or_else(|| {
            all.push((shop, [None; 3]));
            all.len() - 1
        });
        all[place].1[at] = Some(value);
    }
    let shop = |(id, [name, sku, url]): (&str, [Option<&str>; 3])| PartsShop {
        name: [Some(name.map_or_else(|| name_words(id), str::to_owned)), sku.map(str::to_owned)].into_iter().flatten().collect::<Vec<_>>().join(", "),
        // Only what opens in a browser.
        link: url.filter(|url| url.starts_with("https://")).map(str::to_owned),
    };
    all.into_iter().map(shop).collect()
}

/// The sentences of a summary that are not about where its axes are, which only the assistant needs. A letter that is explained in
/// brackets is no axis, as for a recess H (Phillips) or Z (Pozidriv).
fn for_person(summary: &str) -> String {
    let is_about_axes = |sentence: &&str| {
        let ends = |at: usize| sentence[..at].chars().next_back().is_none_or(|sign| !sign.is_alphanumeric());
        sentence.char_indices().any(|(at, sign)| {
            let rest = &sentence[at + sign.len_utf8()..];
            matches!(sign, 'X' | 'Y' | 'Z') && ends(at) && !rest.starts_with(char::is_alphanumeric) && !rest.starts_with(" (")
        })
    };
    let kept: Vec<&str> = summary.split_inclusive(". ").filter(|sentence| !is_about_axes(sentence)).map(str::trim).collect();
    kept.join(" ")
}

/// What stands before the first colon or semicolon of what a parameter is called, and the explanation after it.
pub(crate) fn heading(doc: &str) -> (Option<String>, Option<String>) {
    let Some((title, rest)) = doc.split_once([':', ';']) else { return (Some(doc.to_owned()).filter(|doc| !doc.is_empty()), None) };
    (Some(title.trim().to_owned()), Some(sentence(rest.trim())))
}

/// With a capital at the front and a full stop at the end.
pub(crate) fn sentence(words: &str) -> String {
    let mut letters = words.chars();
    let whole: String = letters.next().map(|first| first.to_uppercase().chain(letters).collect()).unwrap_or_default();
    if whole.is_empty() || whole.ends_with(['.', '?', '!']) { whole } else { format!("{whole}.") }
}

/// What people call a kind.
fn kind_title(kind: &str) -> String {
    match kind {
        "motion" => "Linear motion".to_owned(),
        "transmission" => "Gears, belts and couplings".to_owned(),
        "actuators" => "Motors".to_owned(),
        "structure" => "Bars and profiles".to_owned(),
        "power" => "Batteries".to_owned(),
        "thermal" => "Cooling".to_owned(),
        "enclosure" => "For enclosures".to_owned(),
        "machines" => "For machines".to_owned(),
        _ => name_words(kind),
    }
}

/// What people call a variety. Its id says too little by itself where the kind says the rest.
fn variety_title(variety: &str) -> String {
    let title = match variety {
        "inserts" => "Threaded inserts",
        "retaining" => "Retaining rings",
        "keys" => "Shaft keys",
        "rods" => "Threaded rods",
        "supports" => "Board supports",
        "ball" => "Ball bearings",
        "linear" => "Linear bearings",
        "plain" => "Plain bearings",
        "blocks" => "Bearing blocks",
        "steppers" => "Stepper motors",
        "motors" => "DC motors",
        "mounts" => "Motor brackets",
        "stock" => "Bars, tubes and sheets",
        "compression" => "Compression springs",
        "rings" => "Sealing rings",
        "packages" => "Chips",
        "controls" => "Dials",
        "indicators" => "Lights",
        "cells" => "Battery cells",
        "holders" => "Battery holders",
        "sinks" => "Heat sinks",
        "glands" => "Cable glands",
        "needle" => "Needle bearings",
        "thrust" => "Thrust bearings",
        _ => return name_words(&variety.replace('-', "_")),
    };
    title.to_owned()
}

/// Why a change of parts was refused, for a person. `named` says what they call a part.
pub(crate) fn refusal_words(refusal: &PartsRefusal, named: &dyn Fn(&str) -> String) -> String {
    let part = named(&refusal.part);
    let other = refusal.other.as_deref().map_or_else(|| "something else".to_owned(), |other| match refusal.why {
        // Here it is a thing of the project and no part.
        PartsWhy::Used => user(other),
        _ => format!("“{}”", named(other)),
    });
    match refusal.why {
        PartsWhy::NotThere => format!("The catalogue does not have “{part}” any more."),
        PartsWhy::NotHeld => format!("“{part}” is not in this project."),
        PartsWhy::Own => format!("“{part}” is yours in this project already."),
        PartsWhy::Moves => format!("{} would have to be updated as well. Update them together.", sentence(&other).trim_end_matches('.')),
        PartsWhy::Older => format!("“{part}” was added with a newer version of Rev0. Update the app first."),
        PartsWhy::Differs => format!("This project has another “{part}”. Nothing was changed."),
        PartsWhy::Open => format!("“{part}” needs {other} as this project does not have it. Update them together."),
        PartsWhy::Circle => format!("“{part}” would be made of itself."),
        PartsWhy::TooMany => "That is too much to add at once.".to_owned(),
        PartsWhy::Needed => format!("{} needs it. Take that away first.", sentence(&other).trim_end_matches('.')),
        PartsWhy::Used => format!("{} is made of it. Take that away first.", sentence(&other).trim_end_matches('.')),
        PartsWhy::Lost => format!("Nobody has “{part}” as it was any more. Make it yours instead."),
        PartsWhy::Unreadable => "What this project says of its parts cannot be read. Go back to an earlier version of it.".to_owned(),
        PartsWhy::Damaged => format!("“{part}” in this app is damaged. Install the app again."),
        PartsWhy::Unsound => format!("“{part}” is not finished in the project it comes from, so it cannot be taken into another one yet."),
    }
}

/// What is made of a part, by its name in words. Where only a file says it, it has no name for a person.
pub(crate) fn user(by: &str) -> String {
    if by.contains(['/', '\\']) || crate::reads::model_path(by.to_owned()).is_some() {
        return "something in the model".to_owned();
    }
    format!("“{}”", name_words(by))
}
