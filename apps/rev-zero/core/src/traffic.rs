//! What went between one conversation and the others for one answer, by the way it is told, and what the app itself says
//! of work that ended without a word.
//!
//! Sessions stand below the one that started them. Those that were started have their names on an arc over the answer that
//! tells of them, with those the answer rests on, each session only once. Everything else that passed is summed up in a
//! line.
//!
//! Nothing here decides: which session a number means, where each thing is told and what an answer rests on is in
//! `protocol/sessions.rs`. This looks up the sessions and finds the words.

use std::collections::HashSet;

use crate::asking::is_accent;
use crate::protocol::{Doing, FinishedForm, PassedKind, PassedPlace, Told, WorkTold, finished_form, link_end, passed_place, says_threads, session_meant, stands_alone, stands_over, work_told};

/// Something that passed between two sessions, as it was written down.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct PassedFact {
    pub kind: PassedKind,
    /// Whether it went out from here, and did not come in.
    pub is_sent: bool,
    /// The number of the other one then. `0` is the project's own conversation.
    pub other: u32,
    /// What it was called then.
    pub title: String,
}

/// A session of the project.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SessionFact {
    pub number: u32,
    /// Numbers it had before.
    pub former: Vec<u32>,
    pub starter: u32,
    pub title: String,
}

/// Something an answer rests on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum RestsOn {
    /// What passed for this answer, by its place in the list.
    Passed { place: u32 },
    /// What came in before it, when nothing was said about that, by its place in that list.
    Earlier { place: u32 },
    /// A session that the answer names, by its number.
    Named { number: u32 },
}

/// The places are those in the list that was handed in.
#[derive(Clone, Debug, Default, PartialEq, uniffi::Record)]
pub struct TrafficPlaces {
    /// Came from sessions below, each once.
    pub from: Vec<RestsOn>,
    /// Were started, each once. They stay here when they have answered since.
    pub started: Vec<u32>,
    /// Everything else, in its order.
    pub beside: Vec<u32>,
}

/// What an answer says, and what came in before it since the last time something was said.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct AnswerFact {
    pub words: String,
    pub earlier: Vec<PassedFact>,
}

/// A session by any number it ever had.
fn session(sessions: &[SessionFact], number: u32) -> Option<&SessionFact> {
    let place = session_meant(number, sessions.len(), |place| sessions[place].number, |place| sessions[place].former.contains(&number))?;
    sessions.get(place)
}

/// The number it has now.
fn now(sessions: &[SessionFact], number: u32) -> u32 {
    session(sessions, number).map_or(number, |one| one.number)
}

fn is_below(sessions: &[SessionFact], other: u32, of: u32) -> bool {
    // Everything is below the project's own conversation, also what is gone.
    other != 0 && (of == 0 || session(sessions, other).is_some_and(|one| one.starter == of))
}

/// Each session once, by the first thing that passed. The places of what is left.
#[uniffi::export]
pub fn passed_once(passed: Vec<PassedFact>, sessions: Vec<SessionFact>) -> Vec<u32> {
    once(&passed, &sessions, |_| true).into_iter().map(|place| place as u32).collect()
}

fn once(passed: &[PassedFact], sessions: &[SessionFact], holds: impl Fn(&PassedFact) -> bool) -> Vec<usize> {
    let mut seen = HashSet::new();
    (0..passed.len()).filter(|&place| holds(&passed[place]) && seen.insert(now(sessions, passed[place].other))).collect()
}

