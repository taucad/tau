//! Writing what a project says of its pieces, for the person's taps and for the assistant alike. Nothing here decides: which words
//! there are, which pieces a name means and what becomes of their facts is in `protocol/bom_say.rs`. This looks up the pieces and
//! hands them over, all of a row at once, which `core/examples/bill.rs` holds it to.

use std::collections::{BTreeSet, HashMap, HashSet};

use super::file::{BomRefusal, Facts, row_name, selector};
use super::{Gathered, Project, gather, item_name, speaker, unseen};
use crate::listing;
use crate::names::name_words;
use crate::protocol::{BOM_NOBODY, BomAbout, BomCalled, BomValue, PART_WAYS, PartWay, bom_about, bom_count, bom_meant, bom_takes};
use crate::warehouse::datasheet::is_at;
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

/// Whether all of it could be looked at.
fn is_whole(project: &Project) -> bool {
    project.gaps.is_empty() && project.models.iter().all(|model| unseen(&model.plan).next().is_none())
}

/// What `before` has pieces for and `after` has none, though its file still says something of them: see
/// [`SceneHost::bom_lost`](crate::SceneHost::bom_lost).
pub(crate) fn lost(before: &Project, after: &Project) -> Option<Vec<String>> {
    if !is_whole(after) {
        return None;
    }
    let Ok(facts) = Facts::read(after.file.as_deref()) else { return Some(Vec::new()) };
    let (had, has) = (known(before), known(after));
    let gone = facts.abouts().filter(|(about, _)| had.contains(*about) && !has.contains(*about));
    let told = gone.map(|(about, _)| {
        let said: Vec<String> = facts.said(about).map(|(word, value)| format!("{word} “{value}”")).collect();
        format!("{about} ({})", said.join(", "))
    });
    Some(told.collect())
}

/// The words of a piece.
const WORDS: [&str; 6] = ["to", "way", "note", "sku", "url", "pack"];
/// Those of them that are on an order, which for a part of the library is the same wherever it is used.
const ORDERED: [&str; 3] = ["sku", "url", "pack"];

pub(crate) fn say(project: &Project, edits: &[BomEdit]) -> BomSaid {
    match written(project, edits) {
        Ok(None) => BomSaid::Same,
        Ok(Some(bytes)) => BomSaid::File { bytes },
        Err(why) => BomSaid::Refused { why },
    }
}

/// A thing that is got as one.
struct Unit {
    /// What is drawn of it itself.
    names: Vec<String>,
    /// What it goes by in facts.
    speaker: String,
    /// What its order goes by, for a part of the library.
    item: Option<String>,
}

/// Who can be spoken of, as the facts have them by now: the way of a thing says whether the things in it are got too.
struct Spoken<'a> {
    all: &'a Gathered<'a>,
    units: Vec<Unit>,
    unit_of: HashMap<String, usize>,
    /// Everything that is drawn, and every use of a part of the library, counted or not.
    names: Vec<String>,
}

impl<'a> Spoken<'a> {
    fn of(project: &Project, all: &'a Gathered<'a>, facts: &Facts) -> Self {
        let ways = Ways { design: project.design, picked: facts.picks() };
        // Which things are lines needs no shape.
        let needed = listing::needed(&[], &all.drawn, &all.used, &|_| None, &ways);
        let mut units = Vec::new();
        for needed in needed {
            let item = needed.package.as_ref().map(|(used, _)| selector(BomAbout::Item, &item_name(used)));
            units.extend(needed.line.units.into_iter().map(|names| Unit { speaker: speaker(all, &names).to_owned(), names, item: item.clone() }));
        }
        let (mut unit_of, mut names) = (HashMap::new(), all.order.clone());
        for (at, unit) in units.iter().enumerate() {
            for name in unit.names.iter().chain([&unit.speaker]) {
                unit_of.insert(name.clone(), at);
                if !all.groups.contains_key(name) && !names.contains(name) {
                    names.push(name.clone());
                }
            }
        }
        for used in &all.used {
            if !all.groups.contains_key(&used.name) && !names.contains(&used.name) {
                names.push(used.name.clone());
            }
        }
        Self { all, units, unit_of, names }
    }

