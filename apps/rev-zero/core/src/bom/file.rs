//! `bom.json`, a file of the model's: what a project says of its pieces, its purchases and who makes or sells them
//! (docs/decisions/bill-of-materials.md, D1022 to D1025).
//!
//! It holds facts: what one is about, a word and a text. One fact is what is read, written and merged, so a word that this
//! version does not know stays in it. Nothing here decides: which fact holds, and what may be written, is in
//! `protocol/bom_say.rs`, and how two of these files are brought together in `git/merge.rs`.

use std::collections::{BTreeMap, HashMap};

use serde_json::{Map, Value};

use crate::protocol::{BOM_NOBODY, BOM_WITHIN, BomAbout, PartWay, bom_about, bom_escaped, bom_has_room, bom_is_short, bom_row_name, bom_said, bom_say, bom_word};
use crate::shared;

pub(crate) const FILE: &str = "bom.json";
const SCHEMA: u64 = 1;

/// A name that `write` gives the bytes of, all of which come from texts.
fn written(write: impl FnOnce(&mut Vec<u8>)) -> String {
    let mut bytes = Vec::new();
    write(&mut bytes);
    String::from_utf8_lossy(&bytes).into_owned()
}

/// What facts know a piece by. `within` is what its own file calls it, where an assembly takes all of that file as one part.
pub(crate) fn piece_name(thing: &str, within: Option<&str>) -> String {
    within.map_or_else(|| thing.to_owned(), |within| format!("{thing}{BOM_WITHIN}{within}"))
}

pub(crate) fn row_name(piece: &str) -> String {
    written(|bytes| bom_row_name(piece.as_bytes(), |byte| bytes.push(byte)))
}

/// One name of several texts.
pub(crate) fn joined<'a>(texts: impl IntoIterator<Item = &'a str>) -> String {
    written(|bytes| {
        for (at, text) in texts.into_iter().enumerate() {
            if at > 0 {
                bytes.push(b'|');
            }
            bom_escaped(text.as_bytes(), |byte| bytes.push(byte));
        }
    })
}

/// What a fact is about, as the file writes it: `piece:/Lid`.
pub(crate) fn selector(about: BomAbout, name: &str) -> String {
    format!("{}:{name}", String::from_utf8_lossy(bom_word(about)))
}

/// Why the file's facts are not in the list.
#[derive(uniffi::Enum, Clone, Copy, Debug, PartialEq, Eq)]
pub enum BomUnread {
    /// A newer app wrote it.
    Newer,
    /// It is not a table of facts.
    Broken,
}

/// Why nothing was written.
#[derive(uniffi::Enum, Clone, Debug, PartialEq, Eq)]
pub enum BomRefusal {
    Unread { why: BomUnread },
    /// The file is full.
    Full,
    /// A name or a text is too long.
    Long,
    /// The model has no piece of these names. `is_sure` is false when some of it could not be looked at, which may have them.
    NoPiece { names: Vec<String>, is_sure: bool },
    /// The project has no machine, supplier or purchase of this name.
    NoSuch { name: String },
    /// There is one of this name already, or it is the word for nobody.
    Taken { name: String },
    /// The word does not take this value, or there is no such word for it.
    Unclear { word: String, value: String },
}

/// The facts of a project.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct Facts {
    /// All of the file, in its order.
    file: Map<String, Value>,
}

impl Facts {
    /// Without a file there are no facts.
    pub fn read(bytes: Option<&[u8]>) -> Result<Self, BomUnread> {
        let Some(bytes) = bytes else { return Ok(Self::default()) };
        let file = shared::object(bytes).ok_or(BomUnread::Broken)?;
        match file.get("schema").map(Value::as_u64) {
            None | Some(Some(0..=SCHEMA)) => {}
            Some(Some(_)) => return Err(BomUnread::Newer),
            Some(None) => return Err(BomUnread::Broken),
        }
        if file.get("facts").is_some_and(|facts| !facts.is_object()) {
            return Err(BomUnread::Broken);
        }
        Ok(Self { file })
    }