/// Where each thing that passed is told. `of` is the session whose conversation it is, `0` the project's own.
///
/// An answer that says something rests on what came in for it, also earlier, when nothing was said about that, and on the
/// sessions it names. They all stand over it together, with those it started, which are named. One that only names those it
/// has just written to rests on nothing yet.
#[uniffi::export]
pub fn traffic(passed: Vec<PassedFact>, sessions: Vec<SessionFact>, of: u32, answer: Option<AnswerFact>) -> TrafficPlaces {
    let number = |fact: &PassedFact| now(&sessions, fact.other);
    let place = |fact: &PassedFact| passed_place(fact.kind, fact.is_sent, is_below(&sessions, fact.other, of));
    let starts = once(&passed, &sessions, |fact| place(fact) == PassedPlace::Started);
    let started: HashSet<u32> = starts.iter().map(|&at| number(&passed[at])).collect();
    let mut traffic = TrafficPlaces {
        from: vec![],
        started: starts.into_iter().map(|at| at as u32).collect(),
        beside: (0..passed.len()).filter(|&at| place(&passed[at]) == PassedPlace::Summed).map(|at| at as u32).collect(),
    };
    let sent: HashSet<u32> = passed.iter().filter(|fact| fact.is_sent).map(number).collect();
    let told = |number, came_in| Told { number, came_in, was_started: started.contains(&number), was_sent: sent.contains(&number) };
    let sources = |facts: &[PassedFact]| -> Vec<(u32, Told)> {
        let came_in = facts.iter().enumerate().filter(|(_, fact)| place(fact) == PassedPlace::Source);
        came_in.map(|(at, fact)| (at as u32, told(number(fact), true))).collect()
    };
    let mut all: Vec<(RestsOn, Told)> = vec![];
    // One that was started stands with those, and what it has answered since is no news.
    let own = sources(&passed).into_iter().filter(|(_, one)| !one.was_started);
    all.extend(own.map(|(place, one)| (RestsOn::Passed { place }, one)));
    if let Some(answer) = answer {
        all.extend(sources(&answer.earlier).into_iter().map(|(place, one)| (RestsOn::Earlier { place }, one)));
        let named = named(&answer.words, &sessions, !all.is_empty()).into_iter().filter(|&other| is_below(&sessions, other, of));
        all.extend(named.map(|number| (RestsOn::Named { number }, told(number, false))).collect::<Vec<_>>());
    }
    let (rests, told): (Vec<RestsOn>, Vec<Told>) = all.into_iter().unzip();
    traffic.from = rests.into_iter().enumerate().filter(|(at, _)| stands_over(&told, *at)).map(|(_, on)| on).collect();
    traffic
}

/// The sessions that an answer names with a link. A model may forget the links, so in the answer to a report their titles
/// count too.
fn named(words: &str, sessions: &[SessionFact], is_report: bool) -> Vec<u32> {
    let links: Vec<u32> = words.match_indices("](#").filter_map(|(at, open)| link_end(words[at + open.len()..].as_bytes())).filter_map(|(number, _)| number).collect();
    if links.is_empty() && is_report {
        return sessions.iter().filter(|one| has_words(words, &one.title)).map(|one| one.number).collect();
    }
    links.into_iter().filter_map(|number| session(sessions, number)).map(|one| one.number).collect()
}

/// Whether `title` stands in it as words of its own, written the same way.
fn has_words(words: &str, title: &str) -> bool {
    let is_word = |one: char| one.is_alphanumeric() || is_accent(one);
    !title.is_empty()
        && words.match_indices(title).any(|(at, _)| {
            stands_alone(words[..at].chars().next_back().map(is_word), words[at + title.len()..].chars().next().map(is_word))
        })
}

/// The assistant names a session as a link to its number, `[Lid](#3)`. Where nothing can be tapped, its name is left.
#[uniffi::export]
pub fn without_session_links(words: String) -> String {
    let (mut plain, mut rest) = (String::with_capacity(words.len()), words.as_str());
    while let Some(open) = rest.find('[') {
        plain.push_str(&rest[..open]);
        rest = &rest[open + 1..];
        let link = rest.find(']').filter(|&end| end > 0).and_then(|end| {
            let (_, length) = link_end(rest[end..].strip_prefix("](#")?.as_bytes())?;
            Some((end, end + 3 + length))
        });
        match link {
            Some((end, after)) => {
                plain.push_str(&rest[..end]);
                rest = &rest[after..];
            }
            None => plain.push('['),
        }
    }
    plain + rest
}

/// One thing that was done for a request.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct StepFact {
    pub title: String,
    pub has_failed: bool,
}

/// What the project calls the agents that work beside the assistant, one of them and several, and both as a title. No
/// screen writes any of these by itself.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct TeamWords {
    pub one: String,
    pub many: String,
    pub title: String,
    pub titles: String,
}

/// Threads or sessions, as `says_threads` has it.
#[uniffi::export]
pub fn team_words(chosen_threads: Option<bool>, has_threads: bool) -> TeamWords {
    let [one, many, title, titles] = if says_threads(chosen_threads, has_threads) {
        ["thread", "threads", "Thread", "Threads"]
    } else {
        ["session", "sessions", "Session", "Sessions"]
    };
    TeamWords { one: one.into(), many: many.into(), title: title.into(), titles: titles.into() }
}