    /// The pieces that a name means ([`bom_meant`]).
    fn meant(&self, name: &str) -> Vec<&str> {
        let words = name_words(name).to_lowercase();
        let is_called = |own: &str| name_words(own).to_lowercase() == words;
        let called: Vec<Option<BomCalled>> = self.names.iter().map(|one| {
            let group = self.all.groups.get(one);
            if one == name {
                return Some(BomCalled::Itself);
            }
            if !name.is_empty() && is_at(name, group.map_or(one, |group| &group.thing)) {
                return Some(BomCalled::Within);
            }
            let own = group.and_then(|group| group.title.as_deref()).unwrap_or_else(|| listing::own(one));
            if is_called(listing::without_number(own)) {
                return Some(BomCalled::Copies);
            }
            is_called(own).then_some(BomCalled::Alone)
        }).collect();
        let mut meant = vec![false; called.len()];
        bom_meant(&called, &mut meant);
        self.names.iter().zip(meant).filter(|(_, is_meant)| *is_meant).map(|(one, _)| one.as_str()).collect()
    }

    /// Says a word of pieces, each of which the model has.
    fn say(&self, facts: &mut Facts, pieces: &BTreeSet<String>, word: &str, value: Option<&str>) {
        // How a thing of several that are drawn is made is asked of each. Anything else is said of it once.
        let is_way = word == "way";
        let mut about: BTreeSet<&str> = BTreeSet::new();
        for name in pieces {
            match self.unit_of.get(name).map(|at| &self.units[*at]) {
                Some(Unit { item: Some(item), .. }) if ORDERED.contains(&word) => facts.set(item.clone(), word, value.map(str::to_owned)),
                Some(unit) if is_way => about.extend(unit.names.iter().map(String::as_str)),
                Some(unit) => _ = about.insert(&unit.speaker),
                None => _ = about.insert(name),
            }
        }
        // Every piece that a fact could be about, so that a word for some of a row is never taken for one for all of it.
        let is_spoken = |name: &&str| is_way || self.unit_of.get(*name).is_none_or(|at| self.units[*at].speaker == *name);
        let all: Vec<&str> = self.names.iter().map(String::as_str).filter(is_spoken).collect();
        facts.say(&all, &|name| about.contains(name), word, value);
    }
}

fn written(project: &Project, edits: &[BomEdit]) -> Result<Option<Option<Vec<u8>>>, BomRefusal> {
    let before = Facts::read(project.file.as_deref()).map_err(|why| BomRefusal::Unread { why })?;
    let mut facts = before.clone();
    let all = gather(&project.models);
    let mut spoken = Spoken::of(project, &all, &facts);
    let mut unknown: Vec<String> = Vec::new();
    for BomEdit { of, word, value } in edits {
        let value = value.as_deref().map(str::trim).filter(|value| !value.is_empty());
        match of {
            BomSubject::Fact { about } => say_fact(&mut facts, about.trim(), word.as_deref(), value)?,
            BomSubject::Pieces { names } => {
                let mut pieces: BTreeSet<String> = BTreeSet::new();
                for name in names {
                    let found = spoken.meant(name);
                    if found.is_empty() {
                        unknown.push(name.clone());
                    }
                    pieces.extend(found.into_iter().map(str::to_owned));
                }
                match word.as_deref() {
                    Some(word) => {
                        check(BomAbout::Piece, word, value)?;
                        spoken.say(&mut facts, &pieces, word, value);
                    }
                    // What is written on the order of a part of the library is not of this use of it alone.
                    None => {
                        let own: BTreeSet<String> = pieces.iter().filter(|name| spoken.unit_of.get(*name).is_none_or(|at| spoken.units[*at].item.is_none())).cloned().collect();
                        WORDS.iter().for_each(|word| spoken.say(&mut facts, if ORDERED.contains(word) { &own } else { &pieces }, word, None));
                    }
                }
            }
        }
        if word.as_deref().is_none_or(|word| word == "way") {
            spoken = Spoken::of(project, &all, &facts);
        }
    }
    if !unknown.is_empty() {
        return Err(BomRefusal::NoPiece { names: unknown, is_sure: is_whole(project) });
    }
    if facts == before {
        return Ok(None);
    }
    facts.write(&before).map(Some)
}

