//! What is so of a session, read from the tree of agents and from what the project keeps of it. The app gathers nothing
//! itself: it hands over the tree and the record, and shows what comes back. So the status that a row shows, the answer
//! to an agent that wants to resolve a thread, and the tree's own answer to that are one reading of one state, and the
//! proofs hold them against each other over every step of the tree. Proved in `proofs/src/agents.rs`.
//!
//! 0. `place_of`, `asks_of`, `stands_of`, `says_of`: the status of a session and the line under it.
//! 1. `record_after`: what is kept of it when it leaves its seat, is resolved, waits for a seat or gets one.
//! 2. `resolving_of`: what an attempt to resolve it meets.
//! 3. `go_on_offer`: the one offer to go on after the app was closed in the middle of the work.
//! 4. `seating`: whether a thread that the person wrote in gets a seat now, after room is made, or waits.

use super::{
    Asks, Board, Kept, MAXIMUM_AGENTS, Outcome, Pause, Phase, Place, QuestionHolder, Resolving, ThreadStands, StatusSays, Tree, asks_at_or_below,
    halted_at_or_below, heard_at_or_below, kept_of, pause_bit, seat_of, session_stands, standstill, status_says, works_at_or_below,
};

/// What the project keeps of a session beside the tree.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct SessionRecord {
    /// The number of its agent in the tree. `None` while it has no seat. Zero is the project's own conversation.
    pub id: Option<u32>,
    /// False for a worker or a helper, which the person cannot write to.
    pub is_thread: bool,
    /// What was kept of it when it left its seat, and goes with it into the next (`Reopen`).
    pub aside: Option<Kept>,
    pub is_resolved: bool,
    /// The person wrote in it while no seat was free, and their words wait in it.
    pub is_queued: bool,
}

fn at_work(phase: Phase) -> bool {
    !matches!(phase, Phase::Free | Phase::Resting)
}

/// The seat of the session, if the tree has one for it.
fn seat(tree: &Board, record: SessionRecord) -> Option<usize> {
    seat_of(tree, record.id?)
}

/// Where the session is. A seat counts before what was kept: nothing that has a seat is resolved or waits for one. A
/// record without a seat and without anything kept of it was being started when the app was ended, and stands as
/// interrupted.
pub fn place_of(tree: &Board, record: SessionRecord) -> Place {
    match seat(tree, record) {
        Some(slot) => Place::Seated { phase: tree.agents[slot].phase, outcome: tree.agents[slot].outcome },
        None if record.is_queued && !record.is_resolved => Place::Queued,
        None => Place::Aside { outcome: kept_outcome(record), is_resolved: record.is_resolved },
    }
}

fn kept_outcome(record: SessionRecord) -> Outcome {
    record.aside.map_or(Outcome::Stopped, |kept| kept.outcome)
}

/// What happens to a session beside the steps of the tree, or with one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum RecordEvent {
    /// It gave up its seat to make room, or with the thread above it: the tree released it. Without a seat: the person
    /// stopped it while their words waited for one.
    SetAside,
    /// It is resolved: by the person, by an agent or after a week, with a seat or without.
    Resolved,
    /// It is open again, and nobody has written in it yet.
    Opened,
    /// The person wrote in it, and no seat is free. That opens it again too.
    Queued,
    /// The tree seated it under this number (`Reopen`, or its start).
    Seated { id: u32 },
}

/// What the project keeps of a session after this. `tree`: as it was before the step that took the seat away, so that
/// what nobody has read and whose work it was are read before they go. Nothing that waits for a session is lost by it.
pub fn record_after(tree: &Board, record: SessionRecord, event: RecordEvent) -> SessionRecord {
    let kept = seat(tree, record).map(|slot| kept_of(tree, slot)).or(record.aside);
    // Words that waited for a seat and never got one were not answered: the thread stands as interrupted.
    let waited = record.is_queued && seat(tree, record).is_none();
    let interrupted = Kept { outcome: Outcome::Stopped, reports: false, heard: false, unread: kept.map_or(0, |kept| kept.unread) };
    match event {
        RecordEvent::SetAside => {
            SessionRecord { id: None, aside: if waited { Some(interrupted) } else { kept }, is_resolved: false, is_queued: false, ..record }
        }
        RecordEvent::Resolved => {
            // A question that went with it is not asked again when it is opened, and stands as interrupted too.
            let aside = kept.filter(|kept| kept.outcome != Outcome::Asked && !waited).unwrap_or(interrupted);
            SessionRecord { id: None, aside: Some(aside), is_resolved: true, is_queued: false, ..record }
        }
        RecordEvent::Opened => SessionRecord { is_resolved: false, ..record },
        RecordEvent::Queued => SessionRecord { is_resolved: false, is_queued: true, ..record },
        RecordEvent::Seated { id } => SessionRecord { id: Some(id), aside: None, is_resolved: false, is_queued: false, ..record },
    }
}

