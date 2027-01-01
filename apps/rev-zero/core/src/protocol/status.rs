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
//!
//! `gathered.rs` reads the place, the question and the standstill from the tree and the project's record.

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
pub enum ThreadStands {
    Resolved,
    Open { status: Status },
}

/// Where a session is, and how its work last ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Place {
    /// The person wrote in it while every seat was taken by work. Their words wait in it, and it is seated at the next
    /// free place without anybody doing anything (`seating.rs`).
    Queued,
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
    /// Another agent, which the person or the session gave it to. `works`: that agent is at work, so an answer is on
    /// its way. The question comes back to the person when that agent rests.
    Agent { works: bool },
}

/// What it means for those at work that the whole project stands still. The gravest of the reasons that hold.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Standstill {
    /// Nothing is in the way.
    Moving,
    /// It passes without the person: the phone is offline, or Tau asked for fewer requests. The app sees when the phone is
    /// back on a network and says so to the tree (`Resume`).
    Passing,
    /// The app was closed or ended in the middle of the work, or the person closed the project. Nobody said to stop. It
    /// goes on with one tap, or when the person writes.
    Left,
    /// The person paused the project. It goes on when they say.
    Held,
    /// It goes on only after the person has done something: signed in, added credit, or chosen another model.
    Lasting,
}

/// `why` is the tree's reasons to pause, as it keeps them.
#[cfg_attr(not(kani), uniffi::export)]
pub fn standstill(why: u16) -> Standstill {
    let holds = |pause| why & pause_bit(pause) != 0;
    if holds(Pause::SignedOut) || holds(Pause::NoCredit) || holds(Pause::ModelPaused) {
        Standstill::Lasting
    } else if holds(Pause::Held) {
        Standstill::Held
    } else if why & !(pause_bit(Pause::Offline) | pause_bit(Pause::Limited)) != 0 {
        // The app left, or the project was closed. So is a reason that this app does not know (`tree_mended`): one that
        // nobody here can see pass must not look like work.
        Standstill::Left
    } else if why != 0 {
        Standstill::Passing
    } else {
        Standstill::Moving
    }
}