    fn table(&self) -> Option<&Map<String, Value>> {
        self.file.get("facts")?.as_object()
    }

    fn at(&self, selector: &str, word: &str) -> Option<&str> {
        self.table()?.get(selector)?.get(word)?.as_str()
    }

    pub fn of(&self, about: BomAbout, name: &str, word: &str) -> Option<&str> {
        self.at(&selector(about, name), word)
    }

    /// What holds for a piece.
    pub fn of_piece(&self, piece: &str, word: &str) -> Option<String> {
        let own = |about, name: &str| self.of(about, name, word).map(str::to_owned);
        bom_said(&own(BomAbout::Piece, piece), &own(BomAbout::Row, &row_name(piece)))
    }

    /// Everything that there are facts about, in the order of the file: the whole selector, its kind and its name.
    pub fn abouts(&self) -> impl Iterator<Item = (&str, Option<(BomAbout, &str)>)> {
        self.table().into_iter().flatten().map(|(selector, _)| {
            let about = bom_about(selector.as_bytes()).and_then(|(about, at)| Some((about, selector.get(at..)?)));
            (selector.as_str(), about)
        })
    }

    /// Whether anything is said of it.
    pub fn knows(&self, selector: &str) -> bool {
        self.table().is_some_and(|facts| facts.contains_key(selector))
    }

    /// The words that are said of something.
    pub fn said(&self, selector: &str) -> impl Iterator<Item = (&str, &str)> {
        let words = self.table().and_then(|facts| facts.get(selector)).and_then(Value::as_object);
        words.into_iter().flatten().filter_map(|(word, value)| Some((word.as_str(), value.as_str()?)))
    }

    fn count(&self) -> usize {
        self.table().map_or(0, |facts| facts.values().filter_map(Value::as_object).map(Map::len).sum())
    }

    /// Writes one fact, or takes it away.
    pub fn set(&mut self, selector: String, word: &str, value: Option<String>) {
        if !self.file.get("facts").is_some_and(Value::is_object) {
            if value.is_none() {
                return;
            }
            self.file.insert("schema".into(), SCHEMA.into());
            self.file.insert("facts".into(), Map::new().into());
        }
        let Some(facts) = self.file.get_mut("facts").and_then(Value::as_object_mut) else { return };
        match value {
            Some(value) => {
                let said = facts.entry(selector).or_insert_with(|| Map::new().into());
                if !said.is_object() {
                    *said = Map::new().into();
                }
                if let Some(said) = said.as_object_mut() {
                    said.insert(word.to_owned(), value.into());
                }
            }
            None => {
                let is_empty = facts.get_mut(&selector).and_then(Value::as_object_mut).is_some_and(|said| {
                    said.shift_remove(word);
                    said.is_empty()
                });
                if is_empty {
                    facts.shift_remove(&selector);
                }
            }
        }
    }

    /// Says a word of some of the `pieces`, which are all that the model has, and of no other ([`bom_say`]).
    pub fn say(&mut self, pieces: &[&str], is_meant: &dyn Fn(&str) -> bool, word: &str, value: Option<&str>) {
        let mut rows: BTreeMap<String, Vec<&str>> = BTreeMap::new();
        for piece in pieces {
            let row = rows.entry(row_name(piece)).or_default();
            if !row.contains(piece) {
                row.push(piece);
            }
        }
        for (name, pieces) in rows {
            let meant: Vec<bool> = pieces.iter().map(|piece| is_meant(piece)).collect();
            if !meant.contains(&true) {
                continue;
            }
            let row_at = selector(BomAbout::Row, &name);
            let own_at: Vec<String> = pieces.iter().map(|piece| selector(BomAbout::Piece, piece)).collect();
            let before: Vec<Option<String>> = own_at.iter().map(|at| self.at(at, word).map(str::to_owned)).collect();
            let row_before = self.at(&row_at, word).map(str::to_owned);
            let (mut own, mut row) = (before.clone(), row_before.clone());
            bom_say(&mut own, &mut row, &meant, value.map(str::to_owned));
            for ((at, before), now) in own_at.into_iter().zip(before).zip(own) {
                if before != now {
                    self.set(at, word, now);
                }
            }
            if row_before != row {
                self.set(row_at, word, row);
            }
        }
    }

