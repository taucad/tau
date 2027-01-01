//! Which model a thread asks, and who may change that (D803, D804, D805).
//!
//! There are three places, and each gives its model to the next only once, when that one is made (D818, D819):
//!
//! - The app's default is what a new project begins with. Afterwards the project has its own, and no change of the app's
//!   default reaches it (`project_models_seeded`).
//! - The project has the coordinator's model (`usual`), which its own conversation asks, and what new threads start with
//!   (`started`), which is the coordinator's until the person says something else.
//! - A thread gets its model when it starts and keeps it (`start_pick`). No change of the other two reaches it.
//!
//! The person may also say "use only this", which holds for every thread over any choice that is older, until they lift
//! it. In the Workers setup a worker that the coordinator starts is what a thread is in the other (`keeps_own_model`).
//! Everybody else, such as a helper, asks what its starter asks.
//!
//! A model changes only when the person asks: with their own hand, or through an agent that names the message of theirs
//! it stands on. Every message that the person writes has a number, in the order they wrote them, and so has every choice
//! they make with their hand. The core keeps the count. An instruction with a higher number wins, however late the one
//! with the lower number arrives. A change counts from the thread's next request. The request that is under way goes on,
//! and its answer is kept and marked with the model that it was sent to.
//!
//! A model is a number here, and `core/src/models.rs` has the same functions with names for the app. `AUTO` means that
//! the app picks one for each request.
//!
//! 0. `model_in_force`: the model that a thread's next request goes to.
//! 1. `said_next`, `number_given` and `project_models_mended`: the count of the person's instructions, and a record from
//!    a file put right.
//! 2. `quote_counts` and `quote_found`: which message of the person's an agent stands on.
//! 3. `project_models_seeded`, `keeps_own_model`, `start_model` and `start_pick`: the model of a new project and of a new thread.
//! 4. `scope_meant` and `switch_step`: what a pick or a call is for, and one attempt to change a model.
//! 5. `flight_step`: a request is sent, answered, failed or dropped, which model the answer is marked with, and whether
//!    the next request goes to another one.
//! 6. `remedy_scope`: what the card of a thread whose model failed changes.

use super::agents::Topology;

/// The app picks a model for each request.
pub const AUTO: u32 = 0;

/// What the person said for the whole project.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct ProjectModels {
    /// The project's model, which is the coordinator's: what the project's own conversation asks. `AUTO`: the app picks.
    pub usual: u32,
    /// The number of the instruction that `usual` stands on. Zero: nobody said, or an older app wrote it.
    pub usual_since: u64,
    /// What new threads start with. `None`: nobody said, so it is the coordinator's model at that moment.
    pub started: Option<u32>,
    /// The number of the instruction that `started` stands on.
    pub started_since: u64,
    /// "Use only this": the model of every thread whose own choice is older. `AUTO`: no such instruction holds, and
    /// every thread asks its own.
    pub only: u32,
    /// The number of the instruction that `only` stands on, also when that instruction lifted it.
    pub only_since: u64,
    /// The number of the person's newest instruction: how many messages and choices of theirs were counted.
    pub said: u64,
}

/// The model of one thread. The project's own conversation never has one chosen: for it only `flight` is kept.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct ThreadModel {
    /// Its own model, since it started. `None` only for the project's own conversation, which asks the project's, and for
    /// a thread from an older app until its project is opened (`thread_model_mended`).
    pub chosen: Option<u32>,
    /// The number of the instruction that `chosen` stands on. Zero: its starter chose at the start without words of the
    /// person's, or an older app wrote it.
    pub since: u64,
    /// The model that its request under way was sent to. None while no request is under way.
    pub flight: Option<u32>,
}

/// Nothing was said yet.
pub fn project_models_initial() -> ProjectModels {
    ProjectModels { usual: AUTO, usual_since: 0, started: None, started_since: 0, only: AUTO, only_since: 0, said: 0 }
}

/// What a new project says about models: the app's default at that moment, and nothing else. The project keeps it, so what
/// the app's default is later is not asked again.
pub fn project_models_seeded(default: u32) -> ProjectModels {
    ProjectModels { usual: default, ..project_models_initial() }
}

/// Whether an agent has a model of its own from its start: every thread, and a worker of the coordinator's, which is what a
/// thread is in the Workers setup. Any other worker and every helper asks what its starter asks.
#[cfg_attr(not(kani), uniffi::export)]
pub fn keeps_own_model(is_thread: bool, is_worker: bool, by_coordinator: bool) -> bool {
    is_thread || (is_worker && by_coordinator)
}

