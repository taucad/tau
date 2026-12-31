//! The words of the parts that a search reads: of the app's library, of the project's own parts and of the libraries it names.
//!
//! Nothing here decides: what a word is, what it counts and which parts are given is in `protocol/part_search.rs`.

use std::collections::BTreeMap;

use super::index::{Index, Indexed};
use crate::protocol::{
    PartWordPlace, part_asked_words, part_find, part_of_category, part_of_standard, part_name_asked, part_ranked, part_word_score, part_words,
};

/// What is asked for.
#[derive(Clone, Copy, Debug, Default)]
pub struct Asked<'a> {
    pub query: &'a str,
    /// A kind, `fasteners`, or a kind and its variety, `fasteners/screws`.
    pub category: Option<&'a str>,
    pub standard: Option<&'a str>,
    /// Five when nobody says, and never more than ten.
    pub limit: Option<usize>,
}

/// A part that answers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub library: String,
    pub part: String,
    /// To compare with others and for nothing else (`part_ranked`).
    pub score: u32,
}

/// The libraries that are searched together, by name.
#[derive(Debug, Default)]
pub struct Search {
    libraries: BTreeMap<String, Vec<Entry>>,
}

#[derive(Debug)]
struct Entry {
    part: String,
    category: String,
    standards: Vec<Vec<Vec<u8>>>,
    /// What it is called, each by its words.
    names: Vec<Vec<Vec<u8>>>,
    /// Whether it is the one that is meant among equals.
    usual: bool,
    /// Each word once, at the place where it counts most.
    words: Vec<(Vec<u8>, PartWordPlace)>,
}

impl Search {
    /// Takes in a library as it is now, in place of what was known of the library of that name.
    pub fn put(&mut self, index: &Index) {
        let entries = index.parts.iter().map(|(id, part)| Entry::new(id, part)).collect();
        self.libraries.insert(index.library.clone(), entries);
    }

    /// Forgets a library that the project no longer names.
    pub fn remove(&mut self, library: &str) {
        self.libraries.remove(library);
    }

    /// The parts that answer, best first. Two of one score are in the order of their ids, and then of their libraries.
    pub fn find(&self, asked: &Asked) -> Vec<Found> {
        let words = part_asked_words(asked.query.as_bytes());
        let standard = asked.standard.map(|standard| part_words(standard.as_bytes()));
        let entries = self.libraries.iter().flat_map(|(library, entries)| entries.iter().map(move |entry| (library, entry)));
        let scored = entries
            .filter(|(_, entry)| {
                asked.category.is_none_or(|category| part_of_category(entry.category.as_bytes(), category.as_bytes()))
                    && standard.as_ref().is_none_or(|asked| entry.standards.iter().any(|one| part_of_standard(one, asked)))
            })
            .map(|(library, entry)| ((&entry.part, library), entry.score(&words)));
        part_find(scored, asked.limit)
            .into_iter()
            .flatten()
            .map(|((part, library), score)| Found { library: library.clone(), part: part.clone(), score })
            .collect()
    }
}

impl Entry {
    fn new(id: &str, part: &Indexed) -> Self {
        let names: Vec<&str> = [id, &part.name].into_iter().chain(part.words.iter().chain(&part.standard).map(String::as_str)).collect();
        let mut words = Vec::new();
        let mut add = |place, text: &str| words.extend(part_words(text.as_bytes()).into_iter().map(|word| (word, place)));
        names.iter().for_each(|name| add(PartWordPlace::Name, name));
        for parameter in &part.parameters {
            parameter.labels.iter().for_each(|label| add(PartWordPlace::Label, label));
            parameter.choices.iter().for_each(|number| add(PartWordPlace::Label, &number.to_string()));
            add(PartWordPlace::About, &parameter.doc);
            add(PartWordPlace::About, &parameter.name);
        }
        add(PartWordPlace::About, &part.category);
        add(PartWordPlace::About, part.maker.as_deref().unwrap_or_default());
        words.sort_unstable();
        words.dedup_by(|later, first| later.0 == first.0);
        words.shrink_to_fit();
        Self {
            part: id.to_owned(),
            category: part.category.clone(),
            standards: part.standard.iter().map(|standard| part_words(standard.as_bytes())).collect(),
            names: names.iter().map(|name| part_words(name.as_bytes())).collect(),
            usual: part.usual,
            words,
        }
    }

    fn score(&self, asked: &[Vec<u8>]) -> u32 {
        let known = || self.words.iter().map(|(word, place)| (word.as_slice(), *place));
        let name = self.names.iter().map(|name| part_name_asked(name, asked)).max().unwrap_or(0);
        part_ranked(asked.iter().map(|word| part_word_score(word, known())).sum(), name, self.usual)
    }
}
