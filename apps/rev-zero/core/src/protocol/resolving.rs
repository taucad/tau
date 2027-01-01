//! The switch beside a thread's status: open or resolved (D801, D802). Who may turn it and when, what the person's
//! words do to a resolved thread, and how a thread points to the one that took its work over.
//!
//! 0. `news_after`: whether a thread has something that the person has not seen.
//! 1. `resolve_meets`: whether the person, an agent or time may resolve a thread now, and what that ends.
//! 2. `resolved_place` and `reopened_place`: what is kept of the thread afterwards. A resolved thread has no seat.
//! 3. `thread_named` and `reseated`: a thread has one number for good, its first, whatever seat it has.
//! 4. `shelf_step`: "replaced by" links between threads, by those numbers. Every link leads, over as many resolved
//!    threads as there are, to one that is open. A link that would not is taken away in the same step.
//! 5. `words_meet`: what happens when the person writes in a thread. It always goes on, there or in the one that took over.

use crate::protocol::{Outcome, Place, Stands, Status, resolves_by_itself};

/// What changes whether a thread has news.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum NewsEvent {
    /// A turn of it ended, with words or without: its work is done, was given up, or it rests.
    TurnEnded,
    /// It asked a question.
    Asked,
    /// Its work failed.
    Failed,
    /// A change of it landed in the model.
    Landed,
    /// It said something in the middle of a turn. That is no news: the person sees it when the turn ends, and work
    /// under way is not held to be unseen for it.
    Spoke,
    /// The person opened it, or it was open when one of the above happened.
    Opened,
    /// The person wrote in it.
    Written,
}

/// Whether the thread has something that the person has not seen, after this. `had`: it had before. `is_in_front`: it
/// is the conversation on the screen, and the app is.
#[cfg_attr(not(kani), uniffi::export)]
pub fn news_after(had: bool, event: NewsEvent, is_in_front: bool) -> bool {
    match event {
        NewsEvent::TurnEnded | NewsEvent::Asked | NewsEvent::Failed | NewsEvent::Landed => !is_in_front,
        NewsEvent::Spoke => had && !is_in_front,
        NewsEvent::Opened | NewsEvent::Written => false,
    }
}

/// Who turns the switch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Resolver {
    Person,
    /// The agent that started it, with its tool. `asked`: the person asked for it, in a message that the agent named
    /// and the app found (`quote_found`). Then it is the person's own resolve.
    Agent { asked: bool },
    /// Nobody: a week went by.
    Time,
}

/// What is so of the thread that is to be resolved. `gathered.rs` reads all of it but the news and the time from the tree.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Resolving {
    pub standing: Stands,
    /// False for a worker, which nobody resolves but the person.
    pub is_thread: bool,
    /// A turn of it ended, it asked, it failed or a change of it landed, and the person has not seen that.
    pub has_news: bool,
    /// It, or a thread it started, rests on a question, whoever has it.
    pub asks: bool,
    /// The person interrupted it, or a thread it started, and has not written to it since.
    pub is_halted: bool,
    /// It, or a thread it started, is at work with words of the person's: they wrote to it, and that work has not ended.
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
    /// A worker's session, which is done with by itself.
    NotAThread,
    /// A question is the person's to answer or to put away, or its holder's to answer first.
    Asks,
    /// The person has not seen how its last turn ended. They open it, or they tell the agent to resolve it.
    Unseen,
    /// The person interrupted it. What becomes of it is theirs to say.
    Halted,
    /// It is at work with words of the person's. Only they end that.
    Answering,
    /// Nothing says that it is done with yet.
    NotYet,
}

/// What an attempt to resolve a thread leads to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ResolveMeets {
    /// It is resolved. `ends_work`: what ran for it is ended first. `drops_questions`: every question that it or a
    /// thread below it asked is dropped, whoever has it, and those that they had go to the person.
    Resolves { ends_work: bool, drops_questions: bool },
    /// It was resolved already, and nothing changes.
    Already,
    Stays { why: Unresolved },
}

