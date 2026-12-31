//! Which parts answer to some words, best first (docs/decisions/warehouse.md, D722).
//!
//! A text is cut into words. Each word that was asked for counts by where a part has it, a part's score is the sum, and the
//! parts that score anything are given by score and then by id. `warehouse/search.rs` keeps the words of the parts.
//!
//! Letters are the 26 of ASCII, and every other sign stands between words: `4×16` is two words, and so is `4-16`.

/// Where a part has a word, the one that counts most first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum PartWordPlace {
    /// Its name, another name for it, its standard or its id.
    Name,
    /// The label of a choice, such as M4, or a number that can be chosen.
    Label,
    /// Its category, its maker or what one of its parameters is.
    About,
}

/// How many parts are given when nobody says how many.
const USUAL: usize = 5;
/// And how many at most.
pub const PART_FIND_MOST: usize = 10;

/// Words that name nothing, so that a question is not answered by them. The list is closed and is not to be fitted to questions:
/// articles, prepositions, conjunctions, pronouns, the forms of be, do, have, can, will, shall, may and must, and the unit that
/// every size has. They are compared with words as `part_words` gives them, so `this` and `does`, which lose their `s`, are asked
/// for after all.
const EMPTY_WORDS: &[&str] = &[
    "a", "an", "the", //
    "of", "for", "to", "in", "on", "at", "by", "with", "from", "into", "onto", "off", "out", "over", "under", "through",
    "between", "against", "about", "as", "up", "down", //
    "and", "or", "but", "nor", "so", "if", "than", "then", "that", "which", "who", "whose", "what", "where", "when", "how", //
    "i", "me", "my", "we", "us", "our", "you", "your", "he", "him", "his", "she", "her", "it", "its", "they", "them", "their",
    "this", "these", "those", //
    "is", "are", "was", "were", "be", "been", "being", "am", "do", "does", "did", "done", "have", "has", "had", "can", "could",
    "will", "would", "shall", "should", "may", "might", "must", //
    "not", "no", "mm",
];

/// Where the word that begins at `from` ends. A decimal is one word (`2.5`, `m2.5`) and ends with its digits, so `2.5mm` is
/// the word `2.5` and the word `mm`.
fn word_end(text: &[u8], from: usize) -> usize {
    let run = |from: usize, of: fn(&u8) -> bool| from + text[from..].iter().take_while(|sign| of(sign)).count();
    let end = run(from, u8::is_ascii_alphanumeric);
    match text[from..].get(end - from..) {
        Some([b'.', next, ..]) if next.is_ascii_digit() && end > from && text[end - 1].is_ascii_digit() => {
            run(end + 1, u8::is_ascii_digit)
        }
        _ => end,
    }
}

/// The first word of a text as it is written there, and the text after it. One longer than three letters loses the `s` that ends
/// it after a letter, so that screws are a screw.
pub fn part_next_word(text: &[u8]) -> Option<(&[u8], &[u8])> {
    let from = text.iter().position(u8::is_ascii_alphanumeric)?;
    let end = word_end(text, from);
    let word = match &text[from..end] {
        [one @ .., before, b's' | b'S'] if one.len() > 1 && before.is_ascii_alphabetic() => &text[from..end - 1],
        word => word,
    };
    Some((word, &text[end..]))
}

/// The words of a text in lower case, in the order they stand.
pub fn part_words(mut text: &[u8]) -> Vec<Vec<u8>> {
    let mut words = Vec::new();
    while let Some((word, rest)) = part_next_word(text) {
        words.push(word.to_ascii_lowercase());
        text = rest;
    }
    words
}

/// The words of a question that a part can answer to.
pub fn part_asked_words(question: &[u8]) -> Vec<Vec<u8>> {
    let mut words = part_words(question);
    words.retain(|word| !EMPTY_WORDS.iter().any(|empty| empty.as_bytes() == word.as_slice()));
    words
}

