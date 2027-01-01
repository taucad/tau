//! Writing what a project says of its pieces, for the person's taps and for the assistant alike. Nothing here decides: this finds
//! the pieces that a name means, and `protocol/bom_say.rs` says what becomes of their facts.

use std::collections::{BTreeSet, HashMap, HashSet};

use super::file::{BomRefusal, Facts, bom_picks, row_name, selector};
use super::{Project, gather};
use crate::listing;
use crate::names::name_words;
use crate::protocol::{BOM_NOBODY, BomAbout, PART_WAYS, PartWay, bom_about, bom_count};
use crate::ways::Ways;

/// What something is said of.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum BomSubject {
    /// Pieces of the model: by the names that the list has for them, by that of a thing that holds several, or by what a person
    /// calls all copies, such as `Rafter`.
    Pieces { names: Vec<String> },
    /// Something that the file names itself, such as `target:Shed saw`.
    Fact { about: String },
}

/// One thing to say.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BomEdit {
    pub of: BomSubject,
    /// `None` takes back everything that is said of it. `name` gives a machine, a supplier or a purchase another name, and whatever
    /// goes to it goes along.
    pub word: Option<String>,
    /// `None` takes the word back.
    pub value: Option<String>,
}

/// What came of it.
#[derive(uniffi::Enum, Clone, Debug, PartialEq)]
pub enum BomSaid {
    /// It was all said already.
    Same,
    /// What `bom.json` is to hold. `None` when it is not needed.
    File { bytes: Option<Vec<u8>> },
    Refused { why: BomRefusal },
}

/// What facts may be about in these models, as the file writes it. Told from the plan alone, without a shape.
fn known(project: &Project) -> HashSet<String> {
    let all = gather(&project.models);
    let names = all.order.iter().cloned().chain(all.used.iter().map(|used| used.name.clone()));
    names.flat_map(|name| [selector(BomAbout::Row, &row_name(&name)), selector(BomAbout::Piece, &name)]).collect()
}

/// What `before` has pieces for and `after` has none, though its file still says something of them: see
/// [`SceneHost::bom_lost`](crate::SceneHost::bom_lost).
pub(crate) fn lost(before: &Project, after: &Project) -> Vec<String> {
    let is_whole = |project: &Project| project.gaps.is_empty() && project.models.iter().all(|model| model.plan.errors.is_empty());
    let (Ok(facts), true) = (Facts::read(after.file.as_deref()), is_whole(after)) else { return Vec::new() };
    let (had, has) = (known(before), known(after));
    let gone = facts.abouts().filter(|(about, _)| had.contains(*about) && !has.contains(*about));
    gone.map(|(about, _)| {
        let said: Vec<String> = facts.said(about).map(|(word, value)| format!("{word} “{value}”")).collect();
        format!("{about} ({})", said.join(", "))
    })
    .collect()
}

/// The words of a piece.
const WORDS: [&str; 6] = ["to", "way", "note", "sku", "url", "pack"];

/// The pieces that a name means: one of them, all in a thing, or all that people call so.
fn meant<'a>(name: &str, names: &[&'a str], things: &HashMap<&'a str, &'a str>) -> Vec<&'a str> {
    let all = |is: &dyn Fn(&str) -> bool| names.iter().copied().filter(|one| is(one)).collect::<Vec<_>>();
    let exact = all(&|one| one == name);
    if !exact.is_empty() {
        return exact;
    }
    let inside = all(&|one| things.get(one).is_some_and(|thing| crate::warehouse::datasheet::is_at(name, thing)) && !name.is_empty());
    if !inside.is_empty() {
        return inside;
    }
    let words = name_words(name).to_lowercase();
    let alone = all(&|one| name_words(listing::own(one)).to_lowercase() == words);
    if !alone.is_empty() {
        return alone;
    }
    all(&|one| name_words(listing::unnumbered(one)).to_lowercase() == words)
}

pub(crate) fn say(project: &Project, edits: &[BomEdit]) -> BomSaid {
    match written(project, edits) {
        Ok(None) => BomSaid::Same,
        Ok(Some(bytes)) => BomSaid::File { bytes },
        Err(why) => BomSaid::Refused { why },
    }
}

