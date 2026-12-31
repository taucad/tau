//! Finds the formulas in what a model or a person wrote, before anything else is read in it: Markdown would take the backslash
//! of `\(` away, and a `_` or a `|` of a formula for its own.
//!
//! Nothing here decides: `protocol/formulas.rs` says what begins and ends one. How one is drawn is in `formula_drawing.rs`, and
//! how it is said in `formula_words.rs`.

use crate::formula_words::{formula_aloud, formula_plain};
use crate::protocol::{Beside, Fence, Next, Sought, begins_formula, is_meant, sought};
use std::ops::Range;

/// A formula as it was written, without its fence.
#[derive(uniffi::Record, Clone, Debug, PartialEq, Eq, Hash)]
pub struct Formula {
    pub source: String,
    /// It has a line for itself, so its sums and fractions are large.
    pub is_display: bool,
}

/// Where a formula stands in the words, its fence included.
pub(crate) struct Found {
    pub place: Range<usize>,
    pub formula: Formula,
}

/// Stands for the first formula while the words around it are read, the next sign for the second, and so on. No font has
/// letters there, so none is lost when they are taken out of the words first.
const FIRST: u32 = 0xF_0000;
const MOST: usize = 0xFFFD;

/// Words with a sign in the place of each formula.
pub(crate) struct Taken {
    pub words: String,
    /// What stood there, with its fence.
    written: Vec<String>,
    formulas: Vec<Formula>,
}