/// Whether the coordinator of this setup starts agents that keep a model of their own. Only then is there something to
/// choose beside the coordinator's model.
#[cfg_attr(not(kani), uniffi::export)]
pub fn starts_with_own_model(topology: &Topology) -> bool {
    let starts = topology.roles.first().map_or(0, |role| role.starts);
    (0..topology.roles.len()).any(|place| place < 8 && starts >> place & 1 == 1 && keeps_own_model(place == 1, place == 2, true))
}

/// The record of the project's own conversation, which has no model of its own.
pub fn thread_model_initial() -> ThreadModel {
    ThreadModel { chosen: None, since: 0, flight: None }
}

/// The model that the thread's next request goes to: "only this" where the person said so after the thread's own choice,
/// otherwise its own choice, otherwise the project's model.
pub fn model_in_force(project: ProjectModels, thread: ThreadModel) -> u32 {
    if is_limited(project, thread) { project.only } else { thread.chosen.unwrap_or(project.usual) }
}

/// Whether "use only this" holds for the thread now.
pub fn is_limited(project: ProjectModels, thread: ThreadModel) -> bool {
    project.only != AUTO && project.only_since > thread.since
}

/// What the header of a thread says beside its model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ModelFrom {
    /// "Only ‹model›": the person said so for all threads.
    Only,
    /// Its own choice.
    Own,
    /// It is the project's: the coordinator's own conversation.
    Project,
}

/// Where the model in force comes from, for the row that is ticked in the thread's menu.
pub fn model_from(project: ProjectModels, thread: ThreadModel) -> ModelFrom {
    match thread.chosen {
        _ if is_limited(project, thread) => ModelFrom::Only,
        Some(_) => ModelFrom::Own,
        None => ModelFrom::Project,
    }
}

/// The person wrote a message, in whichever conversation of the project. The record with the count raised by one: its
/// `said` is the number of that message, which is kept with it and shown to agents beside it.
pub fn said_next(project: ProjectModels) -> ProjectModels {
    ProjectModels { said: project.said.saturating_add(1), ..project }
}

/// Whether the numbers of a record are as the rules leave them: nothing stands on an instruction that was not counted,
/// "only this" stands on one and is then the project's model too, and whatever was said for the project or for new threads
/// is no newer than what was last said for all, because both lift "only this".
pub fn models_fit(project: ProjectModels, thread: ThreadModel) -> bool {
    project.usual_since <= project.only_since
        && project.started_since <= project.only_since
        && project.only_since <= project.said
        && thread.since <= project.said
        && (project.only == AUTO || (project.only_since > 0 && project.usual == project.only && project.usual_since == project.only_since))
}

/// The number of a message of the person's, in a project that is opened. `place`: where it stands among all of them in
/// the order of their times, from zero. `kept`: the number it has, or zero. `highest`: the highest number that stands
/// anywhere in the project, on a message or in a record. An older app counted nothing: then they are numbered from one.
/// Where anything was counted before, a message that an older app wrote since stays without a number: no agent can stand
/// on it, and no number is given twice.
pub fn number_given(place: u64, kept: u64, highest: u64) -> u64 {
    if highest == 0 { place.saturating_add(1) } else { kept }
}

/// The project's record as it is read from a file, put right. `highest`: the highest number on a message
/// ([`number_given`]) or in a thread's record. Whatever the file says, no instruction is newer than the count afterwards,
/// and a limit that stands on no instruction is none.
pub fn project_models_mended(project: ProjectModels, highest: u64) -> ProjectModels {
    let said = project.said.max(highest).max(project.usual_since).max(project.started_since).max(project.only_since);
    let only = if project.only_since == 0 { AUTO } else { project.only };
    let project = ProjectModels { started_since: project.started_since.min(project.only_since), ..project };
    if only == AUTO {
        ProjectModels { usual_since: project.usual_since.min(project.only_since), only, said, ..project }
    } else {
        // Under "only this" the project's model is that one.
        ProjectModels { usual: only, usual_since: project.only_since, only, said, ..project }
    }
}

/// A thread's record as it is read from a file, put right against the project's, which was put right first. One from an
/// older app that followed the project gets what it asks now, and keeps it.
pub fn thread_model_mended(project: ProjectModels, thread: ThreadModel) -> ThreadModel {
    // Nothing was under way when the file was written, or the request went with the app that sent it.
    ThreadModel { chosen: thread.chosen.or(Some(start_model(project))), since: thread.since.min(project.said), flight: None }
}

