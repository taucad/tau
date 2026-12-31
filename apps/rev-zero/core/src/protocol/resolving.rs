//! The switch beside a thread's status: open or resolved (D801, D802). Who may turn it and when, what the person's
//! words do to a resolved thread, and how a thread points to the one that took its work over.
//!
//! 0. `news_after`: whether a thread has something that the person has not seen.
//! 1. `resolve_meets`: whether the person, an agent or time may resolve a thread now, and what that ends.
//! 2. `resolved_place` and `reopened_place`: what is kept of the thread afterwards. A resolved thread has no seat.
//! 3. `links_step`: "replaced by" links between threads. Every link leads, over as many resolved threads as there are, to
//!    one that is open. A link that would not is taken away in the same step.
//! 4. `words_meet`: what happens when the person writes in a thread. It always goes on, there or in the one that took over.

use crate::protocol::{Outcome, Place, Stands, Status, resolves_by_itself};

/// What changes whether a thread has news.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum NewsEvent {
    /// It said something: an answer with words arrived, or its turn ended with a question or a failure. Also in the
    /// middle of a turn, so that work is never resolved away over words that the person has not seen.
    Said,
    /// The person opened it, or it was open when the turn ended.
    Opened,
    /// The person wrote in it.
    Written,
}

/// Whether the thread has something that the person has not seen, after this. `is_in_front`: it is the conversation on
/// the screen, and the app is. What was so before does not count: each of these settles it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn news_after(event: NewsEvent, is_in_front: bool) -> bool {
    match event {
        NewsEvent::Said => !is_in_front,
        NewsEvent::Opened | NewsEvent::Written => false,
    }
}

/// Who turns the switch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Resolver {
    Person,
    /// The agent that started it: the coordinator, with its tool.
    Agent,
    /// Nobody: a week went by.
    Time,
}

/// What is so of the thread that is to be resolved.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Resolving {
    pub standing: Stands,
    /// False for a worker, which nobody resolves but the person.
    pub is_thread: bool,
    /// It said something that the person has not seen.
    pub has_news: bool,
    /// It, or a thread it started, has a question to the person.
    pub asks: bool,
    /// It, or a thread it started, is at work on words of the person's that no answer was given to.
    pub is_answering: bool,
    /// It, or one it started, is at work.
    pub works: bool,
    /// For how many seconds nobody wrote to it, it said nothing and nobody looked at it.
    pub unused: u64,
}

/// Why a thread stays open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Unresolved {
    /// The person has not seen what it last said. They open it, or the agent tells them of it and tries again later.
    Unseen,
    /// A question to the person is theirs to answer or to put away.
    Asks,
    /// Only the person ends a thread over words of theirs that nobody has answered.
    Answering,
    /// A worker's session, which is done with by itself.
    NotAThread,
    /// Nothing says that it is done with yet.
    NotYet,
}

/// What an attempt to resolve a thread leads to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ResolveMeets {
    /// It is resolved. `ends_work`: what ran for it is ended first. `drops_question`: its question to the person goes.
    Resolves { ends_work: bool, drops_question: bool },
    /// It was resolved already, and nothing changes.
    Already,
    Stays { why: Unresolved },
}

/// The person may always resolve. An agent never resolves what the person has not seen, what asks them something, or
/// what answers them. Time resolves only what rests, with nothing unseen, after a week.
#[cfg_attr(not(kani), uniffi::export)]
pub fn resolve_meets(by: Resolver, of: Resolving) -> ResolveMeets {
    let stays = |why| ResolveMeets::Stays { why };
    if of.standing == Stands::Resolved {
        return ResolveMeets::Already;
    }
    let needs_person = of.asks || of.standing == (Stands::Open { status: Status::NeedsYou });
    match by {
        Resolver::Person => ResolveMeets::Resolves { ends_work: of.works, drops_question: needs_person },
        Resolver::Agent if !of.is_thread => stays(Unresolved::NotAThread),
        Resolver::Agent if needs_person => stays(Unresolved::Asks),
        Resolver::Agent if of.has_news => stays(Unresolved::Unseen),
        Resolver::Agent if of.is_answering => stays(Unresolved::Answering),
        Resolver::Agent => ResolveMeets::Resolves { ends_work: of.works, drops_question: false },
        Resolver::Time if resolves_by_itself(of.standing, of.works || needs_person, of.has_news, of.unused) => {
            ResolveMeets::Resolves { ends_work: false, drops_question: false }
        }
        Resolver::Time => stays(Unresolved::NotYet),
    }
}

/// What is kept of a thread once it is resolved. It has no seat: work that ran was ended, and counts as interrupted.
#[cfg_attr(not(kani), uniffi::export)]
pub fn resolved_place(place: Place) -> Place {
    let outcome = match place {
        Place::Seated { phase, outcome } if !crate::protocol::is_at_work(Place::Seated { phase, outcome }) => outcome,
        Place::Aside { outcome, .. } => outcome,
        Place::Seated { .. } | Place::Starting => Outcome::Stopped,
    };
    // A question that went with it is not asked again when it is opened.
    let outcome = if outcome == Outcome::Asked { Outcome::Stopped } else { outcome };
    Place::Aside { outcome, is_resolved: true }
}

