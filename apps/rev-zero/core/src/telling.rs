//! What one agent reads of the others: who there is to write to, and what was said in another conversation.
//!
//! Nothing here decides: `protocol/roster.rs` says which messages may be read, how many, and which sessions are named.

use crate::asking::holds_quote;
use crate::protocol::{MOST_NAMED, MOST_READ, TitleMeans, USUALLY_READ, heard_room, is_among_latest, last_alike, others_may_read, read_back, shows_number, title_means};

/// The longest part of one message that another agent reads, and that is kept of what the person wrote, in characters.
const LONGEST: usize = 3_000;
const LONGEST_HEARD: usize = 2_000;
/// The longest line about a session.
const LINE: usize = 200;

/// How many messages of another conversation an agent reads when it does not say, for the description of its tool.
#[uniffi::export]
pub fn usually_read() -> u32 {
    USUALLY_READ as u32
}

/// The same at most.
#[uniffi::export]
pub fn most_read() -> u32 {
    MOST_READ as u32
}

fn first(words: &str, most: usize) -> Option<&str> {
    words.char_indices().nth(most).map(|(end, _)| &words[..end])
}

/// A session, as others are told of it.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct NamedFact {
    pub number: u32,
    pub title: String,
    /// Its role and its state, by the names that agents know.
    pub role: String,
    pub state: String,
    pub is_halted: bool,
    /// The line about it.
    pub line: String,
    /// When it changed last, in milliseconds since 1970.
    pub changed: u64,
    /// The model that answers in it, by the name the person reads. `None`: the agent is told nothing of it.
    #[uniffi(default = None)]
    pub model: Option<String>,
    /// The number of the open thread that took its work over, for a resolved one.
    #[uniffi(default = None)]
    pub replaced_by: Option<u32>,
}

/// Such as: 3 “Suspension” (thread, idle, Opus 5.6): 3 of 3 tasks · The springs are in.
#[uniffi::export]
pub fn named_line(session: NamedFact) -> String {
    let NamedFact { number, title, role, state, is_halted, line, model, replaced_by, .. } = session;
    let halted = if is_halted { ", interrupted by the person" } else { "" };
    let model = model.map(|name| format!(", {name}")).unwrap_or_default();
    let replaced = replaced_by.map(|other| format!(", work goes on in {other}")).unwrap_or_default();
    format!("{number} “{title}” ({role}, {state}{halted}{replaced}{model}): {}", first(&line, LINE).unwrap_or(&line))
}

/// What a title means to an agent that names a session by it.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum TitleNamed {
    Nobody,
    /// The session at this place of `titles`.
    One { place: u32 },
    /// Several have the title. The agent is told so and names one by its number.
    Several,
}

fn alike(title: &str, titles: &[String]) -> Vec<bool> {
    let title = title.trim().to_lowercase();
    titles.iter().map(|one| one.trim().to_lowercase() == title).collect()
}

/// Which of the sessions with these titles an agent means by a title (`title_means`). Never the first or the last of
/// several by chance.
#[uniffi::export]
pub fn title_named(title: String, titles: Vec<String>) -> TitleNamed {
    match title_means(&alike(&title, &titles)) {
        TitleMeans::Nobody => TitleNamed::Nobody,
        TitleMeans::Several => TitleNamed::Several,
        TitleMeans::One { place } => u32::try_from(place).map_or(TitleNamed::Nobody, |place| TitleNamed::One { place }),
    }
}

/// Whether a session's number stands beside its title where the person reads it (`shows_number`): exactly when another
/// session in sight has the same title. `titles` are those in sight, with its own.
#[uniffi::export]
pub fn number_shown(title: String, titles: Vec<String>) -> bool {
    shows_number(&alike(&title, &titles))
}

