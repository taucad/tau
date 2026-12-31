//! Which model a thread asks, and who may change that (D803, D804, D805).
//!
//! The model of a thread changes only when the person asks: with their own hand, or through an agent that names the
//! words of theirs it stands on. Every instruction of the person has a number, in the order they gave them: each message
//! they write and each choice they make in a menu gets the next one. An instruction with a higher number wins, however
//! late the one with the lower number arrives. A change counts from the thread's next request. The request that is under
//! way goes on, and its answer is kept and marked with the model that it was sent to.
//!
//! A model is a number here. `AUTO` means that the app picks one for each request, as it does today.
//!
//! 0. `model_in_force`: the model that a thread's next request goes to.
//! 1. `start_pick`: the model of a new thread, within what the person allowed.
//! 2. `switch_step`: one attempt to change it.
//! 3. `flight_step`: a request is sent, answered or dropped, and which model the answer is marked with.
//! 4. `thought_is_own`: whether what a model thought goes back to the model that is asked next.

/// The app picks a model for each request.
pub const AUTO: u32 = 0;

/// What the person said for the whole project.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct ProjectModels {
    /// What a new thread gets when the agent that starts it names none.
    pub usual: u32,
    /// The number of the instruction that `usual` stands on. Zero: nobody said.
    pub usual_since: u64,
    /// "Use only this": the model of every thread whose own choice is older, and of every new one. `AUTO`: no such
    /// instruction holds, and those threads are back to what the app picks.
    pub only: u32,
    /// The number of the instruction that `only` stands on.
    pub only_since: u64,
}

/// The model of one thread.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct ThreadModel {
    /// What was chosen for it: at its start, or by the person since.
    pub chosen: u32,
    /// The number of the instruction that `chosen` stands on. A choice made at the start has the number that the
    /// project's "only" had then, so that it holds until the person says something newer.
    pub since: u64,
    /// The model that its request under way was sent to. None while no request is under way.
    pub flight: Option<u32>,
}

/// Nothing was said yet.
#[cfg_attr(not(kani), uniffi::export)]
pub fn project_models_initial() -> ProjectModels {
    ProjectModels { usual: AUTO, usual_since: 0, only: AUTO, only_since: 0 }
}

/// The model that the thread's next request goes to: its own choice, unless the person has said something for all
/// threads since.
#[cfg_attr(not(kani), uniffi::export)]
pub fn model_in_force(project: ProjectModels, thread: ThreadModel) -> u32 {
    if project.only_since > thread.since { project.only } else { thread.chosen }
}

/// The limit that the person set for new threads, if one holds: "use only this", unless they have since said what new
/// threads get.
pub fn start_limit(project: ProjectModels) -> Option<u32> {
    if project.only != AUTO && project.only_since >= project.usual_since { Some(project.only) } else { None }
}

/// The model of a thread that is started now. `named`: what the agent that starts it asks for, or `AUTO` when it names
/// none. `asked`: the number of the person's message that asks for this model for this thread, where the agent quoted
/// one, and zero otherwise. What the person asked for this thread counts when it is their newest word on it. Without
/// that, their limit counts, then the agent's wish, then what they said new threads get.
#[cfg_attr(not(kani), uniffi::export)]
pub fn start_pick(project: ProjectModels, named: u32, asked: u64) -> ThreadModel {
    if named != AUTO && asked > project.only_since {
        return ThreadModel { chosen: named, since: asked, flight: None };
    }
    let chosen = match start_limit(project) {
        Some(only) => only,
        None if named != AUTO => named,
        None => project.usual,
    };
    ThreadModel { chosen, since: project.only_since, flight: None }
}

/// Who asks for the change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Switcher {
    /// The person, in a menu or on a card.
    Person,
    /// The agent of the project's own conversation.
    Coordinator,
    Thread,
    /// A worker or a helper, which the person cannot write to.
    Worker,
}

/// What is to change.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum SwitchScope {
    /// One thread. `is_own`: it is the thread that asks.
    One { is_own: bool },
    /// What new threads get.
    New,
    /// Every thread, and new ones: "use only this from now on". With `AUTO`: any model again.
    All,
}

/// One attempt to change a model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct SwitchAsk {
    pub by: Switcher,
    pub scope: SwitchScope,
    pub model: u32,
    /// The number of the person's instruction that this stands on: their choice in the menu, or the message that an
    /// agent quotes.
    pub said: u64,
    /// Words of the person's that the agent gave are in that message. The app looks, the agent does not say.
    pub has_quote: bool,
    /// The person can use this model, and has allowed the company behind it.
    pub is_offered: bool,
}

/// Why a model stays as it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Unswitched {
    /// No words of the person's ask for it. An agent that thinks another model would do better suggests it to them.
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
    Stays { why: Unswitched },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct SwitchStep {
    pub project: ProjectModels,
    pub thread: ThreadModel,
    pub meets: SwitchMeets,
}