/// Says something of what the file names itself.
fn say_fact(facts: &mut Facts, about: &str, word: Option<&str>, value: Option<&str>) -> Result<(), BomRefusal> {
    let unclear = |word: &str, value: &str| BomRefusal::Unclear { word: word.to_owned(), value: value.to_owned() };
    let Some((kind, at)) = bom_about(about.as_bytes()) else { return Err(unclear("about", about)) };
    let is_named = matches!(kind, BomAbout::Target | BomAbout::Extra);
    // A person who wrote a space before a name did not mean another name.
    let (name, about) = if is_named { (about[at..].trim(), selector(kind, about[at..].trim())) } else { (&about[at..], about.to_owned()) };
    let is_word_for_none = |name: &str| (kind, name) == (BomAbout::Target, BOM_NOBODY);
    // The first word of each. Any other could come after somebody took it away, and would make half of one.
    let is_first = matches!((kind, word), (BomAbout::Target, Some("kind")) | (BomAbout::Extra, Some("count"))) && value.is_some();
    if is_named && !is_first && !facts.knows(&about) {
        return if value.is_none() && word.is_some() { Ok(()) } else { Err(BomRefusal::NoSuch { name: name.to_owned() }) };
    }
    match word {
        // What was given to it by name says that it is gone. What only went there as usual does not need it any more.
        None => {
            facts.forget(&about);
            if kind == BomAbout::Target {
                for way in PART_WAYS {
                    if facts.of(BomAbout::Way, way.word(), "to") == Some(name) {
                        facts.set(selector(BomAbout::Way, way.word()), "to", None);
                    }
                }
            }
        }
        Some(_) if is_word_for_none(name) => return Err(BomRefusal::Taken { name: name.to_owned() }),
        Some(word) if name.is_empty() && is_named => return Err(unclear(word, "")),
        Some("name") if is_named => {
            let new = value.ok_or_else(|| unclear("name", ""))?;
            if is_word_for_none(new) || !facts.rename(kind, name, new) {
                return Err(BomRefusal::Taken { name: new.to_owned() });
            }
        }
        Some(word) => {
            if kind == BomAbout::Way && PartWay::named(name).is_none() {
                return Err(unclear("way", name));
            }
            // Without its first word it would be half of one. All of it can be taken away.
            if value.is_none() && matches!((kind, word), (BomAbout::Target, "kind") | (BomAbout::Extra, "count")) {
                return Err(unclear(word, ""));
            }
            check(kind, word, value)?;
            facts.set(about, word, value.map(str::to_owned));
        }
    }
    Ok(())
}

/// Whether the word is one of these and takes this value ([`bom_takes`]). What another app or a person's hand wrote is read more
/// kindly, and any word can be taken back.
fn check(about: BomAbout, word: &str, value: Option<&str>) -> Result<(), BomRefusal> {
    let Some(value) = value else { return Ok(()) };
    let is_good = bom_takes(about, word).is_some_and(|holds| match holds {
        BomValue::Text => true,
        BomValue::Count => bom_count(value.as_bytes()).is_some(),
        BomValue::Link => value.starts_with("https://"),
        BomValue::Way => PartWay::named(value).is_some(),
        BomValue::Kind => value == "machine" || value == "supplier",
        BomValue::Yes => value == "yes",
    });
    if is_good { Ok(()) } else { Err(BomRefusal::Unclear { word: word.to_owned(), value: value.to_owned() }) }
}
