//! What is so of a session, read from the tree of agents and from what the project keeps of it. The app gathers nothing
//! itself: it hands over the tree and the record, and shows what comes back. So the status that a row shows, the answer
//! to an agent that wants to resolve a thread, and the tree's own answer to that are one reading of one state, and the
//! proofs hold them against each other over every step of the tree. Proved in `proofs/src/agents.rs`.
//!
//! 0. `place_of`, `asks_of`, `stands_of`, `says_of`: the status of a session and the line under it.
//! 1. `resolving_of`: what an attempt to resolve it meets.
//! 2. `go_on_offer`: the one offer to go on after the app was closed in the middle of the work.
//! 3. `seating`: whether a thread that the person wrote in gets a seat now, after room is made, or waits.

use super::{
    Asks, Board, MAXIMUM_AGENTS, Outcome, Pause, Phase, Place, QuestionHolder, Resolving, Stands, StatusSays, Tree, asks_at_or_below, halted_at_or_below,
    heard_at_or_below, pause_bit, seat_of, session_stands, standstill, status_says, works_at_or_below,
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
    /// How its work ended when it left its seat.
    pub aside: Option<Outcome>,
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
        None => Place::Aside { outcome: record.aside.unwrap_or(Outcome::Stopped), is_resolved: record.is_resolved },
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

/// How the session stands.
pub fn stands_of(tree: &Board, record: SessionRecord, holder: Option<QuestionHolder>) -> Stands {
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
    let kept = record.aside.unwrap_or(Outcome::Stopped);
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
            works: false,
            unused,
        },
    }
}

/// The reasons that say the app was closed, or the project was, while work was under way. Nobody said to stop.
const LEFT: u16 = 1 | 1 << 6;

/// How many agents had work under way when the app was closed or ended, and still have. More than none: the project's
/// own conversation offers "Go on" once, for all of them. One tap takes both reasons away ([`go_on_lifts`]).
pub fn go_on_offer(tree: &Board) -> u8 {
    if tree.why & LEFT == 0 {
        return 0;
    }
    let mut count = 0;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        count += u8::from(at_work(tree.agents[slot].phase));
        slot += 1;
    }
    count
}

/// The reasons that the tap on "Go on" says have passed, each with a `Resume`.
#[cfg_attr(not(kani), uniffi::export)]
pub fn go_on_lifts() -> Vec<Pause> {
    vec![Pause::Suspended, Pause::Closed]
}

/// Whether a reason is one that the tap on "Go on" takes away.
pub fn is_left(why: Pause) -> bool {
    pause_bit(why) & LEFT != 0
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
    /// Every seat holds work, or a thread that work goes on below. The person's words wait in the thread, which says
    /// so, and it is seated as soon as this says otherwise: the app asks after every step of the tree.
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

pub fn seating(tree: &Board) -> Seating {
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
pub fn session_standing(tree: &Tree, record: SessionRecord, holder: Option<QuestionHolder>) -> Stands {
    stands_of(&board(tree), record, holder)
}

/// What the line under a session says.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_saying(tree: &Tree, record: SessionRecord, holder: Option<QuestionHolder>, has_answer: bool, has_tasks_left: bool) -> StatusSays {
    says_of(&board(tree), record, holder, has_answer, has_tasks_left)
}

/// What an attempt to resolve a session meets.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_resolving(tree: &Tree, record: SessionRecord, holder: Option<QuestionHolder>, has_news: bool, unused: u64) -> Resolving {
    resolving_of(&board(tree), record, holder, has_news, unused)
}

/// How many agents the one offer to go on is for. Zero: there is none.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_go_on_offer(tree: &Tree) -> u8 {
    go_on_offer(&board(tree))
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