/// One attempt. `thread` is the one that `SwitchScope::One` names, and stays as it is for the other scopes. Nothing but
/// these two records can change: the function is given no conversation, no tasks and no tree, and returns none.
#[cfg_attr(not(kani), uniffi::export)]
pub fn switch_step(project: ProjectModels, thread: ThreadModel, ask: SwitchAsk) -> SwitchStep {
    let stays = |why| SwitchStep { project, thread, meets: SwitchMeets::Stays { why } };
    let allowed = match (ask.by, ask.scope) {
        (Switcher::Person | Switcher::Coordinator, _) => true,
        (Switcher::Thread, SwitchScope::One { is_own }) => is_own,
        (Switcher::Thread, _) | (Switcher::Worker, _) => false,
    };
    if !allowed {
        return stays(Unswitched::NotYours);
    }
    if ask.by != Switcher::Person && !ask.has_quote {
        return stays(Unswitched::NotAsked);
    }
    if ask.model != AUTO && !ask.is_offered {
        return stays(Unswitched::NoSuchModel);
    }
    // The instruction in force for this scope, and what it says.
    let (since, now) = match ask.scope {
        SwitchScope::One { .. } => (thread.since.max(project.only_since), model_in_force(project, thread)),
        SwitchScope::New => (project.usual_since, project.usual),
        SwitchScope::All => (project.only_since, project.only),
    };
    // One message may say something for all threads and something else for one of them. Then the one counts for it,
    // in whichever order the two arrive: equal numbers leave a thread's own choice in force.
    let ties = matches!(ask.scope, SwitchScope::One { .. }) && ask.said == project.only_since && ask.said > thread.since;
    if ask.said < since || (ask.said == since && !ties) {
        return if ask.said == since && ask.model == now {
            SwitchStep { project, thread, meets: SwitchMeets::Already }
        } else {
            stays(Unswitched::Older)
        };
    }
    let (mut project, mut thread) = (project, thread);
    match ask.scope {
        SwitchScope::One { .. } => {
            thread.chosen = ask.model;
            thread.since = ask.said;
        }
        SwitchScope::New => {
            project.usual = ask.model;
            project.usual_since = ask.said;
        }
        SwitchScope::All => {
            project.only = ask.model;
            project.only_since = ask.said;
        }
    }
    SwitchStep { project, thread, meets: SwitchMeets::Switched }
}

/// What happens to a thread's request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum FlightEvent {
    /// A request is composed and sent. `picked`: the model that the app would pick now, which counts where the choice
    /// is left to it.
    Sent { picked: u32 },
    /// Its answer came, whole or cut off.
    Answered,
    /// It was given up: interrupted, void after a pause, or the thread was resolved.
    Dropped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct FlightStep {
    pub thread: ThreadModel,
    /// The model that the request is sent to.
    pub asks: Option<u32>,
    /// The model that the answer is marked with, for good.
    pub made_by: Option<u32>,
}

/// The answer is marked with the model that the request was sent to, never with the one in force when it arrives.
#[cfg_attr(not(kani), uniffi::export)]
pub fn flight_step(project: ProjectModels, thread: ThreadModel, event: FlightEvent) -> FlightStep {
    match event {
        FlightEvent::Sent { picked } => {
            let model = model_asked(project, thread, picked);
            FlightStep { thread: ThreadModel { flight: Some(model), ..thread }, asks: Some(model), made_by: None }
        }
        FlightEvent::Answered => FlightStep { thread: ThreadModel { flight: None, ..thread }, asks: None, made_by: thread.flight },
        FlightEvent::Dropped => FlightStep { thread: ThreadModel { flight: None, ..thread }, asks: None, made_by: None },
    }
}

/// The model that a request of the thread goes to now. `picked` as above.
#[cfg_attr(not(kani), uniffi::export)]
pub fn model_asked(project: ProjectModels, thread: ThreadModel, picked: u32) -> u32 {
    match model_in_force(project, thread) {
        AUTO => picked,
        chosen => chosen,
    }
}

/// Whether what a model thought, in an answer marked `made_by`, is its own for the model that is asked now. Only then
/// does the thought go back as a thought (`replay_thought`, `same_model`). Otherwise the answer goes back as words, and
/// the thought is left out.
#[cfg_attr(not(kani), uniffi::export)]
pub fn thought_is_own(made_by: Option<u32>, asked: u32) -> bool {
    asked != AUTO && made_by == Some(asked)
}

/// Whether the app may take another model by itself when this one failed. Only where the person left the choice to the
/// app: a model that they chose is never changed behind their back.
#[cfg_attr(not(kani), uniffi::export)]
pub fn app_may_pick(project: ProjectModels, thread: ThreadModel) -> bool {
    model_in_force(project, thread) == AUTO
}