/// “2 threads”.
#[uniffi::export]
pub fn team_count(words: TeamWords, number: u32) -> String {
    format!("{number} {}", if number == 1 { words.one } else { words.many })
}

/// What a project is doing, in words. `told` is what the assistant says that it does. `None` while there is nothing to show.
#[uniffi::export]
pub fn doing_words(doing: Doing, words: TeamWords, told: String) -> Option<String> {
    match doing {
        Doing::Nothing => None,
        Doing::OthersWork => Some(format!("Its {} are at work", words.many)),
        Doing::GetsReady => Some("Getting the model ready".into()),
        Doing::AsTold => Some(told),
    }
}

/// What was done, as the app itself can say it. Never empty. Without a team, `called` is `None`.
#[uniffi::export]
pub fn work_in_words(
    passed: Vec<PassedFact>,
    sessions: Vec<SessionFact>,
    steps: Vec<StepFact>,
    has_changed: bool,
    called: Option<TeamWords>,
) -> String {
    let is_start = |one: &&PassedFact| work_told(one.kind, one.is_sent, one.other == 0, false) == WorkTold::Started;
    let begun: HashSet<u32> = passed.iter().filter(is_start).map(|one| now(&sessions, one.other)).collect();
    // Those that are told of in one sentence, each once.
    let told = |sentence: WorkTold| -> Vec<&PassedFact> {
        if called.is_none() {
            return vec![];
        }
        let holds = |one: &PassedFact| work_told(one.kind, one.is_sent, one.other == 0, begun.contains(&now(&sessions, one.other))) == sentence;
        once(&passed, &sessions, holds).into_iter().map(|at| &passed[at]).collect()
    };
    // Each name is a link that opens its session. Many are counted.
    let names = |items: &[&PassedFact]| -> String {
        if items.len() > 4 {
            return called.as_ref().map_or_else(String::new, |word| format!("{} {}", items.len(), word.many));
        }
        let names = items.iter().map(|item| match session(&sessions, item.other) {
            Some(one) => format!("[{}](#{})", one.title, one.number),
            None => format!("“{}”", item.title),
        });
        listed(&names.collect::<Vec<_>>())
    };
    let has = |count: usize| if count == 1 { "has" } else { "have" };
    // Of those that it started just now, only that they have finished is news.
    let (started, finished) = (told(WorkTold::Started), told(WorkTold::Finished));
    let (reports, written) = (told(WorkTold::Reported), told(WorkTold::Wrote));
    let mut sentences = vec![];
    if !reports.is_empty() {
        sentences.push(format!("{} {} reported back.", names(&reports), has(reports.len())));
    }
    if !started.is_empty() {
        sentences.push(format!("I started {}.", names(&started)));
    }
    if !finished.is_empty() {
        let who = match finished_form(started.len(), finished.len()) {
            FinishedForm::Names => names(&finished),
            FinishedForm::It => "It".to_owned(),
            FinishedForm::Both => "Both".to_owned(),
            FinishedForm::All => "All of them".to_owned(),
        };
        sentences.push(format!("{who} {} finished.", has(finished.len())));
    }
    if !written.is_empty() {
        sentences.push(format!("I wrote to {}.", names(&written)));
    }
    if has_changed {
        sentences.push("I changed the model.".to_owned());
    }
    if !sentences.is_empty() {
        return sentences.join(" ");
    }
    let mut done: Vec<&str> = vec![];
    for step in steps.iter().filter(|step| !step.has_failed) {
        if !done.contains(&step.title.as_str()) {
            done.push(&step.title);
        }
    }
    let Some((first, rest)) = done.split_first() else {
        let nothing = "I did nothing for this. Ask me again in other words.";
        return if steps.is_empty() { nothing } else { "That did not work, and nothing was changed." }.to_owned();
    };
    let mut told = vec![(*first).to_owned()];
    told.extend(rest[rest.len().saturating_sub(2)..].iter().map(|title| uncapitalized(title)));
    told.join(", ") + "."
}

fn uncapitalized(words: &str) -> String {
    let mut letters = words.chars();
    letters.next().map_or_else(String::new, |first| first.to_lowercase().chain(letters).collect())
}

/// "Lid, Base and Hinge"
fn listed(names: &[String]) -> String {
    match names.split_last() {
        Some((last, before)) if !before.is_empty() => format!("{} and {last}", before.join(", ")),
        Some((last, _)) => last.clone(),
        None => String::new(),
    }
}