/// Whether words that an agent gives count as the person's instruction. `quoted`: how many words the agent gave.
/// `written`: how many the message has. `is_there`: the agent's words stand in it, whole words in their order. It takes
/// the whole message or at least three words of it, so that "ok" in a later message does not carry a change that an
/// earlier one asked for.
#[cfg_attr(not(kani), uniffi::export)]
pub fn quote_counts(quoted: u32, written: u32, is_there: bool) -> bool {
    is_there && quoted > 0 && (quoted >= 3 || quoted == written)
}

/// One message of the person's, for [`quote_found`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct SaidOnce {
    pub number: u64,
    /// The agent's words count as a quote of it ([`quote_counts`]).
    pub holds: bool,
}

/// The number of the message that an agent's call stands on. `written`: the person's messages. `named`: the number
/// that the agent gave. With a number, only that message is looked at, and no other makes up for it. Without one it is
/// the oldest message that holds the words, never the newest: a later message that happens to hold them too gives the
/// call no newer number than the instruction has.
pub fn quote_found(written: &[SaidOnce], named: Option<u64>) -> Option<u64> {
    let mut found: Option<u64> = None;
    for one in written {
        let is_meant = named.is_none_or(|number| number == one.number);
        if one.holds && is_meant && one.number != 0 && found.is_none_or(|number| one.number < number) {
            found = Some(one.number);
        }
    }
    found
}

/// What a thread starts with where nobody names a model for it: the one that alone may be used, then the person's choice for
/// new threads, then the coordinator's.
pub fn start_model(project: ProjectModels) -> u32 {
    if project.only != AUTO { project.only } else { project.started.unwrap_or(project.usual) }
}

/// The model of a thread that is started now, which it keeps. `named`: what the agent that starts it asks for, or `AUTO` when it names
/// none. `asked`: the number of the person's message that asks for this model for this thread, where the agent quoted
/// one ([`quote_found`]), and zero otherwise.
///
/// What the person asked for this thread counts when nothing they said for all threads is newer. Without that it
/// is what the project gives to new threads ([`start_model`]). Only where that leaves the choice to the app does the
/// starter's wish count. `is_offered`: the person can use the model. Where they cannot, the thread starts as if none was
/// named, and the starter is told which models there are.
pub fn start_pick(project: ProjectModels, named: u32, asked: u64, is_offered: bool) -> ThreadModel {
    let named = if is_offered { named } else { AUTO };
    let own = |model, since| ThreadModel { chosen: Some(model), since, flight: None };
    if named != AUTO && asked != 0 && asked <= project.said && asked >= project.only_since {
        own(named, asked)
    } else {
        let given = start_model(project);
        own(if given == AUTO { named } else { given }, 0)
    }
}

/// Who asks for the change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Switcher {
    /// The person: in a menu, in the project's settings, or by choosing an answer to a question.
    Person,
    /// The agent of the project's own conversation.
    Coordinator,
    /// A thread's agent. `is_own`: the thread it names is its own.
    Thread { is_own: bool },
    /// A worker or a helper, which the person cannot write to.
    Worker,
}

/// What is to change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum SwitchScope {
    /// One thread.
    One,
    /// The project's model: what its own conversation asks, and what new threads start with where nothing was chosen for
    /// them. Threads that there are keep theirs. It lifts "only this".
    Project,
    /// What new threads start with. It changes no thread that there is, and lifts "only this". Without a model: the
    /// coordinator's.
    Started,
    /// "Use only this from now on": every thread, over its own choice, and the project's model. Without a model: "any
    /// model again", which gives each thread its own choice back.
    All,
}

/// What a pick or a call is for. `names_other`: it names a thread that is not the one it is made in. `word`: what was
/// said beside the model, `Project`, `Started` or `All`, or nothing. `is_main`: it is made in the project's own conversation, by the
/// person in the composer or by its agent. `leaves_it`: it names no model and leaves the choice to the app.
///
/// The narrowest wins: one thread before a word for all. Without either a thread means itself, and the project's own
/// conversation means the project, because it has no choice of its own. While "only this" holds, another model picked
/// there is the one that only is used from now on; leaving the choice to the app is said for the project, which lifts the
/// limit too, or the model of the limit would stay the project's.
pub fn scope_meant(project: ProjectModels, is_main: bool, names_other: bool, word: Option<SwitchScope>, leaves_it: bool) -> SwitchScope {
    match word {
        _ if names_other => SwitchScope::One,
        Some(SwitchScope::Project) => SwitchScope::Project,
        Some(SwitchScope::Started) => SwitchScope::Started,
        Some(SwitchScope::All) => SwitchScope::All,
        _ if !is_main => SwitchScope::One,
        _ if project.only != AUTO && !leaves_it => SwitchScope::All,
        _ => SwitchScope::Project,
    }
}

