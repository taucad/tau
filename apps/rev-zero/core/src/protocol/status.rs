//! How a thread or a session stands: one of four statuses, and beside it whether somebody is done with it (D800).
//!
//! Nothing chooses a status. Each time one is shown it is worked out from what is so: where the session is in the tree of
//! agents, how its work last ended, who has its open question, and whether the whole project stands still. No agent, no
//! screen and no file can give a session a status that these do not give it, because none is kept anywhere.
//!
//! 0. `session_stands`: the table from what is so to the status.
//! 1. `standstill`: what a project that stands still means for those at work in it.
//! 2. `status_says`: what the one line about a session says.
//! 3. `status_group`: under which heading the page of all sessions has it.
//! 4. `shows_dot`, `is_counted` and `status_notice`: what draws the person's eye, and what never does.
//! 5. `task_sign`: the sign of one task, which follows the status and never decides it.
//! 6. `resolves_by_itself`: whether a thread that nobody used for a week is put with those that are resolved.
//! 7. `carried_place` and `old_mark_stands`: what was saved by an older app, and where each old mark went.

use crate::protocol::{Notice, Outcome, Pause, Phase, pause_bit};

/// The four statuses, the least pressing first. The order is the rule for headings: of a session and the work inside it,
/// the last one is shown.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Status {
    /// Nothing runs, nothing is wrong and nobody is asked. Finished work, and work that the person interrupted.
    Idle,
    /// Something runs for it, or is sent again by itself.
    Working,
    /// Its work ended without a result, or cannot go on until the person does something. The line says what.
    Failed,
    /// It has a question that only the person can answer.
    NeedsYou,
}

/// How a session stands. Resolved is a switch beside the status and no fifth status: a resolved session runs nothing,
/// asks nothing and shows no error, so it has no status of its own to show.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Stands {
    Resolved,
    Open { status: Status },
}

/// Where a session is, and how its work last ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Place {
    /// It is being started in this run of the app, and the tree has no seat for it yet.
    Starting,
    /// It has a seat in the tree.
    Seated { phase: Phase, outcome: Outcome },
    /// Its seat went to another, and this was kept of it. Only here can it be resolved: a session with a seat never is.
    Aside { outcome: Outcome, is_resolved: bool },
}

/// Who has the question that a session waits with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Asks {
    Nobody,
    Person,
    /// Another agent, which the person or the session gave it to. It comes back to the person when that agent rests.
    Agent,
}

/// What it means for those at work that the whole project stands still. The gravest of the reasons that hold.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Standstill {
    /// Nothing is in the way.
    Moving,
    /// It goes on by itself: the phone is offline, or Tau asked for fewer requests.
    Passing,
    /// The person stopped it, or left: they paused the project, closed it, or the app was ended. It goes on when they say.
    Stopped,
    /// It goes on only after the person has done something: signed in, added credit, or chosen another model.
    Lasting,
}

/// `why` is the tree's reasons to pause, as it keeps them.
#[cfg_attr(not(kani), uniffi::export)]
pub fn standstill(why: u16) -> Standstill {
    let holds = |pause| why & pause_bit(pause) != 0;
    if holds(Pause::SignedOut) || holds(Pause::NoCredit) || holds(Pause::ModelPaused) || holds(Pause::NoAnswer) {
        Standstill::Lasting
    } else if holds(Pause::Held) || holds(Pause::Closed) || holds(Pause::Suspended) {
        Standstill::Stopped
    } else if why != 0 {
        // Offline, limited, and any reason that a newer app wrote and this one does not know.
        Standstill::Passing
    } else {
        Standstill::Moving
    }
}

/// Whether a session with this place has work under way.
pub fn is_at_work(place: Place) -> bool {
    match place {
        Place::Starting => true,
        Place::Seated { phase, .. } => phase != Phase::Resting && phase != Phase::Free,
        Place::Aside { .. } => false,
    }
}