    /// Everything about something, gone.
    pub fn forget(&mut self, selector: &str) {
        if let Some(facts) = self.file.get_mut("facts").and_then(Value::as_object_mut) {
            facts.shift_remove(selector);
        }
    }

    /// Another name for a machine, a supplier or a purchase, with all that goes to it. False when there is no such one, or one of the
    /// new name already.
    pub fn rename(&mut self, about: BomAbout, old: &str, new: &str) -> bool {
        let (from, to) = (selector(about, old), selector(about, new));
        let Some(facts) = self.file.get_mut("facts").and_then(Value::as_object_mut) else { return false };
        if from == to {
            return facts.contains_key(&from);
        }
        if facts.contains_key(&to) {
            return false;
        }
        let Some(said) = facts.shift_remove(&from) else { return false };
        facts.insert(to, said);
        if about == BomAbout::Target {
            for given in facts.values_mut().filter_map(|said| said.get_mut("to")).filter(|given| given.as_str() == Some(old)) {
                *given = new.into();
            }
        }
        true
    }

    /// The file, and `None` for one that says nothing and is not needed. `before` is what it was made from.
    pub fn write(self, before: &Self) -> Result<Option<Vec<u8>>, BomRefusal> {
        if !bom_has_room(before.count(), self.count()) {
            return Err(BomRefusal::Full);
        }
        let is_new = |selector: &str, word: &str, value: &str| before.at(selector, word) != Some(value);
        for (selector, _) in self.abouts() {
            if self.said(selector).any(|(word, value)| is_new(selector, word, value) && !bom_is_short(selector.len(), word.len(), Some(value.len()))) {
                return Err(BomRefusal::Long);
            }
        }
        Ok((!is_bare(&self.file)).then(|| shared::text(&Value::Object(self.file))))
    }
}

/// Three states of the facts as they are brought together word by word: each has an entry for everything that one of them speaks
/// of, so that one side can take words away that another adds to.
pub(crate) fn evened(sides: [Facts; 3]) -> [Value; 3] {
    let mut all: Vec<String> = Vec::new();
    for (selector, _) in sides.iter().flat_map(Facts::abouts) {
        if !all.iter().any(|known| known == selector) {
            all.push(selector.to_owned());
        }
    }
    sides.map(|Facts { mut file }| {
        file.entry("schema").or_insert(SCHEMA.into());
        let facts = file.entry("facts").or_insert_with(|| Map::new().into());
        if let Value::Object(facts) = facts {
            for selector in &all {
                facts.entry(selector.clone()).or_insert_with(|| Map::new().into());
            }
        }
        file.into()
    })
}

/// What was brought together, without the entries that say nothing. `None` when nothing is left.
pub(crate) fn unevened(mut file: Value) -> Option<Value> {
    if let Some(facts) = file.get_mut("facts").and_then(Value::as_object_mut) {
        facts.retain(|_, said| said.as_object().is_none_or(|said| !said.is_empty()));
    }
    let is_bare = file.as_object().is_some_and(is_bare);
    (!is_bare).then_some(file)
}

/// Whether a file says nothing at all.
fn is_bare(file: &Map<String, Value>) -> bool {
    file.iter().all(|(key, value)| key == "schema" || key == "facts" && value.as_object().is_some_and(Map::is_empty))
}

impl Facts {
    /// See [`bom_picks`].
    pub fn picks(&self) -> HashMap<String, PartWay> {
        let is_of_pieces = |about: Option<(BomAbout, &str)>| matches!(about, Some((BomAbout::Piece | BomAbout::Row, _)));
        let picks = self.abouts().filter(|(_, about)| is_of_pieces(*about));
        picks.filter_map(|(selector, _)| Some((selector.to_owned(), PartWay::named(self.at(selector, "way")?)?))).collect()
    }
}