/// Whether a session with this place has work under way.
pub fn is_at_work(place: Place) -> bool {
    match place {
        Place::Queued => true,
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
/// | The person has its question | Needs you |
/// | Set aside, and somebody resolved it | Resolved |
/// | A worker that is set aside and whose work was finished | Resolved |
/// | At work, and the project cannot go on until the person does something | Failed |
/// | At work, and the person paused the project or the app was closed | Idle |
/// | At work, or its words wait for a seat | Working |
/// | At rest, and its work failed, was given up or was declined | Failed |
/// | At rest on a question that another agent has, that agent is at work and nothing stands still | Working |
/// | At rest on a question that another agent has | Idle |
/// | A thread at rest on a question that nobody has | Needs you |
/// | At rest | Idle |
///
/// A question to the person is never behind "resolved": whoever resolves a thread drops its questions first
/// (`drops_questions`), and should one be left all the same, it is shown.
#[cfg_attr(not(kani), uniffi::export)]
pub fn session_stands(is_thread: bool, place: Place, asks: Asks, still: Standstill) -> ThreadStands {
    let open = |status| ThreadStands::Open { status };
    let outcome = match place {
        _ if asks == Asks::Person => return open(Status::NeedsYou),
        Place::Aside { is_resolved: true, .. } => return ThreadStands::Resolved,
        // A worker that has finished is done with, and nobody has to say so. One that failed stays in sight, and so
        // does one that was cut off: its work is not done.
        Place::Aside { outcome: Outcome::Done | Outcome::Flawed, .. } if !is_thread => return ThreadStands::Resolved,
        _ if is_at_work(place) => {
            return open(match still {
                Standstill::Lasting => Status::Failed,
                Standstill::Held | Standstill::Left => Status::Idle,
                Standstill::Passing | Standstill::Moving => Status::Working,
            });
        }
        Place::Seated { outcome, .. } | Place::Aside { outcome, .. } => outcome,
        Place::Queued => return open(Status::Working),
    };
    match (outcome, asks) {
        (Outcome::Failed | Outcome::GaveUp | Outcome::Declined, _) => open(Status::Failed),
        // An answer is on its way only while its holder works and the project moves.
        (Outcome::Asked, Asks::Agent { works: true }) if still <= Standstill::Passing => open(Status::Working),
        (Outcome::Asked, Asks::Agent { .. }) => open(Status::Idle),
        // A worker has no surface to ask on. What it left open is its starter's to deal with.
        (Outcome::Asked, _) if is_thread => open(Status::NeedsYou),
        _ => open(Status::Idle),
    }
}

/// The status of a session that is open, and idle for one that is resolved.
#[cfg_attr(not(kani), uniffi::export)]
pub fn status_of(standing: ThreadStands) -> Status {
    match standing {
        ThreadStands::Open { status } => status,
        ThreadStands::Resolved => Status::Idle,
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
    /// "Finished, but one thing is not right"
    Flawed,
    /// "Interrupted": the person stopped it, or it was cut off with the work of its starter.
    Interrupted,
    /// "Interrupted when the app closed": nobody said to stop.
    AppClosed,
    /// "Project on hold": the person put it on hold in its settings.
    OnHold,
    /// How its last answer begins.
    FirstLine,
    /// "Tasks left": its turn is over and not all of its tasks are done. The count stands before it.
    TasksLeft,
    /// "Finished"
    Finished,
    /// "Waiting for a free place"
    WaitsForPlace,
    /// "Waiting for the network", or for Tau's limit to pass.
    WaitsForWay,
    /// For which others it waits.
    WaitsForOthers,
    /// "Trying again"
    TriesAgain,
    /// What it does at this moment.
    Progress,
}

/// `has_answer`: it has said something. `has_tasks_left`: not all of its tasks are done.
#[cfg_attr(not(kani), uniffi::export)]
pub fn status_says(is_thread: bool, place: Place, asks: Asks, still: Standstill, has_answer: bool, has_tasks_left: bool) -> StatusSays {
    let stands = session_stands(is_thread, place, asks, still);
    if asks == Asks::Person {
        return StatusSays::Question;
    }
    if is_at_work(place) {
        return match (still, place) {
            (Standstill::Lasting, _) => StatusSays::Remedy,
            (Standstill::Held, _) => StatusSays::OnHold,
            (Standstill::Left, _) => StatusSays::AppClosed,
            (Standstill::Passing, _) => StatusSays::WaitsForWay,
            (Standstill::Moving, Place::Queued) => StatusSays::WaitsForPlace,
            (Standstill::Moving, Place::Seated { phase: Phase::Waiting, .. }) => StatusSays::WaitsForOthers,
            (Standstill::Moving, Place::Seated { phase: Phase::Backoff, .. }) => StatusSays::TriesAgain,
            (Standstill::Moving, _) => StatusSays::Progress,
        };
    }
    let outcome = match place {
        Place::Seated { outcome, .. } | Place::Aside { outcome, .. } => outcome,
        Place::Queued => Outcome::Done,
    };
    match outcome {
        Outcome::Asked if matches!(asks, Asks::Agent { .. }) && stands != ThreadStands::Resolved => StatusSays::AskedOther,
        Outcome::Asked if stands == (ThreadStands::Open { status: Status::NeedsYou }) => {
            if has_answer { StatusSays::LastWords } else { StatusSays::NeedsYou }
        }
        Outcome::Flawed => StatusSays::Flawed,
        Outcome::GaveUp => StatusSays::GaveUp,
        Outcome::Failed => StatusSays::NoAnswer,
        Outcome::Declined => StatusSays::Declined,
        Outcome::Stopped => StatusSays::Interrupted,
        Outcome::Done | Outcome::Asked if has_answer => StatusSays::FirstLine,
        // "Finished" would promise more than is so.
        Outcome::Done | Outcome::Asked if has_tasks_left && stands != ThreadStands::Resolved => StatusSays::TasksLeft,
        Outcome::Done | Outcome::Asked => StatusSays::Finished,
    }
}

/// Where the page of all sessions has one, by how it stands itself and how one `inside` it does (`heading` goes through
/// them all). One that is idle while a part of its work goes on, or needs the person, is found where that part would be.
/// What failed inside is for the session that started it to deal with, and nothing inside opens a resolved one.
pub fn status_group(own: ThreadStands, inside: ThreadStands) -> ThreadStands {
    match (own, inside) {
        (ThreadStands::Open { .. }, ThreadStands::Open { status: Status::NeedsYou | Status::Working }) => own.max(inside),
        _ => own,
    }
}

/// Whether the row of a session has the dot that says "something here that you have not seen": whenever there is news
/// and the status does not ask for the person already. So a thread that works on while its earlier result waits unseen
/// says so, and the person knows why nobody resolves it. `has_news`: a turn of it ended, it asked, it failed or a change
/// of it landed since the person last had it open (`news_after`).
#[cfg_attr(not(kani), uniffi::export)]
pub fn shows_dot(standing: ThreadStands, has_news: bool) -> bool {
    has_news && matches!(standing, ThreadStands::Open { status: Status::Idle | Status::Working })
}

/// Whether a session counts in the number on the button that opens the page of all sessions: one that needs the person,
/// or a thread that failed. Never an idle or a resolved one, and not a worker that failed: the person cannot write to it,
/// its starter was told, and what the starter does about it is seen there. Its row still says that it failed, until the
/// starter is resolved, the person resolves it, or a week has passed.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_counted(is_thread: bool, standing: ThreadStands) -> bool {
    match standing {
        ThreadStands::Open { status: Status::NeedsYou } => true,
        ThreadStands::Open { status: Status::Failed } => is_thread,
        ThreadStands::Open { status: Status::Working | Status::Idle } | ThreadStands::Resolved => false,
    }
}

/// What the person is told outside the app when a session comes to stand so, for the same sessions. Nothing for one that
/// is idle: finished work waits with its dot. That everybody in a project is done is still said once, for the project
/// and not for a session.
#[cfg_attr(not(kani), uniffi::export)]
pub fn status_notice(is_thread: bool, standing: ThreadStands) -> Option<Notice> {
    match standing {
        _ if !is_counted(is_thread, standing) => None,
        ThreadStands::Open { status: Status::NeedsYou } => Some(Notice::Asks),
        _ => Some(Notice::Stopped),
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
pub fn task_sign(task: TaskState, standing: ThreadStands) -> TaskSign {
    match (task, standing) {
        (TaskState::Done, _) => TaskSign::Done,
        (_, ThreadStands::Resolved) => TaskSign::Dropped,
        (TaskState::Doing, ThreadStands::Open { status: Status::Working }) => TaskSign::Turning,
        (TaskState::Doing, ThreadStands::Open { .. }) => TaskSign::Place,
        (TaskState::Open, ThreadStands::Open { .. }) => TaskSign::Open,
    }
}

/// How many of a session's tasks count as left to do, of those not done. None of a resolved one.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tasks_left(standing: ThreadStands, open: u32, doing: u32) -> u32 {
    match standing {
        ThreadStands::Resolved => 0,
        ThreadStands::Open { .. } => open.saturating_add(doing),
    }
}

/// How long a thread rests before it is resolved without anybody saying so.
pub const UNUSED_SECONDS: u64 = 7 * 24 * 60 * 60;

/// Whether a thread that nobody wrote to, that said nothing and that was not looked at for `unused` seconds is resolved. Not
/// while it, or one it started, is at work or needs the person (`is_live`), and not while it `has_news` that they have
/// not seen: somebody who was away for two weeks finds everything where it was.
#[cfg_attr(not(kani), uniffi::export)]
pub fn resolves_by_itself(standing: ThreadStands, is_live: bool, has_news: bool, unused: u64) -> bool {
    let rests = matches!(standing, ThreadStands::Open { status: Status::Idle | Status::Failed });
    rests && !is_live && !has_news && unused >= UNUSED_SECONDS
}