/// How a session stands. `is_thread` is false for a worker, which the person cannot write to.
///
/// From the top, the first that holds:
///
/// | What is so | It stands |
/// | --- | --- |
/// | Set aside, and somebody resolved it | Resolved |
/// | A worker that is set aside and whose work came to an end that is no failure | Resolved |
/// | The person has its question | Needs you |
/// | At rest on a question that nobody else has | Needs you |
/// | At work, and the project cannot go on until the person does something | Failed |
/// | At work, and the person stopped the project or left | Idle |
/// | At work | Working |
/// | At rest, and another agent has its question | Working |
/// | At rest, and its work failed, was given up or was declined | Failed |
/// | At rest | Idle |
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_stands(is_thread: bool, place: Place, asks: Asks, still: Standstill) -> Stands {
    let open = |status| Stands::Open { status };
    let failed = |outcome| matches!(outcome, Outcome::Failed | Outcome::GaveUp | Outcome::Declined);
    let outcome = match place {
        Place::Aside { is_resolved: true, .. } => return Stands::Resolved,
        // A worker that has finished is done with, and nobody has to say so. One that failed stays in sight.
        Place::Aside { outcome, .. } if !is_thread && !failed(outcome) => return Stands::Resolved,
        _ if asks == Asks::Person => return open(Status::NeedsYou),
        _ if is_at_work(place) => {
            return open(match still {
                Standstill::Lasting => Status::Failed,
                Standstill::Stopped => Status::Idle,
                Standstill::Passing | Standstill::Moving => Status::Working,
            });
        }
        Place::Seated { outcome, .. } | Place::Aside { outcome, .. } => outcome,
        Place::Starting => return open(Status::Working),
    };
    match (asks, outcome) {
        (Asks::Agent, _) => open(Status::Working),
        // A worker has no surface to ask on. What it left open is its starter's to deal with.
        (_, Outcome::Asked) if is_thread => open(Status::NeedsYou),
        (_, outcome) if failed(outcome) => open(Status::Failed),
        _ => open(Status::Idle),
    }
}

/// The status of a session that is open, and idle for one that is resolved.
#[cfg_attr(not(kani), uniffi::export)]
pub fn status_of(standing: Stands) -> Status {
    match standing {
        Stands::Open { status } => status,
        Stands::Resolved => Status::Idle,
    }
}

/// What the line about a session says, after its status.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum StatusSays {
    /// The question it waits with.
    Question,
    /// Who has its question.
    AskedOther,
    /// The whole of its last answer, which asks the person something.
    LastWords,
    /// "Needs you"
    NeedsYou,
    /// What the person has to do before anything goes on: sign in, add credit, choose another model.
    Remedy,
    /// "Could not get it right"
    GaveUp,
    /// "Got no answer from its model"
    NoAnswer,
    /// "Declined the task"
    Declined,
    /// "Done, but one thing is not right"
    Flawed,
    /// "Interrupted"
    Interrupted,
    /// "Project paused"
    ProjectPaused,
    /// How its last answer begins.
    FirstLine,
    /// "Done"
    Done,
    /// "Waiting for the network", or for Tau's limit to pass.
    WaitsForWay,
    /// For which others it waits.
    WaitsForOthers,
    /// "Trying again"
    TriesAgain,
    /// What it does at this moment.
    Progress,
}