/// One attempt to change a model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct SwitchAsk {
    pub by: Switcher,
    pub scope: SwitchScope,
    /// The model. `None`: no choice here. New threads then start with the
    /// coordinator's, for all threads it lifts "only this", and for one thread and for the project it leaves the choice to
    /// the app.
    pub model: Option<u32>,
    /// The number of the person's message that an agent stands on ([`quote_found`]), or zero when it found none. The
    /// person's own hand needs none: the core gives it the next number.
    pub said: u64,
    /// The person can use this model, and has allowed the company behind it.
    pub is_offered: bool,
}

/// Why a model stays as it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Unswitched {
    /// No message of the person's asks for it: none with that number holds the words, or the agent gave none.
    NotAsked,
    /// A thread changes only its own model, and a worker none.
    NotYours,
    /// The person has said something else since.
    Older,
    /// There is no such model for them.
    NoSuchModel,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SwitchMeets {
    Switched,
    /// It is so already, by the same instruction.
    Already,
    /// It is written down, and something that the person said later holds over it. A thread's own choice under a later
    /// "only this" counts again when they lift that. "Only this" that arrives after the word that lifted it is the
    /// project's model and no limit.
    Waits,
    Stays { why: Unswitched },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SwitchStep {
    pub project: ProjectModels,
    pub thread: ThreadModel,
    pub meets: SwitchMeets,
}

/// One attempt. `thread` is the one that `SwitchScope::One` names, and stays as it is for the other scopes. Nothing but
/// these two records can change: the function is given no conversation, no tasks and no tree, and returns none.
pub fn switch_step(project: ProjectModels, thread: ThreadModel, ask: SwitchAsk) -> SwitchStep {
    let stays = |why| SwitchStep { project, thread, meets: SwitchMeets::Stays { why } };
    let is_person = ask.by == Switcher::Person;
    let allowed = match (ask.by, ask.scope) {
        (Switcher::Person | Switcher::Coordinator, _) => true,
        (Switcher::Thread { is_own }, SwitchScope::One) => is_own,
        (Switcher::Thread { .. }, _) | (Switcher::Worker, _) => false,
    };
    if !allowed {
        return stays(Unswitched::NotYours);
    }
    // An agent stands on a message that was counted. The person's hand is their newest instruction by itself.
    if !is_person && (ask.said == 0 || ask.said > project.said) {
        return stays(Unswitched::NotAsked);
    }
    if ask.model.is_some_and(|model| model != AUTO) && !ask.is_offered {
        return stays(Unswitched::NoSuchModel);
    }
    let said = if is_person { project.said.saturating_add(1) } else { ask.said };
    let (mut project, mut thread) = (project, thread);
    if is_person {
        project.said = said;
    }
    // The instruction in force for this scope, and what it says.
    let (since, now, to) = match ask.scope {
        SwitchScope::One => (thread.since, thread.chosen, Some(ask.model.unwrap_or(AUTO))),
        SwitchScope::Project => (project.usual_since, Some(project.usual), Some(ask.model.unwrap_or(AUTO))),
        SwitchScope::Started => (project.started_since, project.started, ask.model),
        SwitchScope::All => (project.only_since, Some(project.only), Some(ask.model.unwrap_or(AUTO))),
    };
    // Of two instructions with one number the first that arrives stands. The person's own hand is never older.
    if !is_person && said <= since {
        // "Only this" that arrives after the word that lifted it is no limit any more, and is still what the person
        // last said the project's model is, if they have not said that since.
        let is_usual_news = ask.scope == SwitchScope::All && to != Some(AUTO) && said > project.usual_since;
        if is_usual_news {
            project.usual = to.unwrap_or(AUTO);
            project.usual_since = said;
            return SwitchStep { project, thread, meets: SwitchMeets::Waits };
        }
        let meets = if said == since && to == now { SwitchMeets::Already } else { SwitchMeets::Stays { why: Unswitched::Older } };
        return SwitchStep { project, thread, meets };
    }
    match ask.scope {
        SwitchScope::One => {
            thread.chosen = to;
            thread.since = said;
        }
        SwitchScope::Project => {
            project.usual = to.unwrap_or(AUTO);
            project.usual_since = said;
            lift(&mut project, said, is_person);
        }
        SwitchScope::Started => {
            project.started = to;
            project.started_since = said;
            lift(&mut project, said, is_person);
        }
        SwitchScope::All => {
            project.only = to.unwrap_or(AUTO);
            project.only_since = said;
            // "Use only this" is also what the project says from now on.
            if project.only != AUTO {
                project.usual = project.only;
                project.usual_since = said;
            }
        }
    }
    // One message may say something for all threads and something else for one of them. Then the one counts for it, in
    // whichever order the two arrive: "only this" holds over choices that are older, not over one with its own number.
    // A word for new threads that is older than "only this" waits for the day that is lifted.
    let waits = match ask.scope {
        SwitchScope::One => is_limited(project, thread),
        SwitchScope::Started => project.only != AUTO,
        SwitchScope::Project | SwitchScope::All => false,
    };
    SwitchStep { project, thread, meets: if waits { SwitchMeets::Waits } else { SwitchMeets::Switched } }
}

/// A newer word about which model is asked lifts "only this", which would hide it.
fn lift(project: &mut ProjectModels, said: u64, is_person: bool) {
    if is_person || project.only_since < said {
        project.only = AUTO;
        project.only_since = said;
    }
}

/// Whether a conversation gets the quiet line "Model: ‹model›" after a change. `is_other`: the model in force for its own
/// agent is another one than before. `is_asked_here`: the words that asked for the change were written in it, or the hand
/// that made it was in its menu. So the line stands in every thread whose model changed, and where the person asked. What
/// new threads start with is no model of a conversation that there is, so it puts the line nowhere.
#[cfg_attr(not(kani), uniffi::export)]
pub fn says_model(is_other: bool, is_asked_here: bool, scope: SwitchScope, meets: SwitchMeets) -> bool {
    meets == SwitchMeets::Switched && (is_other || (is_asked_here && scope != SwitchScope::Started))
}

/// What happens to a thread's request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum FlightEvent {
    /// A request is composed and sent. `picked`: the model that the app would pick now, which counts where the choice
    /// is left to it. `is_local`: the thread asks the model on the device, because the person keeps the project there
    /// or Tau cannot be reached. Then `picked` is that model, and no choice is looked at.
    Sent { picked: u32, is_local: bool },
    /// Its answer came, whole or cut off.
    Answered,
    /// It brought no answer. `picked` and `is_local` as for the next request, so the app has let the model that failed
    /// rest before it picks.
    Failed { picked: u32, is_local: bool },
    /// It was given up: interrupted, void after a pause, or the thread was resolved.
    Dropped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FlightStep {
    pub thread: ThreadModel,
    /// The model that the request is sent to.
    pub asks: Option<u32>,
    /// The model that the answer is marked with, for good.
    pub made_by: Option<u32>,
    /// The model that did not answer: the one that the card names and that rests, whatever was chosen since.
    pub failed: Option<u32>,
    /// The next request goes to another model than the one that failed, because the person has chosen another since or
    /// because the app picks. Then the failure says nothing about the next request (`fault_meets`).
    pub goes_elsewhere: bool,
}

/// The answer is marked with the model that the request was sent to, never with the one in force when it arrives, and a
/// failure is that model's.
pub fn flight_step(project: ProjectModels, thread: ThreadModel, event: FlightEvent) -> FlightStep {
    let landed = ThreadModel { flight: None, ..thread };
    let over = FlightStep { thread: landed, asks: None, made_by: None, failed: None, goes_elsewhere: false };
    match event {
        FlightEvent::Sent { picked, is_local } => {
            let model = model_asked(project, thread, picked, is_local);
            FlightStep { thread: ThreadModel { flight: Some(model), ..thread }, asks: Some(model), ..over }
        }
        FlightEvent::Answered => FlightStep { made_by: thread.flight, ..over },
        FlightEvent::Failed { picked, is_local } => {
            let next = model_asked(project, thread, picked, is_local);
            FlightStep { failed: thread.flight, goes_elsewhere: thread.flight.is_some_and(|model| model != next), ..over }
        }
        FlightEvent::Dropped => over,
    }
}

/// The model that a request of the thread goes to now. `picked` and `is_local` as above.
pub fn model_asked(project: ProjectModels, thread: ThreadModel, picked: u32, is_local: bool) -> u32 {
    match model_in_force(project, thread) {
        _ if is_local => picked,
        AUTO => picked,
        chosen => chosen,
    }
}

/// What another model picked on the card of a failure is for: what the thread asks the failed one by. A thread's own is
/// changed for that thread, and the coordinator's for the project. While "only this" holds it is for all: another model for
/// one of them would not be asked under it.
pub fn remedy_scope(project: ProjectModels, thread: ThreadModel) -> SwitchScope {
    match model_from(project, thread) {
        ModelFrom::Own => SwitchScope::One,
        ModelFrom::Only | ModelFrom::Project if project.only != AUTO => SwitchScope::All,
        ModelFrom::Only | ModelFrom::Project => SwitchScope::Project,
    }
}