/// How pieces and rows of them are made, as the file says, by what it is about (`piece:/Lid`), for [`Ways`](crate::Ways). A word
/// that this version does not know is passed over (D615).
#[uniffi::export]
pub fn bom_picks(file: Option<Vec<u8>>) -> HashMap<String, PartWay> {
    Facts::read(file.as_deref()).map(|facts| facts.picks()).unwrap_or_default()
}

/// What is not the same in two states of the file, in words for the person, such as `Rafter: Carpenter, and there Shed saw`.
#[uniffi::export]
pub fn bom_differences(here: Option<Vec<u8>>, there: Option<Vec<u8>>) -> Vec<String> {
    let (Ok(here), Ok(there)) = (Facts::read(here.as_deref()), Facts::read(there.as_deref())) else { return Vec::new() };
    let mut told = Vec::new();
    for (selector, about) in here.abouts().chain(there.abouts().filter(|(selector, _)| here.said(selector).next().is_none())) {
        let Some((about, name)) = about else { continue };
        let words = here.said(selector).map(|(word, _)| word).chain(there.said(selector).map(|(word, _)| word).filter(|word| here.at(selector, word).is_none()));
        for word in words {
            let (one, other) = (here.at(selector, word), there.at(selector, word));
            if one != other {
                let of = |value: Option<&str>| value.map_or("nothing", |value| if word == "to" && value == BOM_NOBODY { "nobody" } else { value }).to_owned();
                told.push(format!("{}: {}, and there {}", about_words(about, name), of(one), of(other)));
            }
        }
    }
    told.dedup();
    told
}

/// What a fact is about, as a person calls it: `Lid` for `piece:/Box/Lid`. Empty for a model without named parts.
#[uniffi::export]
pub fn bom_title(about: &str) -> String {
    bom_about(about.as_bytes()).and_then(|(kind, at)| Some(about_words(kind, about.get(at..)?))).unwrap_or_default()
}

/// What a fact is about, as a person calls it.
pub(crate) fn about_words(about: BomAbout, name: &str) -> String {
    match about {
        BomAbout::Piece | BomAbout::Row => match name.rsplit(['/', BOM_WITHIN]).next().unwrap_or(name) {
            // A thing of the scene goes by a number, and its name went with it.
            own if own.strip_prefix("Item").is_some_and(|number| number.len() > 12 && number.bytes().all(|byte| byte.is_ascii_digit())) => "Something that was in the scene".to_owned(),
            own => crate::names::name_words(own),
        },
        BomAbout::Way => PartWay::named(name).map_or_else(|| name.to_owned(), |way| way_words(way).to_owned()),
        // The part's own name and its values, or the material and its size.
        BomAbout::Item | BomAbout::Stock => name.split('|').map(|text| text.replace("%7C", "|").replace("%25", "%")).collect::<Vec<_>>().join(" "),
        BomAbout::Target | BomAbout::Extra => name.to_owned(),
    }
}

/// Of everything that is got in a way.
pub(crate) fn way_words(way: PartWay) -> &'static str {
    match way {
        PartWay::Printing => "Everything 3D printed",
        PartWay::Resin => "Everything resin printed",
        PartWay::SheetMetal => "Everything of sheet metal",
        PartWay::Machining => "Everything CNC machined",
        PartWay::Woodworking => "Everything made of timber",
        PartWay::Bought => "Everything bought",
    }
}

/// What facts about a piece of a build go by, such as `piece:/Lid`. `name` and `within` are those of its
/// [`Instance`](crate::Instance), and a model without named parts has an empty name.
#[uniffi::export]
pub fn bom_piece(name: Option<String>, within: Option<String>) -> String {
    selector(BomAbout::Piece, &piece_name(&name.unwrap_or_default(), within.as_deref()))
}