/// The others, for the start of a turn. `None` when there are none.
#[uniffi::export]
pub fn roster_words(sessions: Vec<NamedFact>) -> Option<String> {
    let changed: Vec<u64> = sessions.iter().map(|one| one.changed).collect();
    let there = sessions.len();
    let named = sessions.into_iter().enumerate().filter(|(place, _)| is_among_latest(&changed, *place, MOST_NAMED));
    let lines: Vec<String> = named.map(|(_, one)| named_line(one)).collect();
    if lines.is_empty() {
        return None;
    }
    let more = match there - lines.len() {
        0 => String::new(),
        left => format!("\n{left} older ones are left out. list_agents shows them."),
    };
    Some(format!("<sessions>\n{}{more}\n</sessions>", lines.join("\n")))
}

/// Who said something, for an agent that reads it elsewhere.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum ToldBy {
    /// The agent whose conversation it is.
    Itself,
    App,
    Person,
    Main,
    Session { title: String },
}

impl std::fmt::Display for ToldBy {
    fn fmt(&self, to: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Itself => to.write_str("It"),
            Self::App => to.write_str("The app"),
            Self::Person => to.write_str("The person"),
            Self::Main => to.write_str("The main conversation"),
            Self::Session { title } => write!(to, "“{title}”"),
        }
    }
}

/// A question of another session, where an agent reads it in this conversation.
#[uniffi::export]
pub fn asked_elsewhere(title: String, question: String) -> String {
    format!("(From the app: “{title}” asked: {question})")
}

/// The one that was started last for the same work, going by its title. `titles` are those of the same role that the agent
/// started, in their order.
#[uniffi::export]
pub fn namesake(title: String, titles: Vec<String>) -> Option<u32> {
    let title = title.trim().to_lowercase();
    let alike: Vec<bool> = titles.iter().map(|one| one.to_lowercase() == title).collect();
    last_alike(&alike).and_then(|place| u32::try_from(place).ok())
}

/// A message of a conversation, as another agent is told of it.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct ToldFact {
    pub speaker: ToldBy,
    pub words: String,
    /// It was said to a model on this device.
    pub stays_here: bool,
}

/// The newest messages of a conversation. `head` says whose it is, `tasks` are its own, and `below` the lines of those that
/// it started.
#[uniffi::export]
pub fn transcript_words(head: String, tasks: Vec<String>, chat: Vec<ToldFact>, asked: Option<i64>, below: Vec<String>) -> String {
    let chat: Vec<ToldFact> = chat.into_iter().filter(|one| others_may_read(one.stays_here)).collect();
    let left = chat.len() - read_back(asked, chat.len());
    let mut lines = vec![head];
    lines.extend(tasks);
    if left > 0 {
        lines.push(format!("({left} earlier messages are left out.)"));
    }
    lines.extend(chat.into_iter().skip(left).map(|one| match first(&one.words, LONGEST) {
        Some(words) => format!("{}: {words} …", one.speaker),
        None => format!("{}: {}", one.speaker, one.words),
    }));
    if !below.is_empty() {
        lines.push(format!("It started:\n{}", below.join("\n")));
    }
    lines.join("\n")
}

/// Something the person wrote to an agent since a question was asked.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct HeardFact {
    pub to: u32,
    pub words: String,
}

/// The same with one more.
#[uniffi::export]
pub fn heard_more(mut heard: Vec<HeardFact>, new: HeardFact) -> Vec<HeardFact> {
    if !new.words.is_empty() {
        heard.drain(..heard_room(heard.len()).min(heard.len()));
        let words = first(&new.words, LONGEST_HEARD).unwrap_or(&new.words).to_owned();
        heard.push(HeardFact { to: new.to, words });
    }
    heard
}

/// Whether the person wrote these words to that agent since the question was asked. So an agent that answers for them has to
/// show where they said it.
#[uniffi::export]
pub fn heard_quote(heard: Vec<HeardFact>, quote: Option<String>, agent: u32) -> bool {
    quote.is_some_and(|quote| heard.iter().any(|one| one.to == agent && holds_quote(&one.words, &quote)))
}