/// Who has the session's open question. `holder`: who the question's own record says has it, and `None` when it has no
/// open question. An agent that holds it is looked up in the tree: an answer is on its way only while that one works.
pub fn asks_of(tree: &Board, holder: Option<QuestionHolder>) -> Asks {
    match holder {
        None => Asks::Nobody,
        Some(QuestionHolder::Person) => Asks::Person,
        Some(QuestionHolder::Agent { id }) => Asks::Agent { works: seat_of(tree, id).is_some_and(|slot| at_work(tree.agents[slot].phase)) },
    }
}

/// Whether the agent with this number may still answer a question that it was given. One that rests, waits or has left its
/// seat will not, also when reports wait for it after Stop: the question goes to the person (`QuestionEvent::Rested`).
pub fn may_answer(tree: &Board, id: u32) -> bool {
    seat_of(tree, id).is_some_and(|slot| at_work(tree.agents[slot].phase) && tree.agents[slot].phase != Phase::Waiting)
}

/// How the session stands.
pub fn stands_of(tree: &Board, record: SessionRecord, holder: Option<QuestionHolder>) -> ThreadStands {
    session_stands(record.is_thread, place_of(tree, record), asks_of(tree, holder), standstill(tree.why))
}

/// What the line under it says.
pub fn says_of(tree: &Board, record: SessionRecord, holder: Option<QuestionHolder>, has_answer: bool, has_tasks_left: bool) -> StatusSays {
    status_says(record.is_thread, place_of(tree, record), asks_of(tree, holder), standstill(tree.why), has_answer, has_tasks_left)
}

/// What an attempt to resolve the session meets (`resolve_meets`). `has_news` and `unused` are the app's to keep: what
/// the person has seen, and for how long nobody used it.
pub fn resolving_of(tree: &Board, record: SessionRecord, holder: Option<QuestionHolder>, has_news: bool, unused: u64) -> Resolving {
    let standing = stands_of(tree, record, holder);
    let kept = kept_outcome(record);
    match seat(tree, record) {
        // The project's own conversation is no thread and has no switch.
        Some(0) => Resolving { standing, is_thread: false, has_news, asks: false, is_halted: false, is_answering: false, works: at_work(tree.agents[0].phase), unused },
        Some(slot) => Resolving {
            standing,
            is_thread: record.is_thread && tree.agents[slot].durable,
            has_news,
            asks: asks_at_or_below(tree, slot),
            is_halted: halted_at_or_below(tree, slot),
            is_answering: heard_at_or_below(tree, slot),
            works: works_at_or_below(tree, slot),
            unused,
        },
        None => Resolving {
            standing,
            is_thread: record.is_thread,
            has_news,
            asks: kept == Outcome::Asked && !record.is_resolved,
            is_halted: kept == Outcome::Stopped && !record.is_resolved && !record.is_queued,
            // Words that wait for a seat are the person's.
            is_answering: record.is_queued && !record.is_resolved,
            works: record.is_queued && !record.is_resolved,
            unused,
        },
    }
}

/// The reasons that say the app was closed, or the project was, while work was under way. Nobody said to stop.
const LEFT: u16 = 1 | 1 << 6;

/// How much work was under way when the app was closed or ended, and still is: agents at work, and `waiting`, the threads
/// with words that wait for a seat. More than none: the project's own conversation offers "Go on" once, for all of it. One
/// tap takes both reasons away ([`go_on_lifts`]). None: nothing was left, and the app lifts these reasons by itself when it
/// opens the project.
pub fn go_on_offer(tree: &Board, waiting: u8) -> u8 {
    if tree.why & LEFT == 0 {
        return 0;
    }
    let mut count = waiting;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        count = count.saturating_add(u8::from(at_work(tree.agents[slot].phase)));
        slot += 1;
    }
    count
}

