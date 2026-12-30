//! What was said aloud since the last request, by whom, in the order it was said, and what of it is the next request.
//!
//! Nothing here decides: which words belong where is in `protocol/said.rs`, and this keeps the words themselves.

use std::sync::{Mutex, PoisonError};

use crate::protocol::{PieceGoes, SaidLine, Speaker, WordsGo, begins_anew, is_whole, lines_join, newest_begin, persons_last, piece_goes, words_go};

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct TalkedLine {
    pub speaker: Speaker,
    pub text: String,
}

/// The person's newest words, to judge whether they were meant for the app.
#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct NewestWords {
    pub words: String,
    /// The line before them.
    pub before: Option<String>,
    /// Whether the person has said anything since the last request.
    pub has_person: bool,
}

/// A request that was spoken, and what was said before it, which goes into the project's conversation.
#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct SpokenRequest {
    pub words: String,
    pub before: Vec<TalkedLine>,
}

#[derive(Default)]
struct Talked {
    lines: Vec<Line>,
    /// Who spoke last, and until when, in milliseconds into the conversation.
    speaker: Option<Speaker>,
    until: f64,
    caption: String,
    /// The voice is saying what the project's conversation has already.
    is_repeating: bool,
}

#[derive(Clone)]
struct Line {
    speaker: Speaker,
    text: String,
    start: f64,
}

impl Line {
    fn said(&self) -> SaidLine {
        SaidLine { speaker: self.speaker, is_whole: is_whole(self.speaker, self.text.chars().count(), self.text.contains('?')) }
    }
}

fn kept(lines: &[Line]) -> Vec<TalkedLine> {
    let lines = lines.iter().map(|line| TalkedLine { speaker: line.speaker, text: line.text.trim().to_owned() });
    lines.filter(|line| !line.text.is_empty()).collect()
}

#[derive(uniffi::Object, Default)]
pub struct TalkedWords(Mutex<Talked>);

#[uniffi::export]
impl TalkedWords {
    #[uniffi::constructor]
    pub fn new() -> Self {
        Self::default()
    }

    /// Another conversation begins. What is not in the project's conversation yet stays.
    pub fn begin(&self) {
        let mut talked = self.lock();
        *talked = Talked { lines: std::mem::take(&mut talked.lines), is_repeating: talked.is_repeating, ..Talked::default() };
    }

    /// A piece arrived. Gives what is being said now, to show, or `None` when the piece belongs further back.
    pub fn hear(&self, words: &str, speaker: Speaker, from: Option<f64>, to: Option<f64>) -> Option<String> {
        let mut guard = self.lock();
        let talked = &mut *guard;
        let start = from.unwrap_or(0.0);
        let last = talked.lines.last();
        let person = persons_last(&talked.said());
        let is_late = last.is_some_and(|last| start < last.start);
        let is_empty = words.chars().all(char::is_whitespace);
        let onto = match piece_goes(last.map(|last| last.speaker), speaker, is_empty, is_late, person.is_some()) {
            PieceGoes::Now => {
                if speaker == Speaker::Person {
                    talked.is_repeating = false;
                }
                return Some(talked.now(words, speaker, start, to));
            }
            PieceGoes::OntoLast => talked.lines.last_mut(),
            PieceGoes::OntoPerson => person.and_then(|place| talked.lines.get_mut(place)),
            PieceGoes::Nowhere => None,
        };
        if let Some(line) = onto {
            line.text += words;
        }
        None
    }

    /// The voice is about to say what the project's conversation has already.
    pub fn repeats(&self) {
        self.lock().is_repeating = true;
    }

    pub fn newest(&self) -> NewestWords {
        let talked = self.lock();
        let (before, newest) = talked.lines.split_at(talked.newest());
        let words: Vec<&str> = newest.iter().filter(|line| line.speaker == Speaker::Person).map(|line| line.text.trim()).collect();
        NewestWords {
            words: words.join(" "),
            before: before.last().map(|line| line.text.trim().to_owned()),
            has_person: persons_last(&talked.said()).is_some(),
        }
    }

    /// The newest words were meant for somebody else. What the voice says to that is not kept either.
    pub fn pass_over(&self) {
        let mut talked = self.lock();
        let newest = talked.newest();
        talked.lines.truncate(newest);
        talked.is_repeating = true;
    }

    /// The person's newest words are the request. Without a project there is nowhere to keep what was said before, so all
    /// that they said is.
    pub fn take_request(&self, has_project: bool) -> SpokenRequest {
        let mut said: Vec<Line> = vec![];
        for next in std::mem::take(&mut self.lock().lines).into_iter().filter(|line| line.said().is_whole) {
            match said.last_mut() {
                Some(last) if lines_join(Some(last.speaker), next.speaker) => {
                    last.text.push(' ');
                    last.text += &next.text;
                }
                _ => said.push(next),
            }
        }
        if !has_project {
            let words: Vec<&str> = said.iter().filter(|line| line.speaker == Speaker::Person).map(|line| line.text.as_str()).collect();
            return SpokenRequest { words: words.join(" ").trim().to_owned(), before: vec![] };
        }
        let Some(last) = persons_last(&said.iter().map(Line::said).collect::<Vec<_>>()) else { return SpokenRequest::default() };
        SpokenRequest { words: said[last].text.trim().to_owned(), before: kept(&said[..last]) }
    }

    /// What was only talked about, once nothing more comes of it.
    pub fn take_rest(&self) -> Vec<TalkedLine> {
        kept(&std::mem::take(&mut self.lock().lines))
    }
}

impl TalkedWords {
    fn lock(&self) -> std::sync::MutexGuard<'_, Talked> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Talked {
    fn now(&mut self, words: &str, speaker: Speaker, start: f64, to: Option<f64>) -> String {
        // The next words after a quiet stand by themselves, with a space before them.
        let is_new = begins_anew(self.speaker, self.until, speaker, start);
        self.until = to.unwrap_or(self.until);
        self.speaker = Some(speaker);
        if is_new {
            self.caption.clear();
        }
        self.caption += words;
        let last = self.lines.last_mut();
        match (words_go(last.as_ref().map(|last| last.speaker), speaker, self.is_repeating), last) {
            (WordsGo::OntoLast, Some(last)) => {
                if is_new {
                    last.text.push(' ');
                }
                last.text += words;
            }
            (WordsGo::NotKept, _) => {}
            _ => self.lines.push(Line { speaker, text: words.to_owned(), start }),
        }
        self.caption.clone()
    }

    fn said(&self) -> Vec<SaidLine> {
        self.lines.iter().map(Line::said).collect()
    }

    /// Where the person's newest words begin.
    fn newest(&self) -> usize {
        newest_begin(&self.said())
    }
}