/// What a word of `letters` letters that was asked for counts, in half points. `whole` is whether the part has the word itself
/// and not only one that begins with it.
pub fn part_word_counts(place: PartWordPlace, whole: bool, letters: usize) -> u32 {
    let half = match place {
        PartWordPlace::Name => 3,
        PartWordPlace::Label => 2,
        PartWordPlace::About => 1,
    };
    match (whole, letters) {
        (true, _) => 2 * half,
        (false, 3..) => half,
        (false, _) => 0,
    }
}

/// What one word that was asked for counts for a part with these words, in half points: by the best place that has it, and only
/// where none has it by the best place with a word that begins with it.
pub fn part_word_score<'a>(asked: &[u8], known: impl IntoIterator<Item = (&'a [u8], PartWordPlace)>) -> u32 {
    let (mut itself, mut begun) = (0, 0);
    for (word, place) in known {
        if word == asked {
            itself = itself.max(part_word_counts(place, true, asked.len()));
        } else if word.starts_with(asked) {
            begun = begun.max(part_word_counts(place, false, asked.len()));
        }
    }
    if itself > 0 { itself } else { begun }
}

/// How many words a name has that was asked for whole, and nought for any other. A cap screw is asked for by `M4 cap screw`, and a
/// hex cap screw is not, though both have every word of it. A name of one word is none: every question for a rod has it. The longest
/// of a part's names counts.
pub fn part_name_asked<Word: PartialEq>(name: &[Word], asked: &[Word]) -> usize {
    if name.len() > 1 && name.iter().all(|word| asked.contains(word)) { name.len() } else { 0 }
}

/// The score with that length behind it, and behind that whether the part is the usual one of its kind: the words decide, among
/// equals the name, and only among equals in both the usual one. So `M3 washer` gives a plain washer and not the one whose id comes
/// first.
pub fn part_ranked(score: u32, name: usize, usual: bool) -> u32 {
    let behind = 2 * name.min(NAME_RANKS as usize - 1) as u32 + u32::from(usual);
    score.saturating_mul(2 * NAME_RANKS).saturating_add(if score == 0 { 0 } else { behind })
}

/// No name that anybody asks for has more words.
const NAME_RANKS: u32 = 16;

/// The best of the parts, each an id and its score: the higher score first, and the lower id first among equals. There are as
/// many as were asked for, five when nobody said, and never more than ten. A part that scores nothing is not among them. The
/// order they come in does not matter, and the places after the last are empty.
pub fn part_find<Id: Ord>(parts: impl IntoIterator<Item = (Id, u32)>, limit: Option<usize>) -> [Option<(Id, u32)>; PART_FIND_MOST] {
    let limit = limit.unwrap_or(USUAL).min(PART_FIND_MOST);
    let mut best = [const { None }; PART_FIND_MOST];
    for part in parts {
        best = part_find_step(best, limit, part);
    }
    best
}

/// The best of those from before and one more part. Each place keeps the better of what it has and the part that comes by, and
/// the other goes on to the next.
pub fn part_find_step<Id: Ord>(
    mut best: [Option<(Id, u32)>; PART_FIND_MOST],
    limit: usize,
    mut part: (Id, u32),
) -> [Option<(Id, u32)>; PART_FIND_MOST] {
    if part.1 == 0 {
        return best;
    }
    for at in 0..limit {
        match best[at].take() {
            None => {
                best[at] = Some(part);
                break;
            }
            Some(kept) if (kept.1, &part.0) > (part.1, &kept.0) => best[at] = Some(kept),
            Some(kept) => {
                best[at] = Some(part);
                part = kept;
            }
        }
    }
    best
}

/// Whether a part of `category`, `<kind>/<variety>`, is of what was asked for: a kind, or a kind and its variety.
pub fn part_of_category(category: &[u8], asked: &[u8]) -> bool {
    category.strip_prefix(asked).is_some_and(|rest| matches!(rest, [] | [b'/', ..]))
}

/// Whether a standard, by its words, is the one asked for. `ISO 7380` is also `ISO 7380-1`.
pub fn part_of_standard(standard: &[Vec<u8>], asked: &[Vec<u8>]) -> bool {
    asked.iter().all(|word| standard.contains(word))
}