/// What is kept of a resolved thread that is opened again, until the tree has a seat for it. Nothing runs yet.
#[cfg_attr(not(kani), uniffi::export)]
pub fn reopened_place(place: Place) -> Place {
    match place {
        Place::Aside { outcome, .. } => Place::Aside { outcome, is_resolved: false },
        other => other,
    }
}

/// Whether a thread is open, and which one took its work over if it is resolved. Only a resolved thread can point to
/// another, so an open thread with a "replaced by" cannot be written down.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Kept {
    Open,
    /// `next`: the place of the thread that took over, in the same list.
    Resolved { next: Option<usize> },
    /// The record is gone.
    Gone,
}

/// What changes the switches and the links.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum LinkEvent {
    /// `one` is resolved because nothing is left to do in it.
    Resolve { one: usize },
    /// `one` is resolved because `by` goes on with its work.
    Replace { one: usize, by: usize },
    /// `one` is opened again.
    Reopen { one: usize },
    /// The record of `one` is deleted.
    Forget { one: usize },
}

/// The open thread that the links lead to from `one`, over at most as many threads as there are. `None` when `one` is
/// open itself, has no link, or the links lead nowhere.
pub fn taken_over_by(kept: &[Kept], one: usize) -> Option<usize> {
    let mut at = one;
    for _ in 0..kept.len() {
        match kept.get(at).copied() {
            Some(Kept::Resolved { next: Some(next) }) => at = next,
            Some(Kept::Open) if at != one => return Some(at),
            _ => return None,
        }
    }
    None
}

/// Whether the links are sound: every thread that points to another is led to an open one. That rules out a link in a
/// circle, a link to itself, a link to a thread that is gone, and a link that ends at a resolved thread.
pub fn links_fit(kept: &[Kept]) -> bool {
    (0..kept.len()).all(|one| !matches!(kept[one], Kept::Resolved { next: Some(_) }) || taken_over_by(kept, one).is_some())
}

/// One change. Returns whether anything was done: an event that names a place outside the list, a thread that is gone, or
/// a replacement by a thread that is not open changes nothing.
pub fn links_step(kept: &mut [Kept], event: LinkEvent) -> bool {
    let count = kept.len();
    let there = |one: usize| one < count && kept[one] != Kept::Gone;
    match event {
        LinkEvent::Replace { one, by } => {
            // Only an open thread takes work over, and it never points anywhere itself. So no circle can close.
            if !there(one) || !there(by) || one == by || kept[one] != Kept::Open || kept[by] != Kept::Open {
                return false;
            }
            kept[one] = Kept::Resolved { next: Some(by) };
        }
        LinkEvent::Resolve { one } | LinkEvent::Forget { one } => {
            if !there(one) {
                return false;
            }
            kept[one] = if matches!(event, LinkEvent::Forget { .. }) { Kept::Gone } else { Kept::Resolved { next: None } };
            // Whatever was led to this thread would now be led to one that is not open. Those links go.
            links_mend(kept);
        }
        LinkEvent::Reopen { one } => {
            if !there(one) {
                return false;
            }
            // Its own link goes with the switch. Links to it now end at an open thread.
            kept[one] = Kept::Open;
        }
    }
    true
}

/// Take away every link that does not lead to an open thread. After it the links are sound, whatever they were: the app
/// does this with what it reads from a file. One pass is enough, because a link that is taken away was on no way that
/// led to an open thread.
pub fn links_mend(kept: &mut [Kept]) {
    for one in 0..kept.len() {
        if matches!(kept[one], Kept::Resolved { next: Some(_) }) && taken_over_by(kept, one).is_none() {
            kept[one] = Kept::Resolved { next: None };
        }
    }
}

/// What happens when the person writes in a thread, whatever they write.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WordsMeet {
    /// The words go to the thread, and it goes on.
    GoOn,
    /// The thread is opened again, and then it goes on with the words.
    Reopen,
    /// Another thread took its work over. The person chooses between that one and this one, and their words wait in the
    /// composer. Choosing this one opens it again (`LinkEvent::Reopen`), which takes the link away.
    Offer { other: usize },
}

/// There is no answer that refuses: the words always lead to work going on, here or in the thread that took over.
pub fn words_meet(kept: &[Kept], one: usize) -> WordsMeet {
    match (kept.get(one).copied(), taken_over_by(kept, one)) {
        (Some(Kept::Resolved { .. }), Some(other)) => WordsMeet::Offer { other },
        (Some(Kept::Resolved { .. }), None) => WordsMeet::Reopen,
        _ => WordsMeet::GoOn,
    }
}