/// The person may always resolve, with their hand or by telling the agent to. Without their word an agent never
/// resolves what rests on a question, what the person has not seen, what they interrupted, or what is at work with
/// their words. Work under way with nothing unseen it resolves at once. Time resolves only what rests, with nothing
/// unseen, after a week.
#[cfg_attr(not(kani), uniffi::export)]
pub fn resolve_meets(by: Resolver, of: Resolving) -> ResolveMeets {
    let stays = |why| ResolveMeets::Stays { why };
    let resolves = ResolveMeets::Resolves { ends_work: of.works, drops_questions: true };
    if of.standing == Stands::Resolved {
        return ResolveMeets::Already;
    }
    let needs_person = of.asks || of.standing == (Stands::Open { status: Status::NeedsYou });
    match by {
        Resolver::Person => resolves,
        // An agent resolves threads. A worker's session is the person's to put away, also when they ask through it.
        Resolver::Agent { .. } if !of.is_thread => stays(Unresolved::NotAThread),
        Resolver::Agent { asked: true } => resolves,
        Resolver::Agent { asked: false } if needs_person => stays(Unresolved::Asks),
        Resolver::Agent { asked: false } if of.has_news => stays(Unresolved::Unseen),
        Resolver::Agent { asked: false } if of.is_halted => stays(Unresolved::Halted),
        Resolver::Agent { asked: false } if of.is_answering => stays(Unresolved::Answering),
        Resolver::Agent { asked: false } => resolves,
        Resolver::Time if resolves_by_itself(of.standing, of.works || needs_person, of.has_news, of.unused) => {
            ResolveMeets::Resolves { ends_work: false, drops_questions: false }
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
        Place::Seated { .. } | Place::Queued => Outcome::Stopped,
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

/// The two numbers of a thread. The tree gives a new one each time a thread is seated, so that nothing late for the
/// seat's last agent is taken for the next. The person, the agents and the links know a thread by its first.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Numbered {
    /// The number it was started with. It is shown, named by agents and written in links, and never changes.
    pub first: u32,
    /// The number of its agent in the tree now. Zero while it has no seat.
    pub now: u32,
}

/// The place, in the project's list, of the thread that a number names: the one whose first number it is. An older app
/// showed the number of the seat, so where no thread has it as its first, it is the thread that sits under it now.
/// Zero names the project's own conversation and no thread.
pub fn thread_named(all: &[Numbered], number: u32) -> Option<usize> {
    if number == 0 {
        return None;
    }
    let first = (0..all.len()).find(|&place| all[place].first == number);
    first.or_else(|| (0..all.len()).find(|&place| all[place].now == number))
}

/// The thread after the tree seated it again under `id`, or after it left its seat (`id` zero). Its first number stays.
#[cfg_attr(not(kani), uniffi::export)]
pub fn reseated(one: Numbered, id: u32) -> Numbered {
    Numbered { first: one.first, now: id }
}

/// Whether the numbers of a project are as the tree leaves them: no two threads share a first number, none is zero, and a
/// number of the tree belongs to one thread only, which sits under it or was started under it.
pub fn numbers_fit(all: &[Numbered]) -> bool {
    (0..all.len()).all(|one| {
        all[one].first != 0
            && (0..all.len()).all(|other| {
                one == other || (all[one].first != all[other].first && (all[one].now == 0 || (all[one].now != all[other].now && all[one].now != all[other].first)))
            })
    })
}

/// Whether a thread is open, and which one took its work over, by their first numbers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Shelved {
    /// Its first number. Zero: the record is gone.
    pub number: u32,
    pub is_resolved: bool,
    /// The number of the thread that took over. Only a resolved thread has one.
    pub replaced_by: Option<u32>,
}

/// What changes the switch of a thread, by its number.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum ShelfEvent {
    /// It is resolved because nothing is left to do in it.
    Resolve { number: u32 },
    /// It is resolved because `by` goes on with its work, or it was resolved and that is said now.
    Replace { number: u32, by: u32 },
    /// It is opened again.
    Reopen { number: u32 },
    /// Its record is deleted.
    Forget { number: u32 },
}

fn shelf_place(all: &[Shelved], number: u32) -> Option<usize> {
    if number == 0 { None } else { (0..all.len()).find(|&place| all[place].number == number) }
}