/// `is_held`: the person paused the project. `has_answer`: it has said something.
#[cfg_attr(not(kani), uniffi::export)]
pub fn status_says(is_thread: bool, place: Place, asks: Asks, still: Standstill, is_held: bool, has_answer: bool) -> StatusSays {
    let stands = session_stands(is_thread, place, asks, still);
    match asks {
        Asks::Person if stands != Stands::Resolved => return StatusSays::Question,
        Asks::Agent if !is_at_work(place) && stands != Stands::Resolved => return StatusSays::AskedOther,
        _ => {}
    }
    if is_at_work(place) {
        return match (still, place) {
            (Standstill::Lasting, _) => StatusSays::Remedy,
            (Standstill::Stopped, _) if is_held => StatusSays::ProjectPaused,
            (Standstill::Stopped, _) => StatusSays::Interrupted,
            (Standstill::Passing, _) => StatusSays::WaitsForWay,
            (Standstill::Moving, Place::Seated { phase: Phase::Waiting, .. }) => StatusSays::WaitsForOthers,
            (Standstill::Moving, Place::Seated { phase: Phase::Backoff, .. }) => StatusSays::TriesAgain,
            (Standstill::Moving, _) => StatusSays::Progress,
        };
    }
    let outcome = match place {
        Place::Seated { outcome, .. } | Place::Aside { outcome, .. } => outcome,
        Place::Starting => Outcome::Done,
    };
    match outcome {
        Outcome::Asked if stands == (Stands::Open { status: Status::NeedsYou }) => {
            if has_answer { StatusSays::LastWords } else { StatusSays::NeedsYou }
        }
        Outcome::Flawed => StatusSays::Flawed,
        Outcome::GaveUp => StatusSays::GaveUp,
        Outcome::Failed => StatusSays::NoAnswer,
        Outcome::Declined => StatusSays::Declined,
        Outcome::Stopped => StatusSays::Interrupted,
        Outcome::Done | Outcome::Asked if has_answer => StatusSays::FirstLine,
        Outcome::Done | Outcome::Asked => StatusSays::Done,
    }
}

/// Where the page of all sessions has one, by how it stands itself and how one `inside` it does (`heading` goes through
/// them all). One that is idle while a part of its work goes on, or needs the person, is found where that part would be.
/// What failed inside is for the session that started it to deal with, and nothing inside opens a resolved one.
pub fn status_group(own: Stands, inside: Stands) -> Stands {
    match (own, inside) {
        (Stands::Open { .. }, Stands::Open { status: Status::NeedsYou | Status::Working }) => own.max(inside),
        _ => own,
    }
}

/// Whether the row of a session has the dot that says "something here that you have not seen". Only an idle one: every
/// other status says more than the dot would. `has_news`: it said something since the person last opened it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn shows_dot(standing: Stands, has_news: bool) -> bool {
    has_news && standing == (Stands::Open { status: Status::Idle })
}

/// Whether a session counts in the number on the button that opens the page of all sessions: one that needs the person,
/// or that failed. Never an idle or a resolved one.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_counted(standing: Stands) -> bool {
    matches!(standing, Stands::Open { status: Status::NeedsYou | Status::Failed })
}

/// What the person is told outside the app when a session comes to stand so. Nothing for one that is idle: finished work
/// waits with its dot. That everybody in a project is done is still said once, for the project and not for a session.
#[cfg_attr(not(kani), uniffi::export)]
pub fn status_notice(standing: Stands) -> Option<Notice> {
    match standing {
        Stands::Open { status: Status::NeedsYou } => Some(Notice::Asks),
        Stands::Open { status: Status::Failed } => Some(Notice::Stopped),
        Stands::Open { status: Status::Working | Status::Idle } | Stands::Resolved => None,
    }
}

/// How one task of a session is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum TaskState {
    Open,
    Doing,
    Done,
}

/// The sign beside one task.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TaskSign {
    /// An empty circle.
    Open,
    /// The circle that turns: this is being done now.
    Turning,
    /// The same circle, half filled and still: this is where it goes on.
    Place,
    /// A tick.
    Done,
    /// Struck through: the session was resolved before this was done, and it counts no longer.
    Dropped,
}