/// A part of such words.
pub(crate) enum Part<'a> {
    Words(&'a str),
    Formula(&'a Formula),
}

impl Taken {
    pub fn from(words: &str) -> Self {
        let clean: String = words.chars().filter(|&letter| place_of(letter).is_none()).collect();
        let (mut taken, mut from) = (Taken { words: String::with_capacity(clean.len()), written: vec![], formulas: vec![] }, 0);
        for found in found(&clean).0.into_iter().take(MOST) {
            taken.words.push_str(&clean[from..found.place.start]);
            taken.words.extend(char::from_u32(FIRST + taken.formulas.len() as u32));
            taken.written.push(clean[found.place.clone()].to_string());
            taken.formulas.push(found.formula);
            from = found.place.end;
        }
        taken.words.push_str(&clean[from..]);
        taken
    }

    /// The words and the formulas in them, in their order.
    pub fn parts<'a>(&'a self, words: &'a str) -> Vec<Part<'a>> {
        let (mut parts, mut from) = (vec![], 0);
        for (start, letter) in words.char_indices() {
            let Some(formula) = place_of(letter).and_then(|place| self.formulas.get(place)) else { continue };
            if start > from {
                parts.push(Part::Words(&words[from..start]));
            }
            parts.push(Part::Formula(formula));
            from = start + letter.len_utf8();
        }
        if from < words.len() {
            parts.push(Part::Words(&words[from..]));
        }
        parts
    }

    /// The words as they were written.
    pub fn restored(&self, words: &str) -> String {
        self.with(words, |place| self.written[place].clone())
    }

    fn with(&self, words: &str, said: impl Fn(usize) -> String) -> String {
        words.chars().fold(String::with_capacity(words.len()), |mut whole, letter| {
            match place_of(letter).filter(|&place| place < self.formulas.len()) {
                Some(place) => whole.push_str(&said(place)),
                None => whole.push(letter),
            }
            whole
        })
    }
}

fn place_of(letter: char) -> Option<usize> {
    (letter as u32).checked_sub(FIRST).map(|place| place as usize).filter(|&place| place < MOST)
}

/// What a notice shows, which has only letters: `0.0254 × 9.81 ≈ 0.249 N`.
#[uniffi::export]
pub fn formulas_plain(words: String) -> String {
    let taken = Taken::from(&words);
    taken.with(&taken.words, |place| formula_plain(&taken.formulas[place]))
}

/// What a voice says of it: “0.0254 times 9.81 is about 0.249 N”.
#[uniffi::export]
pub fn formulas_aloud(words: String) -> String {
    let taken = Taken::from(&words);
    taken.with(&taken.words, |place| formula_aloud(&taken.formulas[place]))
}

/// Without a formula at its end that is only half there.
pub(crate) fn without_half_formula(words: &str) -> &str {
    let words = &words[..found(words).1.unwrap_or(words.len())];
    // Half of a sign that begins one.
    if let Some(last) = words.rfind('\\').filter(|&last| words.len() > last + 1 && "\\begin{align".starts_with(&words[last..])) {
        return &words[..last];
    }
    let signs = words.len() - words.trim_end_matches('\\').len();
    &words[..words.len() - signs % 2]
}

/// Every formula, and where one begins that has no end yet.
fn found(words: &str) -> (Vec<Found>, Option<usize>) {
    let bytes = words.as_bytes();
    let (mut all, mut at) = (vec![], 0);
    while at < bytes.len() {
        if is_line_start(words, at)
            && let Some((end, formula)) = code_block(words, at)
        {
            if let Some(formula) = formula {
                all.push(Found { place: at + indent(&words[at..])..end, formula });
            }
            at = end;
            continue;
        }
        let begun = match bytes[at] {
            b'`' => {
                at = after_code(words, at);
                continue;
            }
            b'\\' => match bytes.get(at + 1) {
                Some(b'(') => Some((Fence::Round, 2, "")),
                Some(b'[') => Some((Fence::Square, 2, "")),
                Some(b'b') => environment(&words[at..]).map(|name| (Fence::Named, 0, name)),
                // A dollar that is meant as one.
                Some(next) if next.is_ascii() => {
                    at += 2;
                    continue;
                }
                _ => None,
            },
            b'$' if bytes.get(at + 1) == Some(&b'$') => Some((Fence::Dollars, 2, "")),
            b'$' => Some((Fence::Dollar, 1, "")),
            _ => None,
        };
        let Some((fence, length, name)) = begun else {
            at += 1;
            continue;
        };
        let from = at + length;
        let end = if begins_formula(fence, beside(words[from..].chars().next())) { end(words, from, fence, name) } else { Err(false) };
        match end {
            Ok((inner, after)) if !words[from..inner].trim().is_empty() && means(fence, &words[from..inner], true) => {
                let source = lines_joined(&words[from..inner], is_quoted(words, at));
                all.push(Found { place: at..after, formula: Formula { source, is_display: fence.is_display() } });
                at = after;
            }
            Err(true) if means(fence, &words[from..], false) => return (all, Some(at)),
            _ => at = from.max(at + 1),
        }
    }
    (all, None)
}

fn means(fence: Fence, inner: &str, is_ended: bool) -> bool {
    let has_signs = inner.contains(['\\', '^', '_', '=', '{', '+', '<', '>']);
    is_meant(fence, has_signs, !inner.contains(char::is_whitespace), inner.starts_with(|first: char| first.is_ascii_digit()), is_ended)
}

/// Where what stands in the fence ends, and where the fence does. Without one, whether it may still come.
fn end(words: &str, from: usize, fence: Fence, name: &str) -> Result<(usize, usize), bool> {
    let bytes = words.as_bytes();
    let (mut at, mut depth) = (from, 0);
    while at < bytes.len() {
        let near = |fence, length: usize| Next::End {
            fence,
            before: beside(words[from..at].chars().next_back()),
            after: beside(words[at + length..].chars().next()),
        };
        let (next, length, inner) = match (bytes[at], bytes.get(at + 1)) {
            (b'\\', Some(b')')) => (near(Fence::Round, 2), 2, at),
            (b'\\', Some(b']')) => (near(Fence::Square, 2), 2, at),
            (b'\\', Some(b'b')) if fence == Fence::Named && environment(&words[at..]) == Some(name) => {
                depth += 1;
                (Next::Else, 2, at)
            }
            (b'\\', Some(b'e')) if fence == Fence::Named && words[at + 1..].strip_prefix("end{").is_some_and(|rest| rest.strip_prefix(name).is_some_and(|rest| rest.starts_with('}'))) => {
                depth -= 1;
                let length = name.len() + 6;
                (if depth == 0 { near(Fence::Named, length) } else { Next::Else }, length, at + length)
            }
            (b'\\', Some(next)) if next.is_ascii() => (Next::Else, 2, at),
            (b'$', Some(b'$')) if fence != Fence::Dollar => (near(Fence::Dollars, 2), 2, at),
            (b'$', _) => (near(Fence::Dollar, 1), 1, at),
            (b'`', _) => (Next::Tick, 1, at),
            (b'\n', _) if words[at + 1..].split('\n').next().is_some_and(|line| line.trim_matches([' ', '\t', '\r', '>']).is_empty()) && !words[at + 1..].trim_matches([' ', '\t', '\r', '\n', '>']).is_empty() => (Next::EmptyLine, 1, at),
            _ => (Next::Else, 1, at),
        };
        match sought(fence, next) {
            Sought::On => at += length,
            Sought::End => return Ok((inner, at + length)),
            Sought::Never => return Err(false),
        }
    }
    Err(true)
}

fn beside(letter: Option<char>) -> Beside {
    match letter {
        None => Beside::Nothing,
        Some(letter) if letter.is_whitespace() => Beside::Space,
        Some(letter) if letter.is_ascii_digit() => Beside::Digit,
        Some(letter) if letter.is_alphabetic() => Beside::Letter,
        Some(_) => Beside::Other,
    }
}

/// The name of an environment of formulas that begins here. Others, such as `itemize`, are no formulas.
fn environment(words: &str) -> Option<&str> {
    const NAMES: &[&str] = &["equation", "align", "aligned", "alignat", "gather", "gathered", "split", "cases", "matrix", "pmatrix", "bmatrix", "Bmatrix", "vmatrix", "Vmatrix", "array"];
    let name = words.strip_prefix("\\begin{")?.split('}').next()?;
    NAMES.contains(&name.trim_end_matches('*')).then_some(name)
}

/// Without the signs of a quote that its lines begin with when it stands in one.
fn lines_joined(inner: &str, is_quoted: bool) -> String {
    let bare = |line: &str| if is_quoted { line.trim_start_matches([' ', '\t', '>']).trim_end().to_string() } else { line.trim().to_string() };
    inner.trim().split('\n').map(bare).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("\n")
}

/// Whether the line that this place is in belongs to a quote.
fn is_quoted(words: &str, at: usize) -> bool {
    let start = words[..at].rfind('\n').map_or(0, |end| end + 1);
    words[start..].trim_start_matches([' ', '\t', '-', '*']).starts_with('>')
}

fn is_line_start(words: &str, at: usize) -> bool {
    at == 0 || words.as_bytes()[at - 1] == b'\n'
}

/// Spaces and the signs of a quote or an item of a list.
fn indent(line: &str) -> usize {
    line.len() - line.trim_start_matches([' ', '\t', '>', '-', '*']).len()
}

/// Where a block of code ends that begins with this line. One that is said to be `math` is a formula.
fn code_block(words: &str, at: usize) -> Option<(usize, Option<Formula>)> {
    let line = words[at..].split('\n').next()?;
    let bare = &line[indent(line)..];
    let sign = ["```", "~~~"].into_iter().find(|sign| bare.starts_with(sign))?;
    let kind = bare.trim_start_matches(sign.as_bytes()[0] as char).trim();
    if sign == "```" && kind.contains('`') {
        return None;
    }
    let from = (at + line.len() + 1).min(words.len());
    let mut next = from;
    for line in words[from..].split_inclusive('\n') {
        if line.trim_start_matches([' ', '\t', '>']).starts_with(sign) {
            let inner = &words[from..next];
            let is_formula = matches!(kind, "math") && !inner.trim().is_empty();
            let end = next + line.trim_end().len();
            return Some((end, is_formula.then(|| Formula { source: lines_joined(inner, is_quoted(words, at)), is_display: true })));
        }
        next += line.len();
    }
    Some((words.len(), None))
}

/// Where the code ends that begins with these signs, or the signs, when nothing ends it.
fn after_code(words: &str, at: usize) -> usize {
    let count = |from: usize| words[from..].len() - words[from..].trim_start_matches('`').len();
    let signs = count(at);
    let mut next = at + signs;
    while let Some(found) = words[next..].find(['`', '\n']) {
        next += found;
        if words[next..].starts_with('\n') {
            if words[next + 1..].trim_start_matches([' ', '\t']).starts_with('\n') {
                break;
            }
            next += 1;
            continue;
        }
        let others = count(next);
        next += others;
        if others == signs {
            return next;
        }
    }
    at + signs
}