/// The number of the open thread that the links lead to from this one, over at most as many threads as there are.
/// `None` when it is open itself, has no link, or the links lead nowhere.
pub fn taken_over_by(all: &[Shelved], number: u32) -> Option<u32> {
    let mut at = shelf_place(all, number)?;
    for step in 0..all.len() {
        let one = all[at];
        if !one.is_resolved {
            return if step == 0 { None } else { Some(one.number) };
        }
        at = shelf_place(all, one.replaced_by?)?;
    }
    None
}

/// Whether the links are sound: an open thread has none, and every thread that points to another is led to an open
/// one. That rules out a link in a circle, a link to itself, a link to a thread that is gone, and a link that ends at a
/// resolved thread.
pub fn shelf_fits(all: &[Shelved]) -> bool {
    (0..all.len()).all(|one| {
        let this = all[one];
        this.replaced_by.is_none() || (this.is_resolved && taken_over_by(all, this.number).is_some() && shelf_place(all, this.number) == Some(one))
    })
}

/// One change. Returns whether anything was done: an event that names a thread that is not there, a replacement by a
/// thread that is not open, or a replacement of a thread that has one changes nothing, and the caller says so.
pub fn shelf_step(all: &mut [Shelved], event: ShelfEvent) -> bool {
    match event {
        ShelfEvent::Replace { number, by } => {
            let (Some(one), Some(other)) = (shelf_place(all, number), shelf_place(all, by)) else { return false };
            // Only an open thread takes work over, and it never points anywhere itself. So no circle can close. The
            // thread it takes over from is open, or was resolved without anybody saying who goes on.
            if one == other || all[other].is_resolved || all[one].replaced_by.is_some() {
                return false;
            }
            all[one].is_resolved = true;
            all[one].replaced_by = Some(by);
            // Whatever was led to `number` while it was open is led on to `by`. Nothing to mend.
            true
        }
        ShelfEvent::Resolve { number } | ShelfEvent::Forget { number } => {
            let Some(one) = shelf_place(all, number) else { return false };
            if matches!(event, ShelfEvent::Forget { .. }) {
                all[one] = Shelved { number: 0, is_resolved: true, replaced_by: None };
            } else if all[one].is_resolved {
                return false;
            } else {
                all[one].is_resolved = true;
            }
            // Whatever was led to this thread would now be led to one that is not open. Those links go.
            shelf_mend(all);
            true
        }
        ShelfEvent::Reopen { number } => {
            let Some(one) = shelf_place(all, number) else { return false };
            if !all[one].is_resolved {
                return false;
            }
            // Its own link goes with the switch. Links to it now end at an open thread.
            all[one].is_resolved = false;
            all[one].replaced_by = None;
            true
        }
    }
}

/// Take away every link that does not lead to an open thread, and every link of an open thread. After it the links are
/// sound, whatever they were: the app does this with what it reads from a file. One pass is enough, because a link that
/// is taken away was on no way that led to an open thread.
pub fn shelf_mend(all: &mut [Shelved]) {
    for one in 0..all.len() {
        let this = all[one];
        let leads = this.is_resolved && shelf_place(all, this.number) == Some(one) && taken_over_by(all, this.number).is_some();
        if this.replaced_by.is_some() && !leads {
            all[one].replaced_by = None;
        }
    }
}

/// What happens when the person writes in a thread, whatever they write.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum WordsMeet {
    /// The words go to the thread, and it goes on.
    GoOn,
    /// The thread is opened again, and then it goes on with the words.
    Reopen,
    /// Another thread took its work over. The person chooses between that one, by its number, and this one, and their
    /// words wait in the composer, also when they leave the screen. Choosing this one opens it again
    /// (`ShelfEvent::Reopen`), which takes the link away.
    Offer { other: u32 },
}

/// There is no answer that refuses: the words always lead to work going on, here or in the thread that took over.
pub fn words_meet(all: &[Shelved], number: u32) -> WordsMeet {
    match (shelf_place(all, number).map(|place| all[place].is_resolved), taken_over_by(all, number)) {
        (Some(true), Some(other)) => WordsMeet::Offer { other },
        (Some(true), None) => WordsMeet::Reopen,
        _ => WordsMeet::GoOn,
    }
}