fn written(project: &Project, edits: &[BomEdit]) -> Result<Option<Option<Vec<u8>>>, BomRefusal> {
    let before = Facts::read(project.file.as_deref()).map_err(|why| BomRefusal::Unread { why })?;
    let mut facts = before.clone();
    let all = gather(&project.models);
    let ways = Ways { design: project.design, picked: bom_picks(project.file.clone()) };
    // Which things are lines needs no shape.
    let needed = listing::needed(&[], &all.drawn, &all.used, &|_| None, &ways);
    let units: Vec<&Vec<String>> = needed.iter().flat_map(|needed| &needed.line.units).collect();
    let mut names: Vec<&str> = all.order.iter().map(String::as_str).collect();
    for name in units.iter().filter_map(|unit| unit.first()) {
        if !all.groups.contains_key(name) {
            names.push(name);
        }
    }
    let things: HashMap<&str, &str> = names.iter().map(|name| (*name, all.groups.get(*name).map_or(*name, |group| group.thing.as_str()))).collect();
    let unit_of: HashMap<&str, usize> = units.iter().enumerate().flat_map(|(at, unit)| unit.iter().map(move |name| (name.as_str(), at))).collect();
    let spoken: Vec<&str> = units.iter().filter_map(|unit| unit.first()).map(String::as_str).collect();

    let mut unknown: Vec<String> = Vec::new();
    for BomEdit { of, word, value } in edits {
        let value = value.as_deref().map(str::trim).filter(|value| !value.is_empty());
        match of {
            BomSubject::Fact { about } => {
                let about = about.trim();
                let Some((kind, at)) = bom_about(about.as_bytes()) else { return Err(BomRefusal::Unclear { word: "about".to_owned(), value: about.to_owned() }) };
                match word.as_deref() {
                    // Everything that goes to one that is no more would be told as missing, and the person took it away on purpose.
                    None => facts.forget(about),
                    Some(_) if about.len() == at || (kind, &about[at..]) == (BomAbout::Target, BOM_NOBODY) => return Err(BomRefusal::Unclear { word: "about".to_owned(), value: about.to_owned() }),
                    Some("name") if matches!(kind, BomAbout::Target | BomAbout::Extra) => {
                        let new = value.filter(|new| (kind, *new) != (BomAbout::Target, BOM_NOBODY) && facts.rename(kind, &about[at..], new));
                        new.ok_or_else(|| BomRefusal::Unclear { word: "name".to_owned(), value: value.unwrap_or_default().to_owned() })?;
                    }
                    Some(word) => {
                        check(Some(kind), word, value)?;
                        facts.set(about.to_owned(), word, value.map(str::to_owned));
                    }
                }
            }
            BomSubject::Pieces { names: called } => {
                let mut pieces: BTreeSet<&str> = BTreeSet::new();
                for name in called {
                    let found = meant(name, &names, &things);
                    if found.is_empty() {
                        unknown.push(name.clone());
                    }
                    pieces.extend(found);
                }
                let words: Vec<&str> = word.as_deref().map_or(WORDS.to_vec(), |word| vec![word]);
                let clears = word.is_none();
                for word in words {
                    check(None, word, value)?;
                    // A thing of several that are drawn is spoken of by its first. How it is made is asked of each.
                    let is_way = word == "way";
                    let mut about: BTreeSet<&str> = BTreeSet::new();
                    for name in &pieces {
                        match unit_of.get(name) {
                            Some(at) if is_way => about.extend(units[*at].iter().map(String::as_str)),
                            Some(at) => about.extend(units[*at].first().map(String::as_str)),
                            None => about.extend([*name]),
                        }
                    }
                    let mut all: Vec<&str> = if is_way { names.clone() } else { spoken.clone() };
                    all.extend(about.iter().filter(|name| !spoken.contains(name) && !is_way));
                    facts.say(&all, &|name| about.contains(name), word, value.filter(|_| !clears));
                }
            }
        }
    }
    if !unknown.is_empty() {
        return Err(BomRefusal::NoPiece { names: unknown });
    }
    if facts == before {
        return Ok(None);
    }
    facts.write(&before).map(Some)
}

/// Whether the word takes this value. What another app or a person's hand wrote is read more kindly.
fn check(about: Option<BomAbout>, word: &str, value: Option<&str>) -> Result<(), BomRefusal> {
    let Some(value) = value else { return Ok(()) };
    let is_way = || PartWay::named(value).is_some();
    let is_good = match (about, word) {
        (_, "pack" | "count") => bom_count(value.as_bytes()).is_some(),
        (_, "url") => value.starts_with("https://"),
        (None, "way") => is_way(),
        (None, word) => WORDS.contains(&word),
        (Some(BomAbout::Target), "kind") => value == "machine" || value == "supplier",
        (Some(BomAbout::Target), word) => PART_WAYS.iter().any(|way| way.word() == word) && value == "yes",
        (Some(BomAbout::Way), word) => word == "to",
        (Some(BomAbout::Piece | BomAbout::Row), "way") => is_way(),
        (Some(_), word) => ["to", "note", "sku", "unit"].contains(&word),
    };
    if is_good { Ok(()) } else { Err(BomRefusal::Unclear { word: word.to_owned(), value: value.to_owned() }) }
}