/// The reasons that the person's "Go on" or "Resume" says have passed, each with a `Resume`: every one but their own hold,
/// which they end in the project's settings. Where one still holds, the next request meets it and says so again. A tap that
/// left one behind would take the offer away and set nothing going. Words in a thread without a seat say the same: the app
/// sends these before it asks for the seat (`seating`), because there is no agent yet to say them to.
#[cfg_attr(not(kani), uniffi::export)]
pub fn go_on_lifts() -> Vec<Pause> {
    vec![Pause::Suspended, Pause::Offline, Pause::Limited, Pause::SignedOut, Pause::NoCredit, Pause::ModelPaused, Pause::Closed]
}

/// Whether a thread without a seat gets one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Seating {
    /// A seat is free: it is opened again now (`Reopen`), and the person's words go to it.
    Free,
    /// No seat is free, and a thread that rests can leave its seat for it (`Release`). `id`: the first such thread. The
    /// app may take another that [`makes_room`] says can leave, one that was not used for longer.
    MakeRoom { id: u32 },
    /// Every seat holds work, or a thread that work goes on below, or the project was left and nobody has said to go on.
    /// The person's words wait in the thread, which says so, and it is seated as soon as this says otherwise: the app asks
    /// after every step of the tree.
    Wait,
}

/// Whether the thread in this seat rests with nothing at work below it, so that it can leave its seat.
fn can_leave(tree: &Board, slot: usize) -> bool {
    slot != 0 && slot < MAXIMUM_AGENTS && tree.agents[slot].phase == Phase::Resting && tree.agents[slot].durable && !works_at_or_below(tree, slot)
}

/// Whether the thread with this number can leave its seat to make room.
pub fn makes_room(tree: &Board, id: u32) -> bool {
    seat_of(tree, id).is_some_and(|slot| can_leave(tree, slot))
}

/// While the project was left no seat is given: the words that come with it would say to go on, for everybody.
pub fn seating(tree: &Board) -> Seating {
    if tree.why & LEFT != 0 {
        return Seating::Wait;
    }
    let (mut free, mut leaves) = (false, None);
    let mut slot = MAXIMUM_AGENTS;
    while slot > 1 {
        slot -= 1;
        free |= tree.agents[slot].phase == Phase::Free;
        if can_leave(tree, slot) {
            leaves = Some(tree.agents[slot].id);
        }
    }
    match leaves {
        _ if free => Seating::Free,
        Some(id) => Seating::MakeRoom { id },
        None => Seating::Wait,
    }
}

// The same for the app, which has the tree as a list. A tree of the wrong size has no seats.

/// How a session stands.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_standing(tree: &Tree, record: SessionRecord, holder: Option<QuestionHolder>) -> ThreadStands {
    stands_of(&board(tree), record, holder)
}

/// Whether the agent with this number may still answer a question that it was given.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_may_answer(tree: &Tree, id: u32) -> bool {
    may_answer(&board(tree), id)
}

/// What the line under a session says.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_saying(tree: &Tree, record: SessionRecord, holder: Option<QuestionHolder>, has_answer: bool, has_tasks_left: bool) -> StatusSays {
    says_of(&board(tree), record, holder, has_answer, has_tasks_left)
}

/// What the project keeps of a session after this. `tree`: as it was before the step that goes with it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_record_after(tree: &Tree, record: SessionRecord, event: RecordEvent) -> SessionRecord {
    record_after(&board(tree), record, event)
}

/// What an attempt to resolve a session meets.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_resolving(tree: &Tree, record: SessionRecord, holder: Option<QuestionHolder>, has_news: bool, unused: u64) -> Resolving {
    resolving_of(&board(tree), record, holder, has_news, unused)
}

/// For how many agents and waiting threads the one offer to go on is. Zero: there is none.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_go_on_offer(tree: &Tree, waiting: u8) -> u8 {
    go_on_offer(&board(tree), waiting)
}

/// Whether a thread without a seat gets one now.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_seating(tree: &Tree) -> Seating {
    seating(&board(tree))
}

/// Whether this thread can leave its seat to make room.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_makes_room(tree: &Tree, id: u32) -> bool {
    makes_room(&board(tree), id)
}

fn board(tree: &Tree) -> Board {
    Board::of(tree).unwrap_or_else(super::board_initial)
}