/// The sign of a task follows the status of its session. Tasks never change a status, and no task has a pause sign.
#[cfg_attr(not(kani), uniffi::export)]
pub fn task_sign(task: TaskState, standing: Stands) -> TaskSign {
    match (task, standing) {
        (TaskState::Done, _) => TaskSign::Done,
        (_, Stands::Resolved) => TaskSign::Dropped,
        (TaskState::Doing, Stands::Open { status: Status::Working }) => TaskSign::Turning,
        (TaskState::Doing, Stands::Open { .. }) => TaskSign::Place,
        (TaskState::Open, Stands::Open { .. }) => TaskSign::Open,
    }
}

/// How many of a session's tasks count as left to do, of those not done. None of a resolved one.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tasks_left(standing: Stands, open: u32, doing: u32) -> u32 {
    match standing {
        Stands::Resolved => 0,
        Stands::Open { .. } => open.saturating_add(doing),
    }
}

/// How long a thread rests before it is resolved without anybody saying so.
pub const UNUSED_SECONDS: u64 = 7 * 24 * 60 * 60;

/// Whether a thread that nobody wrote to, that said nothing and that was not looked at for `unused` seconds is resolved. Not
/// while it, or one it started, is at work or needs the person (`is_live`), and not while it `has_news` that they have
/// not seen: somebody who was away for two weeks finds everything where it was.
#[cfg_attr(not(kani), uniffi::export)]
pub fn resolves_by_itself(standing: Stands, is_live: bool, has_news: bool, unused: u64) -> bool {
    let rests = matches!(standing, Stands::Open { status: Status::Idle | Status::Failed });
    rests && !is_live && !has_news && unused >= UNUSED_SECONDS
}

/// The marks that an older app showed, for the table that says where each went. Nothing shows them any more.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum OldMark {
    Resolved,
    Done,
    /// Some tasks were not begun.
    Open,
    Paused,
    Working,
    Failed,
    Waiting,
}

/// Where a session that an older app showed with `mark` stands now. No mark was ever saved, so this moves nothing: it is
/// the table of the change, and the proofs hold the new statuses against it. `is_at_work`: its agent had work under way,
/// so that "paused" came from a project that stood still. `still`: as it stands now.
pub fn old_mark_stands(mark: OldMark, is_at_work: bool, still: Standstill) -> Stands {
    let open = |status| Stands::Open { status };
    match mark {
        OldMark::Resolved => Stands::Resolved,
        OldMark::Waiting => open(Status::NeedsYou),
        OldMark::Failed => open(Status::Failed),
        OldMark::Working => open(Status::Working),
        // Paused by a project that stood still: by what stands in its way now.
        OldMark::Paused if is_at_work => open(match still {
            Standstill::Lasting => Status::Failed,
            Standstill::Stopped => Status::Idle,
            Standstill::Passing | Standstill::Moving => Status::Working,
        }),
        // Paused because the person or an agent stopped it, or because a task was begun and its turn was over. Done, and
        // tasks that were not begun: the turn was over.
        OldMark::Paused | OldMark::Open | OldMark::Done => open(Status::Idle),
    }
}

/// What an older app kept of a session that has no seat.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct OldRecord {
    /// It has a seat in the tree that was saved with it.
    pub is_seated: bool,
    /// How its work ended, if it was set aside.
    pub aside: Option<Outcome>,
    pub is_resolved: bool,
}

/// What a newer app makes of it: a place for every record, whatever was written. A record without a seat and without
/// anything kept of it was being started when the app was ended, and stands as interrupted. `None`: it has a seat, and
/// the tree says where it is.
#[cfg_attr(not(kani), uniffi::export)]
pub fn carried_place(old: OldRecord) -> Option<Place> {
    match (old.is_seated, old.aside) {
        // A seat counts before what was kept: nothing that runs is resolved. The app drops what was kept.
        (true, _) => None,
        (false, Some(outcome)) => Some(Place::Aside { outcome, is_resolved: old.is_resolved }),
        (false, None) => Some(Place::Aside { outcome: Outcome::Stopped, is_resolved: old.is_resolved }),
    }
}
