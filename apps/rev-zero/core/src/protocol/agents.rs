//! The tree of agents behind a project, as pure transitions.
//!
//! A person's words are served by a coordinator, which may start other agents, which may start
//! others. This module decides who may start, message, wait, ask and end, which tools an agent
//! may run, and what the host owes each agent at every moment. It holds no words, no model names
//! and no network: the host keeps those by agent and runs this function for every event.
//!
//! The shape of the tree is data, a [`Topology`]. Everything proved in `proofs/src/agents.rs` is
//! proved for every topology whose limits the machine can count, so a new one is a new value.
//!
//! Six ideas keep a tree from stalling and from doing what it may not:
//!
//! 1. An agent waits only for agents it started. Waiting follows the tree downwards, so no two
//!    agents can wait for each other. A question to the person is a report, never a wait.
//! 2. Every agent at work is owed exactly one thing by the host ([`Owed`]), or waits for an agent
//!    below it, or for the one model on the device, which the machine hands on by itself. The
//!    host settles each thing it owes: a silent connection counts as a failure.
//! 3. Only an answer of a model makes more work. What comes of one answer comes to an end by
//!    itself. How many answers a request takes has no limit: the person sees the work and can
//!    stop it, and failures one after another end it.
//! 4. An agent is never started with a permission its starter lacks, and runs a tool only while
//!    its role covers it. Words between agents carry no rights: what an agent does with them is
//!    its own doing, within its own role.
//! 5. Every agent has every tool, except where the shape of the tree or the person needs a bar
//!    ([`offers`]). The roles say who starts whom, and with that how deep the tree goes. They do
//!    not say what an agent is good at: agents settle among themselves who does what.
//! 6. An agent is named by a number that is never used again, so nothing meant for one that has
//!    ended reaches the next one in its seat.
//!
//! When a model may end its turn is still decided by `protocol::turn_step`, once for each agent.

use super::turns::{TurnDecision, TurnState, Verdict, turn_checked, turn_initial, turn_step, turn_tool_result};

/// Seats in a tree: the coordinator and every other agent that is alive. A worker's seat is free
/// the moment its work ends. A thread keeps its seat while it works or rests, and gives it up when
/// it is resolved or set aside; the project's record keeps the thread.
pub const MAXIMUM_AGENTS: usize = 8;
/// Roles a topology may name. A role's set of startable roles is one byte.
pub const MAXIMUM_ROLES: usize = 8;
/// Layers a topology may have. The coordinator is layer 0.
pub const MAXIMUM_LAYERS: u8 = 4;
/// Times one request to a model is sent again after it failed, before the agent gives up.
pub const MAXIMUM_RETRIES: u8 = 2;

/// The coordinator's number. Its seat is never free.
pub const COORDINATOR: u32 = 0;
/// In place of a seat, when the model on the device is answering nobody.
pub const NO_SEAT: u8 = u8::MAX;
const ROOT: usize = 0;

// ---------------------------------------------------------- permissions ----

/// One thing a role may be allowed. A tool names the ones it needs, and the host runs it only
/// when [`tree_allows`] says the agent holds them all.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Permission {
    /// Take and view pictures and measurements of the model.
    Look,
    /// Read the model's text and values, and the libraries.
    Read,
    /// Read and write the project's memory.
    Note,
    /// Change its working copy of the model.
    Change,
    /// Choose a variant an agent it started has made, and take back its own changes.
    Choose,
    /// Start, stop and resolve agents, and wait for them.
    Start,
    /// Write to other agents.
    Message,
    /// Ask the person a question and rest until it is answered.
    Ask,
    /// Use the app itself: move between views, change its choices, open and rename projects.
    Steer,
}

pub const MAY_LOOK: u16 = 1;
pub const MAY_READ: u16 = 1 << 1;
pub const MAY_NOTE: u16 = 1 << 2;
pub const MAY_CHANGE: u16 = 1 << 3;
pub const MAY_CHOOSE: u16 = 1 << 4;
pub const MAY_START: u16 = 1 << 5;
pub const MAY_MESSAGE: u16 = 1 << 6;
pub const MAY_ASK: u16 = 1 << 7;
pub const MAY_STEER: u16 = 1 << 8;
/// Every permission there is: full access.
pub const MAY_EVERYTHING: u16 = (1 << 9) - 1;

/// What the coordinator of a team hands on and never uses itself: the change of the model, so that the work is done where
/// the person can follow it, and the coordinator is free to answer them. It still reads, measures and looks. With 0 here
/// the coordinator of a team changes the model too, and nothing else has to be written differently.
pub const HANDED_ON: u16 = MAY_CHANGE;

/// What every agent may do in every topology, whatever its role is granted: keep notes. All of them read the project's
/// memory, which is how the agents of a project know what the others settled. Who writes it is in [`offers`].
pub const ALWAYS: u16 = MAY_NOTE;

/// The bit of one permission in a set of them.
#[cfg_attr(not(kani), uniffi::export)]
pub fn permission_bit(permission: Permission) -> u16 {
    match permission {
        Permission::Look => MAY_LOOK,
        Permission::Read => MAY_READ,
        Permission::Note => MAY_NOTE,
        Permission::Change => MAY_CHANGE,
        Permission::Choose => MAY_CHOOSE,
        Permission::Start => MAY_START,
        Permission::Message => MAY_MESSAGE,
        Permission::Ask => MAY_ASK,
        Permission::Steer => MAY_STEER,
    }
}

/// Whether a set of permissions covers everything that is needed.
#[cfg_attr(not(kani), uniffi::export)]
pub fn permits(grants: u16, needs: u16) -> bool {
    needs & !grants == 0
}

// ------------------------------------------------------------- topology ----

/// One role of a topology: where it sits, what it may do to other agents and which tools it may run.
///
/// The words a role's model reads, and the model that answers for it, are not here. The host
/// keeps those beside the role.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RoleRule {
    /// 0 for the coordinator. An agent starts only roles of a greater layer.
    pub layer: u8,
    /// The roles it may start, one bit for each role's index.
    pub starts: u8,
    /// Whether it may message agents that have the same parent.
    pub peers: bool,
    /// Whether it is a thread: it rests when its work is done, the person can read and write to
    /// it, and it can be woken again. An agent of any other role is a worker: it has no surface of
    /// its own, and its seat is free the moment its work ends.
    pub durable: bool,
    /// What it is allowed, one bit for each [`Permission`]. The coordinator of a team only hands on the ones in
    /// [`HANDED_ON`]: see [`uses`].
    pub grants: u16,
}

/// How many agents work side by side. Nothing limits how long they work or what that costs: the person has Stop, and an
/// account without credit pauses everything.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Limits {
    /// Agents at work at the same time, the coordinator included. Agents cannot go past it; the
    /// person, writing to a thread, can.
    pub at_once: u8,
}

/// Who may start and message whom, with which permissions, and how much. Role 0 is the coordinator.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Topology {
    pub roles: Vec<RoleRule>,
    pub limits: Limits,
}

const NO_ROLE: RoleRule = RoleRule { layer: 0, starts: 0, peers: false, durable: false, grants: 0 };

/// A topology as the machine reads it: a fixed number of places, of which the first `count` are
/// roles. The proofs are about this form, and [`Topology`] is how it crosses to the host.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rules {
    pub roles: [RoleRule; MAXIMUM_ROLES],
    pub count: usize,
    pub limits: Limits,
}

impl Rules {
    /// `None` when there are more roles than the machine counts.
    pub fn of(topology: &Topology) -> Option<Rules> {
        let count = topology.roles.len();
        if count > MAXIMUM_ROLES {
            return None;
        }
        let mut roles = [NO_ROLE; MAXIMUM_ROLES];
        roles[..count].copy_from_slice(&topology.roles);
        Some(Rules { roles, count, limits: topology.limits })
    }

    /// The rules to step a tree with. A topology with more roles than the machine counts has none it knows.
    pub fn usable(topology: &Topology) -> Rules {
        Rules::of(topology).unwrap_or(Rules { roles: [NO_ROLE; MAXIMUM_ROLES], count: 0, limits: topology.limits })
    }
}

fn rule(rules: &Rules, role: u8) -> RoleRule {
    let index = usize::from(role);
    if index < rules.count && index < MAXIMUM_ROLES { rules.roles[index] } else { NO_ROLE }
}

fn may_start(rule: RoleRule, role: u8) -> bool {
    usize::from(role) < MAXIMUM_ROLES && rule.starts >> role & 1 == 1
}

/// Whether a role leads: it is the coordinator, and there are others to do the work. A thread does the work itself, also
/// where it can start helpers.
pub fn leads(rules: &Rules, role: u8) -> bool {
    role == 0 && rules.roles[0].starts != 0
}

/// The permissions whose tools an agent of this role runs itself: [`ALWAYS`] and all it is allowed, but nothing of
/// [`HANDED_ON`] when it leads.
pub fn uses(rules: &Rules, role: u8) -> u16 {
    let grants = rule(rules, role).grants;
    ALWAYS | if leads(rules, role) { grants & !HANDED_ON } else { grants }
}

/// [`uses`] for the host, which offers a model these tools and tells it so.
#[cfg_attr(not(kani), uniffi::export)]
pub fn role_uses(topology: &Topology, role: u8) -> u16 {
    Rules::of(topology).map_or(0, |rules| uses(&rules, role))
}

/// Whether a role leads, for the host.
#[cfg_attr(not(kani), uniffi::export)]
pub fn role_leads(topology: &Topology, role: u8) -> bool {
    Rules::of(topology).is_some_and(|rules| leads(&rules, role))
}

/// How hard an agent thinks, as a step above the least there is. `asked` is what the one that starts it named, and
/// `usual` what the person, or the content pack, says for this role.
///
/// - A coordinator that leads always takes the least: it hands work out and passes on what came of it.
/// - So do the helpers it starts itself where it can also start threads. They are for small things, and what needs thought
///   gets a thread.
/// - Every other agent takes what was asked for it, and the usual when nothing was.
pub fn effort_of(rules: &Rules, starter: u8, role: u8, asked: Option<u8>, usual: u8) -> u8 {
    let root = rules.roles[0];
    let mut threads = false;
    let mut other = 0;
    while other < MAXIMUM_ROLES {
        threads |= other < rules.count && may_start(root, other as u8) && rules.roles[other].starts != 0;
        other += 1;
    }
    let small = starter == 0 && threads && rule(rules, role).starts == 0;
    if leads(rules, role) || (role != 0 && small) {
        0
    } else {
        match asked {
            Some(level) if role != 0 => level,
            _ => usual,
        }
    }
}

/// [`effort_of`] for the host. Without a topology that the machine reads it is the usual.
#[cfg_attr(not(kani), uniffi::export)]
pub fn effort_level(topology: &Topology, starter: u8, role: u8, asked: Option<u8>, usual: u8) -> u8 {
    Rules::of(topology).map_or(usual, |rules| effort_of(&rules, starter, role, asked, usual))
}

/// Whether a topology says what it means. The host checks every topology it is given, from
/// settings or from the content pack, and uses a built-in one when the answer is no.
///
/// - Starting leads to a greater layer, so the tree has at most [`MAXIMUM_LAYERS`] layers.
/// - Only a thread starts agents. A worker is a leaf: its work is part of its starter's turn.
/// - The coordinator has full access, and a role is never allowed more than a role that may start it.
/// - A role that starts others may manage agents, one that writes to its peers may message, and
///   only a thread, which the person can see, may ask the person.
/// - No more agents work at once than there are seats.
///
/// The machine holds a tree to the first three at every start by itself, also under a topology
/// that this function refuses. So the answer says whether a topology is useful, not whether it
/// is safe.
#[cfg_attr(not(kani), uniffi::export)]
pub fn topology_is_sound(topology: &Topology) -> bool {
    Rules::of(topology).is_some_and(|rules| rules_are_sound(&rules))
}

/// Whether there are seats for as many agents as may work at once.
pub fn limits_are_sound(limits: Limits) -> bool {
    limits.at_once >= 1 && usize::from(limits.at_once) <= MAXIMUM_AGENTS
}

pub fn rules_are_sound(rules: &Rules) -> bool {
    let count = rules.count;
    let mut sound = count >= 1 && count <= MAXIMUM_ROLES && limits_are_sound(rules.limits);
    let mut index = 0;
    while index < MAXIMUM_ROLES {
        if index < count {
            let role = rules.roles[index];
            // The coordinator is seated before any topology is known, with full access.
            let placed = if index == 0 {
                role.layer == 0 && role.durable && role.grants == MAY_EVERYTHING
            } else {
                role.layer >= 1 && role.layer < MAXIMUM_LAYERS
            };
            sound &= placed;
            sound &= permits(MAY_EVERYTHING, role.grants);
            sound &= role.starts == 0 || (role.durable && permits(role.grants, MAY_START));
            sound &= !role.peers || permits(role.grants, MAY_MESSAGE);
            sound &= role.durable || !permits(role.grants, MAY_ASK);
            let mut other = 0;
            while other < MAXIMUM_ROLES {
                if role.starts >> other & 1 == 1 {
                    let started = rules.roles[other];
                    sound &= other < count && started.layer > role.layer;
                    sound &= permits(role.grants, started.grants);
                }
                other += 1;
            }
        }
        index += 1;
    }
    sound
}

const THREAD_MAY: u16 = MAY_EVERYTHING & !MAY_STEER;
const WORKER_MAY: u16 = MAY_LOOK | MAY_READ | MAY_NOTE | MAY_CHANGE;
const HELPER_MAY: u16 = MAY_LOOK | MAY_READ | MAY_NOTE;

/// The roles every shipped topology has, in the same places, so a project can move from one
/// topology to another and keep its threads: the coordinator, a thread, a worker and a helper.
/// `reach` is what the coordinator may start.
fn standard_roles(reach: u8) -> Vec<RoleRule> {
    let leaf = |grants| RoleRule { layer: 2, starts: 0, peers: false, durable: false, grants };
    vec![
        // Full access. In a team it leaves the change of the model to the others.
        RoleRule { layer: 0, starts: reach, peers: false, durable: true, grants: MAY_EVERYTHING },
        // Does the work itself, whatever it is, and may send helpers to find something out. That is as deep as it goes.
        RoleRule { layer: 1, starts: 0b1000, peers: true, durable: true, grants: THREAD_MAY },
        // Does any work on the model too, for one task, and starts nobody.
        leaf(WORKER_MAY),
        // Finds out and reports. It changes nothing and starts nobody.
        leaf(HELPER_MAY),
    ]
}

/// The coordinator alone, which does everything itself. It starts nobody; threads the project already has can still be
/// written to, and have helpers of their own.
#[cfg_attr(not(kani), uniffi::export)]
pub fn topology_solo() -> Topology {
    Topology { roles: standard_roles(0), limits: Limits { at_once: 4 } }
}

/// The coordinator leads, its workers do the work, and its helpers find things out.
#[cfg_attr(not(kani), uniffi::export)]
pub fn topology_flat() -> Topology {
    Topology { roles: standard_roles(0b1100), limits: Limits { at_once: 4 } }
}

/// The coordinator leads threads that stay with the project and do the work. It and they may send helpers to find things
/// out. A thread never needs one to finish, so all places may be taken by threads.
#[cfg_attr(not(kani), uniffi::export)]
pub fn topology_threaded() -> Topology {
    Topology { roles: standard_roles(0b1010), limits: Limits { at_once: 8 } }
}

/// The shipped topology in place of one from before a worker and a helper took the places of a builder, a reader and an
/// inspector. Those had five roles, and what the coordinator could start says which of the three it was. Any other is
/// given back as it is.
#[cfg_attr(not(kani), uniffi::export)]
pub fn topology_carried(topology: &Topology) -> Topology {
    if topology.roles.len() != OLD_ROLES {
        topology.clone()
    } else if topology.roles[0].starts == 0 {
        topology_solo()
    } else if topology.roles[0].starts >> THREAD & 1 == 1 {
        topology_threaded()
    } else {
        topology_flat()
    }
}

/// The tree of such a project: who inspected is a helper, and everybody else stays as they are.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_carried(topology: &Topology, tree: Tree) -> Tree {
    let mut tree = tree;
    if topology.roles.len() == OLD_ROLES {
        for agent in &mut tree.agents {
            if agent.role > HELPER {
                agent.role = HELPER;
                agent.grants = HELPER_MAY;
            }
        }
    }
    tree
}

/// The places of the thread and the helper among the shipped roles, and how many roles there were before.
const THREAD: u8 = 1;
const HELPER: u8 = 3;
const OLD_ROLES: usize = 5;

// --------------------------------------------------------------- tools ----

/// Every tool there is, so that no agent is offered one that the machine then refuses, and none is left without one it
/// needs. The host has one of these for each of its own, and offers nothing that [`offers`] does not.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum ToolKind {
    CreateProject,
    OpenProject,
    RenameProject,
    PinProject,
    Show,
    SetAppearance,
    SetChoices,
    SetInstructions,
    ReadModel,
    LookUpLibrary,
    /// Parts that are bought or made to a standard, and what there is to buy for the model.
    FindPart,
    /// The parts of circuits that come with the app, with their pins and their limits.
    LookUpPart,
    /// Sizes and findings in words, for every model, also one that cannot see.
    MeasureModel,
    /// Prove or refuse what is said about the model.
    CheckClaims,
    /// A picture.
    LookAtModel,
    /// Numbers from physics, also for a model that cannot see.
    TryModel,
    /// The same for strength, heat and whatever else is worked out for parts at rest.
    CheckModel,
    /// What a script says of the model that it leaves as it is.
    AskModel,
    /// Work out the tests of the model that are due, also those that take long.
    RunChecks,
    WriteModel,
    WriteExactModel,
    WriteAssembly,
    EditModel,
    SetParameters,
    /// Put a wire of a circuit in, or take one out.
    ConnectPins,
    /// Let something stand beside another thing.
    PlaceBeside,
    /// Give a thing in the scene a name or a finish, or take it away.
    ChangeThing,
    /// Say who makes or sells parts of the model, how each is made and what goes on an order.
    AssignParts,
    /// Go back to an earlier step, and start, open, use and put away ideas.
    History,
    /// Take back the newest change of its own.
    Undo,
    /// Only for a model on the device, which has a list of tools of its own.
    WriteFeatures,
    /// Write findings down in the project, with a PDF of them.
    WriteReport,
    /// Show a report to everybody who has a link, or to nobody any more.
    ShareReport,
    /// The board on the person's desk: how it stands, a value while the person allows it, and stop.
    Bench,
    StartAgent,
    MessageAgent,
    ListAgents,
    ReadAgent,
    Wait,
    /// End the work of a worker or a helper that it started. No agent ends the work of a thread (D802).
    StopAgent,
    ResolveThread,
    /// Change the model of a thread, of new threads or of all of them, when the person asked for it (D803).
    SwitchModel,
    RenameAgent,
    /// Take the variant of a thread it started into its own copy.
    ChooseVariant,
    AskPerson,
    AnswerQuestion,
    PassQuestion,
    WriteMemory,
    ReadMemory,
    SetTasks,
}

/// What an agent has to be allowed to run a tool.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tool_needs(tool: ToolKind) -> u16 {
    match tool {
        ToolKind::CreateProject | ToolKind::OpenProject => MAY_STEER,
        ToolKind::ReadModel | ToolKind::LookUpLibrary | ToolKind::FindPart | ToolKind::LookUpPart | ToolKind::MeasureModel | ToolKind::CheckClaims | ToolKind::TryModel | ToolKind::CheckModel | ToolKind::AskModel | ToolKind::RunChecks => MAY_READ,
        ToolKind::LookAtModel => MAY_LOOK,
        ToolKind::WriteModel
        | ToolKind::WriteExactModel
        | ToolKind::WriteAssembly
        | ToolKind::EditModel
        | ToolKind::SetParameters
        | ToolKind::ConnectPins
        | ToolKind::PlaceBeside
        | ToolKind::ChangeThing
        | ToolKind::AssignParts
        | ToolKind::History
        | ToolKind::Undo
        | ToolKind::WriteFeatures => MAY_CHANGE,
        ToolKind::StartAgent | ToolKind::Wait | ToolKind::StopAgent | ToolKind::ResolveThread | ToolKind::RenameAgent => MAY_START,
        ToolKind::MessageAgent | ToolKind::ListAgents | ToolKind::ReadAgent | ToolKind::AnswerQuestion | ToolKind::PassQuestion => MAY_MESSAGE,
        ToolKind::ChooseVariant => MAY_CHOOSE,
        ToolKind::AskPerson => MAY_ASK,
        ToolKind::WriteMemory
        | ToolKind::ReadMemory
        | ToolKind::SetTasks
        | ToolKind::RenameProject
        | ToolKind::PinProject
        | ToolKind::Show
        | ToolKind::SetAppearance
        | ToolKind::SetChoices
        | ToolKind::SetInstructions
        | ToolKind::WriteReport
        | ToolKind::ShareReport
        | ToolKind::Bench
        | ToolKind::SwitchModel => MAY_NOTE,
    }
}

/// Whether an agent of this role is offered a tool. `sees` is whether its model takes pictures, and `others` whether the
/// project has threads it may write to, though it starts nobody.
///
/// Every tool is for everybody, with these bars and no others:
///
/// - Who starts whom is the shape of the tree. Whoever starts nobody has nobody to write to, read, wait for or stop, unless
///   there are `others`.
/// - The coordinator of a team leaves the change of the model to the others ([`HANDED_ON`]).
/// - One that is not allowed to change the model finds out and reports ([`only_explores`]), so it changes nothing at all.
/// - Going to another project takes this one away from everybody, so only the coordinator does it. Only one the person can
///   write to asks them. Only the coordinator shows a report to others or takes it back, and
///   only it reaches the board on the person's desk, because it hears what the person wants.
/// - A model that cannot see gets no pictures, and still measures. The host gives a model on the device a list of its own.
/// - Only one that is alone goes back in the history and turns to another idea: beside others the newest step may be
///   somebody else's, and they all work on the idea that is open. The others take back what they changed themselves.
/// - Only a thread has a variant of its own, so only one that starts threads chooses among them, and the coordinator where
///   there are threads from before ([`adoption_target`]).
/// - The coordinator's own steps are shown as they happen, and there is no place for a list of its tasks.
/// - No agent stops a thread, so only one that starts workers or helpers has the tool to stop one. Only one the person can
///   write to changes a model, because only it hears them ask.
pub fn offers(rules: &Rules, role: u8, sees: bool, others: bool, tool: ToolKind) -> bool {
    let this = rule(rules, role);
    let reaches = this.starts != 0 || others;
    let is_alone = role == 0 && !reaches;
    usize::from(role) < rules.count.min(MAXIMUM_ROLES)
        && permits(uses(rules, role), tool_needs(tool))
        && match tool {
            ToolKind::LookAtModel => sees,
            ToolKind::WriteFeatures => false,
            ToolKind::StartAgent => this.starts != 0,
            ToolKind::MessageAgent
            | ToolKind::ListAgents
            | ToolKind::ReadAgent
            | ToolKind::Wait
            | ToolKind::ResolveThread
            | ToolKind::RenameAgent
            | ToolKind::AnswerQuestion
            | ToolKind::PassQuestion => reaches,
            // The work of a thread is ended by the person, or by resolving it. Only what is no thread can be stopped.
            ToolKind::StopAgent => starts_others(rules, this),
            // Only one the person can write to hears that they want another model, and a thread changes only its own.
            ToolKind::SwitchModel => this.durable,
            ToolKind::WriteMemory
            | ToolKind::CreateProject
            | ToolKind::OpenProject
            | ToolKind::RenameProject
            | ToolKind::PinProject
            | ToolKind::Show
            | ToolKind::SetAppearance
            | ToolKind::SetChoices
            | ToolKind::SetInstructions
            | ToolKind::WriteReport => !only_explores(this),
            // Only the one the person talks to hears whether they want that.
            ToolKind::ShareReport | ToolKind::Bench => role == 0 && !only_explores(this),
            ToolKind::History => is_alone,
            ToolKind::Undo => !is_alone,
            ToolKind::ChooseVariant => !only_explores(this) && (starts_threads(rules, this) || (role == 0 && others)),
            ToolKind::SetTasks => role != 0,
            _ => true,
        }
}

/// Whether one of the roles it may start is a thread.
pub fn starts_threads(rules: &Rules, rule: RoleRule) -> bool {
    let (mut any, mut role) = (false, 0);
    while role < MAXIMUM_ROLES {
        any |= role < rules.count && may_start(rule, role as u8) && rules.roles[role].durable;
        role += 1;
    }
    any
}

/// Whether one of the roles it may start is no thread: a worker or a helper.
pub fn starts_others(rules: &Rules, rule: RoleRule) -> bool {
    let (mut any, mut role) = (false, 0);
    while role < MAXIMUM_ROLES {
        any |= role < rules.count && may_start(rule, role as u8) && !rules.roles[role].durable;
        role += 1;
    }
    any
}

/// Whether a role is there to find out and report: it is not allowed to change the model. The coordinator of a team is
/// allowed to, and leaves it to others.
pub fn only_explores(rule: RoleRule) -> bool {
    !permits(rule.grants, MAY_CHANGE)
}

/// [`offers`] for the host. Under a topology that the machine does not read nobody has a tool.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tool_offered(topology: &Topology, role: u8, sees: bool, others: bool, tool: ToolKind) -> bool {
    Rules::of(topology).is_some_and(|rules| offers(&rules, role, sees, others, tool))
}

// ----------------------------------------------------------------- tree ----

/// Where one agent is. All but the first and the last are *at work*.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Phase {
    /// The seat is empty. It still says how the agent that last sat in it ended.
    Free,
    /// It asks its model. The request is in flight, unless its model is the one on the device
    /// and that is answering another agent: then it is next in line, and owed nothing yet.
    Calling,
    /// The host runs the tools its model asked for.
    Tools,
    /// It waits for an agent it started.
    Waiting,
    /// Its model did not answer. It waits a moment before asking again.
    Backoff,
    /// The host measures the model it changed.
    Checking,
    /// A thread whose work is reported, stopped or waiting for the person's answer. It keeps
    /// what it knows and can be woken.
    Resting,
}

fn at_work(phase: Phase) -> bool {
    !matches!(phase, Phase::Free | Phase::Resting)
}

/// How an agent's work ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Outcome {
    /// Finished, and nothing is wrong that its model was not told about.
    Done,
    /// Finished, but a fault remains in the model.
    Flawed,
    /// One failure after another.
    GaveUp,
    /// Its model did not answer, or would not take the request.
    Failed,
    /// Its model declined.
    Declined,
    /// The person, or the agent that started it, stopped it.
    Stopped,
    /// It asked the person a question and rests until they answer.
    Asked,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Agent {
    pub phase: Phase,
    pub role: u8,
    /// Its number. No other agent of this tree has it or will ever have it. Agents and the person
    /// name it by this, and every change it makes to the model is tagged with it.
    pub id: u32,
    /// The seat of the agent that started it. The coordinator names itself.
    pub parent: u8,
    /// The seat of the agent that started its parent. With `parent` it names everyone between this
    /// agent and the coordinator, so stopping an agent finds all that lie below it in one pass.
    pub above: u8,
    /// Its role's layer, whether it is a thread and what it is allowed, as they were when it was
    /// started. The tree keeps its shape and its permissions by these, whatever topology it is
    /// later stepped with.
    pub layer: u8,
    pub durable: bool,
    pub grants: u16,
    /// The copy of the model it changes: 0 is what the person sees, anything else is the number
    /// of the agent the variant belongs to, itself or one above it.
    pub variant: u32,
    /// Whether its model runs on the device, where one answers at a time.
    pub local: bool,
    /// Whether the agent that started it is to hear how its work ends. Not so for a thread the
    /// person woke.
    pub reports: bool,
    /// Counts every move of this seat and is never reset. An answer is taken only when it carries
    /// the ticket of the moment it was asked for, so nothing late or doubled is ever acted on.
    pub ticket: u32,
    /// Times its request in flight was sent again.
    pub retries: u8,
    /// Reports and messages that arrived and that no request of its has carried yet. While it rests because the person
    /// interrupted it or because its model failed, these are all that no answer was given to, and they go with the next
    /// words of theirs.
    pub inbox: u8,
    /// The reports and messages that its request, in flight or to be sent again, carries. They
    /// count as read only when an answer to that request is taken.
    pub carries: u8,
    /// How its work last ended. Meaningful while it rests, and in a free seat.
    pub outcome: Outcome,
    /// How its turn goes and what is known of the model it changed.
    pub turn: TurnState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RunPhase {
    /// Nobody is at work.
    Idle,
    Running,
    /// Somebody is at work and nothing moves, for one reason or several. The host has no request
    /// in flight.
    Paused,
}

/// A reason for which nothing may move, for the host to say and to know when it has passed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Pause {
    /// The app left the screen, or was ended and opened again.
    Suspended,
    /// The phone has no connection.
    Offline,
    /// Tau asked for fewer requests, for longer than an agent waits by itself.
    Limited,
    /// Nobody is signed in.
    SignedOut,
    /// The account has no credit left.
    NoCredit,
    /// The model the person chose cannot answer now.
    ModelPaused,
    /// The person closed the project.
    Closed,
    /// The person paused the project. Their words do not end it, only their word that it goes on.
    Held,
}

const EVERY_PAUSE: [Pause; 8] = [
    Pause::Suspended,
    Pause::Offline,
    Pause::Limited,
    Pause::SignedOut,
    Pause::NoCredit,
    Pause::ModelPaused,
    Pause::Closed,
    Pause::Held,
];

/// The bit of a reason to pause in [`Tree::why`]. Several reasons can hold at once, and the tree
/// runs only when none does.
#[cfg_attr(not(kani), uniffi::export)]
pub fn pause_bit(why: Pause) -> u16 {
    match why {
        Pause::Suspended => 1,
        Pause::Offline => 1 << 1,
        Pause::Limited => 1 << 2,
        Pause::SignedOut => 1 << 3,
        Pause::NoCredit => 1 << 4,
        Pause::ModelPaused => 1 << 5,
        Pause::Closed => 1 << 6,
        // The bit before it was a reason of an older app, and has no name any more ([`tree_mended`]).
        Pause::Held => 1 << 8,
    }
}

/// Every reason that this app knows.
const ANY_PAUSE: u16 = 0b1_0111_1111;
/// The reasons the person's words end: the two that say the person is away, because they are here.
const WORDS_END: u16 = 1 | 1 << 6;

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Tree {
    /// Always [`MAXIMUM_AGENTS`] seats. Seat 0 is the coordinator.
    pub agents: Vec<Agent>,
    pub phase: RunPhase,
    /// Every reason for which nothing may move now, one bit for each ([`pause_bit`]). A reason
    /// is kept while nobody is at work too, so that the next request waits for it.
    pub why: u16,
    /// The number the next agent gets. It only grows.
    pub births: u32,
    /// The seat of the agent the model on the device is answering, or [`NO_SEAT`].
    pub device: u8,
    /// The person chose a model on the device for this project. Every agent then asks that
    /// model, and no request of this tree goes anywhere else.
    pub confined: bool,
    /// One bit for each seat whose agent is at work with words of the person's: they wrote to it, and its work has not
    /// ended since. A question that it asked on the way, and rests on, does not end it. No agent resolves such a thread.
    /// An older app wrote none, which reads as nobody.
    #[cfg_attr(not(kani), uniffi(default = None))]
    pub heard: Option<u8>,
}

/// A tree as the machine reads it, with its seats in place. The proofs are about this form, and
/// [`Tree`] is how it crosses to the host and to disk.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Board {
    pub agents: [Agent; MAXIMUM_AGENTS],
    pub phase: RunPhase,
    pub why: u16,
    pub births: u32,
    pub device: u8,
    pub confined: bool,
    pub heard: u8,
}

impl Board {
    /// `None` when the tree does not have exactly the machine's seats.
    pub fn of(tree: &Tree) -> Option<Board> {
        let agents: [Agent; MAXIMUM_AGENTS] = tree.agents.as_slice().try_into().ok()?;
        Some(Board {
            agents,
            phase: tree.phase,
            why: tree.why,
            births: tree.births,
            device: tree.device,
            confined: tree.confined,
            heard: tree.heard.unwrap_or(0),
        })
    }

    pub fn tree(&self) -> Tree {
        Tree {
            agents: self.agents.to_vec(),
            phase: self.phase,
            why: self.why,
            births: self.births,
            device: self.device,
            confined: self.confined,
            heard: Some(self.heard),
        }
    }
}

const NOBODY: Agent = Agent {
    phase: Phase::Free,
    role: 0,
    id: 0,
    parent: 0,
    above: 0,
    layer: 0,
    durable: false,
    grants: 0,
    variant: 0,
    local: false,
    reports: false,
    ticket: 0,
    retries: 0,
    inbox: 0,
    carries: 0,
    outcome: Outcome::Done,
    turn: TurnState { failures: 0, repairs: 0, verdict: Verdict::Sound, told: false },
};

/// A project that has not been spoken to: the coordinator rests and every other seat is free.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_initial() -> Tree {
    board_initial().tree()
}

/// A new tree for a project that had one: the host uses it when the tree on disk is not one the
/// machine could have reached. `births` is the old tree's, so that no number the project's
/// record knows is given again, and `confined` is the person's choice as it is now. The reasons
/// to pause are the host's to give again: it knows what holds of the phone now.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_restart(births: u32, confined: bool) -> Tree {
    let mut board = board_initial();
    if births > board.births {
        board.births = births;
    }
    board.confined = confined;
    board.agents[ROOT].local = confined;
    // What was known of the model went with the old tree. It is measured before the next "done".
    board.agents[ROOT].turn.verdict = Verdict::Unchecked;
    board.tree()
}

/// A tree as it is read from disk, with every reason to pause that this app does not know turned into the one that says
/// the app was closed: an older app gave one that is gone, and a newer one may give others. Nobody here could say that such
/// a reason has passed, and the offer to go on takes this one away. So does the person's hold: the project itself says
/// whether it is on hold, and the host gives the reason again where it is. One left in the tree of a project whose hold was
/// ended meanwhile would never pass. The host does this before it asks [`tree_fits`].
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_mended(tree: Tree) -> Tree {
    Tree { why: why_mended(tree.why), ..tree }
}

/// [`tree_mended`] for the reasons alone.
pub fn why_mended(why: u16) -> u16 {
    let known = ANY_PAUSE & !pause_bit(Pause::Held);
    if why & !known == 0 { why } else { why & known | pause_bit(Pause::Suspended) }
}

/// The reasons for which nothing may move now, for the host to say. None when the tree is free
/// to run.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_pauses(tree: &Tree) -> Vec<Pause> {
    EVERY_PAUSE.iter().copied().filter(|why| tree.why & pause_bit(*why) != 0).collect()
}

pub fn board_initial() -> Board {
    let mut agents = [NOBODY; MAXIMUM_AGENTS];
    agents[ROOT].phase = Phase::Resting;
    agents[ROOT].durable = true;
    agents[ROOT].grants = MAY_EVERYTHING;
    Board { agents, phase: RunPhase::Idle, why: 0, births: 1, device: NO_SEAT, confined: false, heard: 0 }
}

// --------------------------------------------------------------- events ----

/// How a model's answer ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Ending {
    /// It asks for tools.
    Tools,
    /// It has nothing more to do.
    Done,
    /// It ran out of room part-way. The host answers every unfinished tool call with an error.
    CutOff,
    /// It declined.
    Refused,
}

/// Why a request to a model brought no answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Failure {
    /// The connection dropped, the answer stopped arriving, Tau or the provider had a fault, or
    /// asked for a short wait. Worth sending again.
    Transient,
    /// The request itself was refused as wrong, or its model is gone and there is no other.
    /// Sending it again cannot help.
    Rejected,
}

/// What is kept of a thread that leaves its seat, in the project's record, until it is seated again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Kept {
    /// How its work last ended.
    pub outcome: Outcome,
    /// It rests on a question and owes its starter a report once that is answered ([`Agent::reports`]).
    #[cfg_attr(not(kani), uniffi(default = false))]
    pub reports: bool,
    /// It rests on a question that it asked at work with words of the person's ([`Tree::heard`]).
    #[cfg_attr(not(kani), uniffi(default = false))]
    pub heard: bool,
    /// How many reports and messages wait for it ([`Agent::inbox`]).
    #[cfg_attr(not(kani), uniffi(default = 0))]
    pub unread: u8,
}

/// What is to be kept of the agent in this seat when it leaves it now. Work that is under way is ended by that, and what
/// nobody has read by then waits.
pub fn kept_of(tree: &Board, slot: usize) -> Kept {
    let agent = tree.agents[slot];
    if at_work(agent.phase) {
        Kept { outcome: Outcome::Stopped, reports: false, heard: false, unread: agent.inbox.saturating_add(agent.carries) }
    } else {
        Kept { outcome: agent.outcome, reports: agent.reports, heard: tree.heard & (1 << slot) != 0, unread: agent.inbox }
    }
}

/// Everything that can happen to a tree. The person and the phone name an agent by its number;
/// the host answers for a seat with the ticket it was given; an agent's tool names its own seat
/// and ticket, and any other agent by number.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TreeEvent {
    /// The person wrote or said something to the coordinator or to a thread.
    Said { to: u32 },
    /// The coordinator gets a copy of what the person wrote in a thread, so that it can move work to where it belongs. The
    /// words are the thread's: a coordinator that the person interrupted, or whose model failed, is not woken, and the copy
    /// waits with the reports for the person's own words to it.
    Copied,
    /// The person pressed stop for everything.
    Stop,
    /// The person pressed stop in one thread. It and everything it started stop.
    StopOne { agent: u32 },
    /// The person resolves a thread, whatever it is doing: its work and that of everything below it ends, and they
    /// leave their seats, in one step.
    ResolveOne { agent: u32 },
    /// A thread that had left its seat is opened again. It rests until it is written to, as it rested when it left:
    /// `kept` is what the project's record has of it ([`kept_of`]), so a thread that waits for the person's answer still
    /// does, its starter still hears when it ends, and nothing that waits for it is lost. `own` gives it a variant of its
    /// own.
    Reopen { parent: u32, role: u8, own: bool, local: bool, kept: Kept },
    /// A resting thread leaves its seat, with every thread below it: the person resolved it, or
    /// the host needs the room. The project's record keeps it.
    Release { agent: u32 },
    /// A reason for which nothing can go on. The host ends every request in flight. It holds
    /// until `Resume` names it, also through a time in which nobody is at work.
    Interrupt { why: Pause },
    /// A reason has passed: the host saw it pass, or the person said to go on. The tree goes on when no reason is left.
    Resume { why: Pause },
    /// A change landed in a copy of the model outside a tool result that the machine took: the
    /// person changed what they see, or a tool's change landed and its agent had been stopped
    /// or paused before the result came. `copy` is 0 for what the person sees, otherwise the
    /// number of the thread whose variant it is.
    Landed { copy: u32 },
    /// The model that answers for an agent changed between the device and Tau.
    Route { agent: u32, local: bool },
    /// The person chose a model on the device for this project (`on`), or one of Tau's again.
    /// While it is on, every agent asks the model on the device: none is started on another
    /// model, and none is moved to one.
    Confine { on: bool },

    /// A model answered.
    Reply { agent: u8, ticket: u32, ending: Ending },
    /// A model did not answer.
    Failed { agent: u8, ticket: u32, failure: Failure },
    /// The wait before sending again is over.
    TimerFired { agent: u8, ticket: u32 },
    /// One tool finished. `changed` means it changed the agent's working copy of the model. When
    /// this is answered `Ignored`, because the agent was stopped or paused meanwhile, and the
    /// change did land, the host sends `Landed` for the copy: a change that landed has to be
    /// measured.
    ToolResult { agent: u8, ticket: u32, failed: bool, changed: bool },
    /// All tools of the last answer finished. `wait` means one of them was the wish to wait.
    ToolsDone { agent: u8, ticket: u32, wait: bool },
    /// The check of the model ended.
    Checked { agent: u8, ticket: u32, verdict: Verdict },

    /// An agent asks, through a tool, to start another of this role. `own` gives the new agent a
    /// variant of its own; otherwise it changes the copy its starter changes.
    Start { by: u8, ticket: u32, role: u8, own: bool, local: bool },
    /// An agent asks, through a tool, to send words to another.
    Message { from: u8, ticket: u32, to: u32 },
    /// An agent asks, through a tool, to stop a worker or a helper it started. Never a thread.
    StopAgent { by: u8, ticket: u32, agent: u32 },
    /// An agent asks, through a tool, to resolve a thread it started. Work that runs in it or below it ends first.
    /// `asked`: the person asked for it, in a message that the agent named and the app found. Then it is their own
    /// resolve, which nothing stands in the way of.
    Resolve { by: u8, ticket: u32, agent: u32, asked: bool },
    /// A thread asks the person a question, through a tool, and rests.
    Ask { by: u8, ticket: u32 },
}

/// Why the machine said no. Nothing changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Denial {
    /// Nothing is running, or all is paused.
    NotRunning,
    /// The topology does not let this agent do that to that one, or the call is not from an
    /// agent whose tools are running now.
    NotAllowed,
    /// The agent's role lacks the permission, or would hand on one it lacks.
    NotPermitted,
    /// As many agents are at work as may be at once.
    TooManyAtOnce,
    /// Every seat is taken. A resting thread has to give up its seat first.
    NoRoom,
    /// No agent ever had this number.
    NoSuchAgent,
    /// That agent has left its seat: its work ended, or its thread was resolved or set aside.
    Gone,
    /// It, or an agent below it, is still at work.
    Busy,
    /// Words or a report arrived that its model has not read. It reads them first.
    Unread,
    /// It, or a thread below it, is at work with words of the person's: they wrote to it, and its work has not ended
    /// since. No agent resolves it before that.
    Answering,
    /// The person interrupted it, or a thread below it, and has not written to it since. No agent resolves it.
    Halted,
}

/// What the machine says to the event.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Answer {
    /// Late, doubled or out of place. Nothing changed.
    Ignored,
    Accepted,
    /// A new agent with this number is in this seat.
    Started { agent: u8, id: u32 },
    /// The words wait for the agent's next step.
    Delivered,
    /// The agent was resting and is at work again.
    Woke,
    /// The agent and everything it started were stopped.
    Stopped,
    /// The thread and every thread below it left their seats.
    Released,
    Refused { why: Denial },
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TreeStep {
    pub next: Tree,
    pub answer: Answer,
}

/// What the host owes an agent now. It is read from the tree after every step, and again after a
/// relaunch, so nothing is forgotten when an effect is lost.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Owed {
    /// Nothing: the seat is free, rests, waits for agents it started or for the model on the
    /// device, or all is paused.
    Nothing,
    /// A request to its model with this ticket, answered by `Reply` or `Failed`.
    Reply,
    /// The results of its tools, then `ToolsDone`.
    Tools,
    /// A measurement of the model, then `Checked`.
    Check,
    /// A timer, then `TimerFired`.
    Timer,
}

pub fn owed(tree: &Board, slot: usize) -> Owed {
    if tree.phase != RunPhase::Running || slot >= MAXIMUM_AGENTS {
        return Owed::Nothing;
    }
    match tree.agents[slot].phase {
        // The model on the device answers the agent whose turn it is, and no other.
        Phase::Calling if in_line(tree, slot) => Owed::Nothing,
        Phase::Calling => Owed::Reply,
        Phase::Tools => Owed::Tools,
        Phase::Checking => Owed::Check,
        Phase::Backoff => Owed::Timer,
        Phase::Free | Phase::Waiting | Phase::Resting => Owed::Nothing,
    }
}

/// Whether an agent that wants to start another may go on waiting for a free place. `queue` has one bit for the seat of
/// everyone who does so now, itself included.
///
/// It is the one thing an agent waits for in the middle of its tools, where the tree does not see it. So it may last only
/// while the host owes something to somebody who is not in the queue, and who can therefore come to an end. When that is
/// nobody, whoever asks is told that there is no place, and goes on without it: all places may be taken by agents that lead
/// and wait for each other's, or by one that rests on those.
pub fn place_comes(tree: &Board, queue: u16) -> bool {
    let mut comes = false;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        comes |= queue >> slot & 1 == 0 && owed(tree, slot) != Owed::Nothing;
        slot += 1;
    }
    comes
}

/// [`place_comes`] for the host, which names those in the queue by their seats.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_place_comes(tree: &Tree, queue: &[u8]) -> bool {
    let bits = queue.iter().filter(|seat| usize::from(**seat) < MAXIMUM_AGENTS).fold(0, |bits, seat| bits | 1 << seat);
    Board::of(tree).is_some_and(|board| place_comes(&board, bits))
}

/// Whether something will arrive for the agent in this seat when it waits: it has words it has not read, or somebody it
/// started is at work and will report to it. The host tells one that waits for nothing so, because its model would only be
/// asked again at once. Somebody it started may be at work for the person alone, and then does not report.
pub fn wait_ends(tree: &Board, slot: usize) -> bool {
    slot < MAXIMUM_AGENTS && (tree.agents[slot].inbox > 0 || has_reporting_child(tree, slot))
}

/// [`wait_ends`] for the host.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_wait_ends(tree: &Tree, seat: u8) -> bool {
    Board::of(tree).is_some_and(|board| wait_ends(&board, usize::from(seat)))
}

/// Whether the agent in this seat asks the model on the device while that answers another.
fn in_line(tree: &Board, slot: usize) -> bool {
    tree.agents[slot].phase == Phase::Calling && tree.agents[slot].local && usize::from(tree.device) != slot
}

/// What the host owes every seat, in order. Nothing at all for a tree that is not one.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_owes(tree: &Tree) -> Vec<Owed> {
    let board = Board::of(tree);
    (0..tree.agents.len()).map(|slot| board.map_or(Owed::Nothing, |board| owed(&board, slot))).collect()
}

/// The seat of the agent with this number, if it is in one.
pub fn seat_of(tree: &Board, id: u32) -> Option<usize> {
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        if tree.agents[slot].phase != Phase::Free && tree.agents[slot].id == id {
            return Some(slot);
        }
        slot += 1;
    }
    None
}

/// The seat of the agent with this number, if it is in one.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_seat(tree: &Tree, id: u32) -> Option<u8> {
    Board::of(tree).and_then(|board| seat_of(&board, id)).map(|slot| slot as u8)
}

// ---------------------------------------------------------------- tools ----

/// An agent answers to an event only in the phase that asked for it and with that phase's ticket.
fn current(tree: &Board, slot: u8, ticket: u32, phase: Phase) -> bool {
    let slot = usize::from(slot);
    tree.phase == RunPhase::Running && slot < MAXIMUM_AGENTS && tree.agents[slot].phase == phase && tree.agents[slot].ticket == ticket
}

/// Whether the agent in this seat may run a tool that needs these permissions: its tools are
/// running now, under this ticket, it holds every one of them that is not for everybody ([`ALWAYS`]), and it does not lead
/// if any is of [`HANDED_ON`].
pub fn tool_allowed(rules: &Rules, tree: &Board, agent: u8, ticket: u32, needs: u16) -> bool {
    if !current(tree, agent, ticket, Phase::Tools) {
        return false;
    }
    let this = tree.agents[usize::from(agent)];
    permits(this.grants | ALWAYS, needs) && (needs & HANDED_ON == 0 || !leads(rules, this.role))
}

/// The copy of the model a change by this agent goes to: 0 for what the person sees, otherwise
/// the number of the agent whose variant it is. `None` when it may not change anything now.
pub fn write_target(rules: &Rules, tree: &Board, agent: u8, ticket: u32) -> Option<u32> {
    tool_allowed(rules, tree, agent, ticket, MAY_CHANGE).then(|| tree.agents[usize::from(agent)].variant)
}

/// The copy that takes over the variant of agent `from`, when this agent chooses it: its own
/// working copy. `None` unless it may choose, is allowed changes, started `from`, and `from` has a
/// variant of its own. Choosing is what one that leads does, so it needs no tool that changes the model. Only a thread has one, and a thread keeps its seat until it is resolved
/// or set aside, so its variant can be chosen after its work has ended.
pub fn adoption_target(rules: &Rules, tree: &Board, agent: u8, ticket: u32, from: u32) -> Option<u32> {
    if !tool_allowed(rules, tree, agent, ticket, MAY_CHOOSE) || !permits(tree.agents[usize::from(agent)].grants, MAY_CHANGE) {
        return None;
    }
    let chooser = usize::from(agent);
    let chosen = seat_of(tree, from)?;
    let owner = tree.agents[chosen];
    (chosen != ROOT && usize::from(owner.parent) == chooser && owner.variant == owner.id).then(|| tree.agents[chooser].variant)
}

/// [`tool_allowed`] for the host: it asks before it runs any tool, and offers a model only the
/// tools its role's permissions cover.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_allows(topology: &Topology, tree: &Tree, agent: u8, ticket: u32, needs: u16) -> bool {
    let (Some(rules), Some(board)) = (Rules::of(topology), Board::of(tree)) else { return false };
    tool_allowed(&rules, &board, agent, ticket, needs)
}

/// [`write_target`] for the host.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_write_target(topology: &Topology, tree: &Tree, agent: u8, ticket: u32) -> Option<u32> {
    write_target(&Rules::of(topology)?, &Board::of(tree)?, agent, ticket)
}

/// [`adoption_target`] for the host.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_adoption_target(topology: &Topology, tree: &Tree, agent: u8, ticket: u32, from: u32) -> Option<u32> {
    adoption_target(&Rules::of(topology)?, &Board::of(tree)?, agent, ticket, from)
}

// ----------------------------------------------------------------- step ----

/// Whether a worker that `slot` started is at work. Its work is part of its starter's turn.
pub fn has_working_mate(tree: &Board, slot: usize) -> bool {
    let mut found = false;
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        found |= other != slot && at_work(agent.phase) && !agent.durable && usize::from(agent.parent) == slot;
        other += 1;
    }
    found
}

/// Whether an agent that `slot` started is at work and will report to it.
pub fn has_reporting_child(tree: &Board, slot: usize) -> bool {
    let mut found = false;
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        found |= other != slot && at_work(agent.phase) && agent.reports && usize::from(agent.parent) == slot;
        other += 1;
    }
    found
}

/// Whether the agent in seat `other` lies below seat `slot`, which is not the coordinator's:
/// started by it, or by a thread it started. The layers leave room for no more.
fn lies_below(agent: &Agent, slot: usize, other: usize) -> bool {
    other != slot && other != ROOT && (usize::from(agent.parent) == slot || usize::from(agent.above) == slot)
}

/// Agents at work in the whole tree, the coordinator included.
pub fn working(tree: &Board) -> u8 {
    let mut count = 0u8;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        if at_work(tree.agents[slot].phase) {
            count = count.saturating_add(1);
        }
        slot += 1;
    }
    count
}

/// Whether any agent is at work.
fn anyone_works(tree: &Board) -> bool {
    let mut found = false;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        found |= at_work(tree.agents[slot].phase);
        slot += 1;
    }
    found
}

fn enter(agent: &mut Agent, phase: Phase) {
    agent.phase = phase;
    agent.ticket = agent.ticket.wrapping_add(1);
}

/// The agent asks its model. The request carries everything that has arrived for it. When its
/// model is the one on the device, [`settle`] says whose turn it is, and the request is sent then.
fn call(agent: &mut Agent) {
    enter(agent, Phase::Calling);
    carry(agent);
}

/// What arrived for the agent goes with its request. It is read when that request is answered.
fn carry(agent: &mut Agent) {
    agent.carries = agent.carries.saturating_add(agent.inbox);
    agent.inbox = 0;
}

/// Put back what a step may change of the agent in a seat. What an agent is (its number, role,
/// place, permissions and copy) is written once, when it is seated, and never here.
fn put(tree: &mut Board, slot: usize, agent: &Agent) {
    let seat = &mut tree.agents[slot];
    seat.phase = agent.phase;
    seat.ticket = agent.ticket;
    seat.retries = agent.retries;
    seat.inbox = agent.inbox;
    seat.carries = agent.carries;
    seat.outcome = agent.outcome;
    seat.reports = agent.reports;
    seat.turn = agent.turn;
}

/// The work of an agent ends. A thread rests and keeps its seat. A worker leaves: its seat is
/// empty again and says how it ended.
fn end(agent: &mut Agent, outcome: Outcome) {
    enter(agent, if agent.durable { Phase::Resting } else { Phase::Free });
    agent.outcome = outcome;
    // What nobody has read waits for the person's next words, when it is they who stopped it or the model that failed:
    // what arrived since the last request, and what a request carried that was never answered. Every other end comes
    // after all was read.
    agent.inbox = if rests_halted(agent) { agent.inbox.saturating_add(agent.carries) } else { 0 };
    agent.carries = 0;
    agent.retries = 0;
    // A thread that rests on a question has not finished what it was started for. When the
    // person answers and it ends, its starter still hears.
    agent.reports &= agent.durable && outcome == Outcome::Asked;
}

/// A turn of its own begins. What is known of the model stays: a change
/// nobody measured, or a fault its model was told about, is not forgotten by resting.
fn begin_turn(agent: &mut Agent) {
    agent.turn = TurnState { verdict: agent.turn.verdict, told: agent.turn.told, ..turn_initial() };
    call(agent);
}

/// The model in this seat is unmeasured. A check of it that is in flight is void and asked for
/// again, so that no measurement of an older state clears a newer change.
fn unmeasured(tree: &mut Board, slot: usize) {
    let agent = &mut tree.agents[slot];
    agent.turn.verdict = Verdict::Unchecked;
    agent.turn.told = false;
    if agent.phase == Phase::Checking {
        enter(agent, Phase::Checking);
    }
}

/// A change landed in this copy of the model. The copy is unmeasured for every agent that works
/// on it and may change it, whoever made the change: its maker, an agent beside it, the agents
/// above them and the thread whose variant it is. None of them can report "done" before its own
/// measurement. Returns whether there is such an agent.
fn landed(tree: &mut Board, copy: u32) -> bool {
    let mut any = false;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        let agent = tree.agents[slot];
        if agent.phase != Phase::Free && agent.variant == copy && permits(agent.grants, MAY_CHANGE) {
            unmeasured(tree, slot);
            any = true;
        }
        slot += 1;
    }
    any
}

/// What an event leads to beyond what it changed itself. Each is carried out once, in this
/// order, so that every rule about ending, telling and pausing is written in one place.
#[derive(Clone, Copy)]
struct Then {
    /// The model of this agent has nothing more to do, or its check ended with this verdict.
    finish: Option<(usize, Option<Verdict>)>,
    /// The work of this agent ends.
    ends: Option<Ends>,
    /// This thread and every thread below it leave their seats, once their work has ended.
    frees: Option<usize>,
    /// Words or a report arrive for this agent.
    hears: Option<Hears>,
    /// Everything pauses, for this reason.
    pause: Option<Pause>,
    /// The model on the device answered the agent whose turn it was, and goes to the next in line.
    passes: bool,
}

#[derive(Clone, Copy)]
struct Ends {
    slot: usize,
    outcome: Outcome,
    /// Whether everything below it stops too, or only the workers whose work is part of its turn.
    below: bool,
    /// Whether the agent that started it is told, when it is to hear of it, and whether it is
    /// woken from rest for that.
    tell: Option<bool>,
    /// Whether a thread reads the words that no request of its has carried instead of ending, in a new turn. So it is
    /// when its model declined, gave up or did not answer. What its model refused for good is not asked again for them:
    /// they wait. A stop ends a thread over anything: the person's own always, and an agent's only when no thread it
    /// would end is at work with words of the person's.
    reads: bool,
}

#[derive(Clone, Copy)]
struct Hears {
    slot: usize,
    /// Whether it is woken when it rests.
    wake: bool,
    /// Whether it is to report to the agent that started it from now on.
    owes: bool,
    /// Whether this is a report from an agent it started. A thread that such a report wakes
    /// from rest owes its own starter a report again, so that the news travels up.
    report: bool,
    /// Whether it comes from below or beside: a report, words of an agent that did not start it, or a copy. That wakes
    /// nobody whom the person interrupted or whose model failed. It waits in the inbox until the person writes there.
    quiet: bool,
}

/// The model of `slot` has nothing more to do, or the check it led to has ended with `checked`.
/// It reads what arrived, then waits for every agent that is to report to it, and only then may
/// it report. Returns how its work ends, if it does.
fn finish_turn(tree: &mut Board, slot: usize, checked: Option<Verdict>) -> Option<Outcome> {
    let mates = has_reporting_child(tree, slot);
    let mut agent = tree.agents[slot];
    let mut outcome = None;
    if checked.is_none() && (agent.inbox > 0 || mates) {
        // Not the end yet: there is something to read or someone to wait for.
        if agent.inbox > 0 {
            call(&mut agent);
        } else {
            enter(&mut agent, Phase::Waiting);
        }
    } else {
        let step = match checked {
            Some(verdict) => turn_checked(agent.turn, verdict, false),
            None => turn_step(agent.turn, false, false),
        };
        agent.turn = step.next;
        match step.decision {
            TurnDecision::Check => enter(&mut agent, Phase::Checking),
            TurnDecision::Repair => call(&mut agent),
            // Words arrived during the check. They are read before anything is reported.
            _ if agent.inbox > 0 => call(&mut agent),
            // A thread that had asked the person went back to work during the check, and is to
            // report here.
            _ if mates => enter(&mut agent, Phase::Waiting),
            TurnDecision::Finish => outcome = Some(Outcome::Done),
            TurnDecision::FinishFlawed => outcome = Some(Outcome::Flawed),
            TurnDecision::RunTools | TurnDecision::Stopped | TurnDecision::GiveUp => outcome = Some(Outcome::GaveUp),
        }
    }
    put(tree, slot, &agent);
    outcome
}

/// The work of an agent ends, with that of the workers it started, or of everything below it.
/// Returns who is to hear of it.
fn conclude(tree: &mut Board, ends: Ends) -> Option<Hears> {
    let slot = ends.slot;
    let mut agent = tree.agents[slot];
    if ends.reads && agent.durable && agent.inbox > 0 && at_work(agent.phase) {
        // It goes on, in a new turn that carries what waited. So do the workers it started: they report to it as before.
        begin_turn(&mut agent);
        put(tree, slot, &agent);
        return None;
    }
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        let worker = other != slot && usize::from(agent.parent) == slot && !agent.durable;
        if at_work(agent.phase) && if ends.below { lies_below(&agent, slot, other) } else { worker } {
            end(&mut tree.agents[other], Outcome::Stopped);
        }
        other += 1;
    }
    if !at_work(agent.phase) {
        // It was at rest, and only what lies below it was at work. How its own work ended, and
        // a question it rests on, stay as they are.
        return None;
    }
    let (parent, reports) = (usize::from(agent.parent), agent.reports);
    end(&mut agent, ends.outcome);
    put(tree, slot, &agent);
    match ends.tell {
        Some(wake) if slot != ROOT && reports && parent < MAXIMUM_AGENTS => Some(Hears { slot: parent, wake, owes: false, report: true, quiet: true }),
        _ => None,
    }
}

/// A report or a message arrives. A waiting agent wakes; a busy one reads it at its next step;
/// a resting one wakes when `wake` says so. One that the person interrupted, or whose model failed, rests on, and what
/// comes from below or beside is counted for it.
fn deliver(tree: &mut Board, hears: Hears) {
    let mut agent = tree.agents[hears.slot];
    match agent.phase {
        Phase::Waiting => {
            call(&mut agent);
            agent.carries = agent.carries.saturating_add(1);
        }
        Phase::Calling | Phase::Tools | Phase::Backoff | Phase::Checking => agent.inbox = agent.inbox.saturating_add(1),
        Phase::Resting if hears.quiet && rests_halted(&agent) => agent.inbox = agent.inbox.saturating_add(1),
        Phase::Resting if hears.wake => {
            begin_turn(&mut agent);
            agent.carries = agent.carries.saturating_add(1);
            if hears.report && hears.slot != ROOT {
                agent.reports = true;
            }
        }
        Phase::Free | Phase::Resting => {}
    }
    if hears.owes && at_work(agent.phase) {
        agent.reports = true;
    }
    put(tree, hears.slot, &agent);
}

/// Whether an agent rests because the person interrupted it or because its model failed. It goes on when the person
/// writes to it, and no report and no agent beside or below it sets it going before that.
fn rests_halted(agent: &Agent) -> bool {
    agent.phase == Phase::Resting && matches!(agent.outcome, Outcome::Stopped | Outcome::Failed)
}

/// Whether an agent rests on a question that it asked.
fn rests_asking(agent: &Agent) -> bool {
    agent.phase == Phase::Resting && agent.outcome == Outcome::Asked
}

fn first_free(tree: &Board) -> Option<usize> {
    let mut slot = 1;
    while slot < MAXIMUM_AGENTS {
        if tree.agents[slot].phase == Phase::Free {
            return Some(slot);
        }
        slot += 1;
    }
    None
}

/// Whether an agent of this role may sit below this one: below a thread, a layer down, and
/// allowed nothing that the one above lacks. The tree keeps to this whatever the topology says.
fn fits_below(starter: &Agent, started: RoleRule) -> Option<Denial> {
    if !starter.durable || started.layer <= starter.layer || started.layer >= MAXIMUM_LAYERS {
        Some(Denial::NotAllowed)
    } else if !permits(starter.grants, started.grants) {
        Some(Denial::NotPermitted)
    } else {
        None
    }
}

/// Why nobody has this number now: it was never given, or its agent has left.
fn missing(tree: &Board, id: u32) -> Answer {
    Answer::Refused { why: if id < tree.births { Denial::Gone } else { Denial::NoSuchAgent } }
}

/// The agent an event names by its number, if it names one.
fn named_by(event: TreeEvent) -> Option<u32> {
    match event {
        TreeEvent::Said { to } | TreeEvent::Message { to, .. } => Some(to),
        TreeEvent::Copied => Some(COORDINATOR),
        TreeEvent::Reopen { parent, .. } => Some(parent),
        TreeEvent::StopOne { agent }
        | TreeEvent::ResolveOne { agent }
        | TreeEvent::Release { agent }
        | TreeEvent::Route { agent, .. }
        | TreeEvent::StopAgent { agent, .. }
        | TreeEvent::Resolve { agent, .. } => Some(agent),
        _ => None,
    }
}

/// The seat an event speaks for, the ticket it carries and the phase that asks for it: an
/// answer the host owes, or a tool of an agent whose tools are running.
fn spoken_for(event: TreeEvent) -> Option<(u8, u32, Phase)> {
    match event {
        TreeEvent::Reply { agent, ticket, .. } | TreeEvent::Failed { agent, ticket, .. } => Some((agent, ticket, Phase::Calling)),
        TreeEvent::TimerFired { agent, ticket } => Some((agent, ticket, Phase::Backoff)),
        TreeEvent::Checked { agent, ticket, .. } => Some((agent, ticket, Phase::Checking)),
        TreeEvent::ToolResult { agent, ticket, .. } | TreeEvent::ToolsDone { agent, ticket, .. } => Some((agent, ticket, Phase::Tools)),
        TreeEvent::Start { by, ticket, .. }
        | TreeEvent::StopAgent { by, ticket, .. }
        | TreeEvent::Resolve { by, ticket, .. }
        | TreeEvent::Ask { by, ticket }
        | TreeEvent::Message { from: by, ticket, .. } => Some((by, ticket, Phase::Tools)),
        _ => None,
    }
}

/// What has to hold after every event, put right in one place: nobody at work means idle, the
/// tree runs only when there is no reason to pause, a pause voids what was in flight, and the
/// model on the device answers the next in line once the agent it was answering has its reply
/// or has gone.
fn settle(tree: &mut Board, asked: Option<Pause>, passes: bool) {
    // The person's words are part of the work they began, and of no other. A question on the way does not end it.
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        if !at_work(tree.agents[slot].phase) && !rests_asking(&tree.agents[slot]) {
            tree.heard &= !(1 << slot);
        }
        slot += 1;
    }
    if !anyone_works(tree) {
        // What the phone said still holds.
        tree.phase = RunPhase::Idle;
    } else {
        if let Some(why) = asked {
            tree.why |= pause_bit(why);
        }
        let free = tree.why == 0;
        let mut slot = 0;
        while slot < MAXIMUM_AGENTS {
            let agent = &mut tree.agents[slot];
            if !free && tree.phase == RunPhase::Running && at_work(agent.phase) {
                // Whatever was in flight is void, and comes back under a new ticket.
                enter(agent, if agent.phase == Phase::Backoff { Phase::Calling } else { agent.phase });
            }
            if free && tree.phase == RunPhase::Paused {
                // Going on: whatever kept a model from answering may have passed, and a request
                // that is sent now carries everything that arrived meanwhile.
                agent.retries = 0;
                if agent.phase == Phase::Calling {
                    carry(agent);
                }
            }
            slot += 1;
        }
        tree.phase = if free { RunPhase::Running } else { RunPhase::Paused };
    }
    if passes || !holds_device(tree, usize::from(tree.device)) {
        // The next in line is the first seat after the one it answered last, going round, so
        // that an agent that asks again at once does not keep the others waiting. Its request is
        // sent now, under a new ticket.
        let last = usize::from(tree.device);
        let first = if last < MAXIMUM_AGENTS { last + 1 } else { 0 };
        let mut next = NO_SEAT;
        let mut slot = MAXIMUM_AGENTS;
        while slot > 0 {
            slot -= 1;
            if slot < first && holds_device(tree, slot) {
                next = slot as u8;
            }
        }
        let mut slot = MAXIMUM_AGENTS;
        while slot > first {
            slot -= 1;
            if holds_device(tree, slot) {
                next = slot as u8;
            }
        }
        tree.device = next;
        // An agent that is alone in line and has just asked again keeps its ticket.
        if usize::from(next) < MAXIMUM_AGENTS && usize::from(next) != last {
            call(&mut tree.agents[usize::from(next)]);
        }
    }
}

/// Whether the agent in this seat is asking the model on the device.
fn holds_device(tree: &Board, slot: usize) -> bool {
    slot < MAXIMUM_AGENTS && tree.agents[slot].phase == Phase::Calling && tree.agents[slot].local
}

/// One event for the tree, in the machine's own form.
pub fn board_step(rules: &Rules, tree: &mut Board, event: TreeEvent) -> Answer {
    let mut then = Then { finish: None, ends: None, frees: None, hears: None, pause: None, passes: false };
    let named = match named_by(event) {
        Some(id) => seat_of(tree, id),
        None => None,
    };
    let answer = match spoken_for(event) {
        None => outside(rules, tree, event, named, &mut then),
        // No answer is taken for an agent that is still in line for the model on the device.
        Some((seat, ticket, phase)) if current(tree, seat, ticket, phase) && !in_line(tree, usize::from(seat)) => {
            // The agent is read once, changed and put back, before anything follows from it.
            let slot = usize::from(seat);
            let mut this = tree.agents[slot];
            then.passes = phase == Phase::Calling && this.local;
            let answer = inside(rules, tree, &mut this, slot, event, named, &mut then);
            put(tree, slot, &this);
            answer
        }
        Some(_) => late(tree, event),
    };
    if let Some((slot, checked)) = then.finish {
        if let Some(outcome) = finish_turn(tree, slot, checked) {
            then.ends = Some(Ends { slot, outcome, below: false, tell: Some(true), reads: true });
        }
    }
    if let Some(ends) = then.ends {
        then.hears = conclude(tree, ends);
    }
    if let Some(slot) = then.frees {
        free(tree, slot);
    }
    if let Some(hears) = then.hears {
        deliver(tree, hears);
    }
    settle(tree, then.pause, then.passes);
    answer
}

/// An answer or a tool call that is late, doubled, for another agent or for another phase.
fn late(tree: &Board, event: TreeEvent) -> Answer {
    match event {
        TreeEvent::Start { .. } | TreeEvent::Message { .. } | TreeEvent::StopAgent { .. } | TreeEvent::Resolve { .. } | TreeEvent::Ask { .. } => {
            Answer::Refused { why: if tree.phase == RunPhase::Running { Denial::NotAllowed } else { Denial::NotRunning } }
        }
        _ => Answer::Ignored,
    }
}

/// What the person and the phone do. `named` is the seat of the agent the event names.
fn outside(rules: &Rules, tree: &mut Board, event: TreeEvent, named: Option<usize>, then: &mut Then) -> Answer {
    let refused = |why| Answer::Refused { why };
    match event {
        TreeEvent::Said { to } => {
            let Some(slot) = named else { return missing(tree, to) };
            // A worker has no surface: the person writes to the thread that started it.
            if !tree.agents[slot].durable {
                return refused(Denial::NotAllowed);
            }
            // Writing is saying to go on, and whoever writes is here: the reasons that say the
            // person is away are over.
            tree.why &= !WORDS_END;
            // To a thread at rest the words begin a turn that no agent is owed a report of,
            // unless it rested on a question.
            let resting = tree.agents[slot].phase == Phase::Resting;
            then.hears = Some(Hears { slot, wake: true, owes: false, report: false, quiet: false });
            // Its work is the person's from here on, until it ends.
            tree.heard |= 1 << slot;
            if resting { Answer::Woke } else { Answer::Delivered }
        }

        TreeEvent::Copied => {
            let coordinator = tree.agents[ROOT];
            then.hears = Some(Hears { slot: ROOT, wake: true, owes: false, report: false, quiet: true });
            if coordinator.phase == Phase::Resting && !rests_halted(&coordinator) { Answer::Woke } else { Answer::Delivered }
        }

        TreeEvent::Stop => {
            if tree.phase == RunPhase::Idle {
                return Answer::Ignored;
            }
            let mut slot = 0;
            while slot < MAXIMUM_AGENTS {
                if at_work(tree.agents[slot].phase) {
                    end(&mut tree.agents[slot], Outcome::Stopped);
                }
                slot += 1;
            }
            Answer::Accepted
        }

        TreeEvent::StopOne { agent } => {
            let Some(slot) = named else { return missing(tree, agent) };
            if slot == ROOT {
                // The coordinator's own answer, with the workers that are part of it. Threads go on: each has its
                // own stop, and the person pauses the project to stop them all.
                if !at_work(tree.agents[ROOT].phase) && !has_working_mate(tree, ROOT) {
                    return Answer::Ignored;
                }
                then.ends = Some(Ends { slot, outcome: Outcome::Stopped, below: false, tell: None, reads: false });
                return Answer::Stopped;
            }
            if !works_at_or_below(tree, slot) {
                return Answer::Ignored;
            }
            // Whoever waits for it has to hear of it. Nobody is woken from rest for it.
            then.ends = Some(Ends { slot, outcome: Outcome::Stopped, below: true, tell: Some(false), reads: false });
            Answer::Stopped
        }

        TreeEvent::ResolveOne { agent } => {
            let Some(slot) = named else { return missing(tree, agent) };
            if slot == ROOT || !tree.agents[slot].durable {
                return refused(Denial::NotAllowed);
            }
            // The person may end a thread over anything, also over words of theirs and a question to them.
            if works_at_or_below(tree, slot) {
                then.ends = Some(Ends { slot, outcome: Outcome::Stopped, below: true, tell: Some(false), reads: false });
            }
            then.frees = Some(slot);
            Answer::Released
        }
        TreeEvent::Reopen { parent, role, own, local, kept } => {
            let Some(above) = named else { return missing(tree, parent) };
            let started = rule(rules, role);
            if usize::from(role) >= rules.count || !started.durable {
                return refused(Denial::NotAllowed);
            }
            seat(tree, above, tree.agents[above], role, started, own, local, Some(kept))
        }

        TreeEvent::Release { agent } => {
            let Some(slot) = named else { return missing(tree, agent) };
            release(tree, slot)
        }

        TreeEvent::Interrupt { why } => {
            let bit = pause_bit(why);
            // A reason that holds already is no news.
            if tree.why & bit != 0 {
                return Answer::Ignored;
            }
            if tree.phase == RunPhase::Idle {
                // Nobody is at work. The next request waits for it.
                tree.why |= bit;
            } else {
                then.pause = Some(why);
            }
            Answer::Accepted
        }
        TreeEvent::Resume { why } => {
            let bit = pause_bit(why);
            if tree.why & bit == 0 {
                return Answer::Ignored;
            }
            tree.why &= !bit;
            Answer::Accepted
        }
        TreeEvent::Landed { copy } => {
            if landed(tree, copy) { Answer::Accepted } else { Answer::Ignored }
        }
        TreeEvent::Confine { on } => {
            if tree.confined == on {
                return Answer::Ignored;
            }
            tree.confined = on;
            let mut slot = 0;
            while slot < MAXIMUM_AGENTS {
                let agent = &mut tree.agents[slot];
                if on && agent.phase != Phase::Free && !agent.local {
                    agent.local = true;
                    if agent.phase == Phase::Calling {
                        // Its request to another model is void. It is in line for the one on the device.
                        call(agent);
                    }
                }
                slot += 1;
            }
            Answer::Accepted
        }
        TreeEvent::Route { agent, local } => {
            let Some(slot) = named else { return missing(tree, agent) };
            // What the person keeps on the device stays there.
            if tree.confined && !local {
                return refused(Denial::NotAllowed);
            }
            tree.agents[slot].local = local;
            if tree.agents[slot].phase == Phase::Calling {
                // Its request goes to the other model, under a new ticket.
                call(&mut tree.agents[slot]);
            }
            Answer::Accepted
        }

        _ => Answer::Ignored,
    }
}

/// Whether the agent in `slot`, which is not the coordinator's, or anything below it is at work.
pub fn works_at_or_below(tree: &Board, slot: usize) -> bool {
    let mut busy = at_work(tree.agents[slot].phase);
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        busy |= at_work(agent.phase) && lies_below(&agent, slot, other);
        other += 1;
    }
    busy
}

/// Whether the thread in `slot`, or a thread below it, is at work with words of the person's.
pub fn heard_at_or_below(tree: &Board, slot: usize) -> bool {
    let mut found = false;
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        let here = other == slot || lies_below(&agent, slot, other);
        found |= here && at_work(agent.phase) && tree.heard & (1 << other) != 0;
        other += 1;
    }
    found
}

/// Whether the person interrupted the thread in `slot`, or a thread below it, and it rests since.
pub fn halted_at_or_below(tree: &Board, slot: usize) -> bool {
    let mut found = false;
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        let here = other == slot || lies_below(&agent, slot, other);
        found |= here && agent.phase == Phase::Resting && agent.outcome == Outcome::Stopped;
        other += 1;
    }
    found
}

/// Whether the thread in `slot`, or a thread below it, rests on a question.
pub fn asks_at_or_below(tree: &Board, slot: usize) -> bool {
    let mut found = false;
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        let here = other == slot || lies_below(&agent, slot, other);
        found |= here && agent.phase == Phase::Resting && agent.outcome == Outcome::Asked;
        other += 1;
    }
    found
}

/// An answer the host owed the agent in seat `slot`, or a tool of that agent. `this` is the
/// agent, which the caller puts back; `named` is the seat of the agent the event names.
fn inside(rules: &Rules, tree: &mut Board, this: &mut Agent, slot: usize, event: TreeEvent, named: Option<usize>, then: &mut Then) -> Answer {
    let limits = rules.limits;
    let refused = |why| Answer::Refused { why };
    match event {
        TreeEvent::Reply { ending, .. } => {
            this.retries = 0;
            // The answer was given to everything its request carried.
            this.carries = 0;
            let mut outcome = None;
            match ending {
                Ending::Refused => outcome = Some(Outcome::Declined),
                Ending::Done => then.finish = Some((slot, None)),
                Ending::Tools | Ending::CutOff => {
                    if ending == Ending::CutOff {
                        this.turn = turn_tool_result(this.turn, true, false);
                    }
                    let step = turn_step(this.turn, true, false);
                    this.turn = step.next;
                    // A role the topology does not know runs no tool.
                    if step.decision == TurnDecision::RunTools && usize::from(this.role) < rules.count {
                        enter(this, Phase::Tools);
                    } else {
                        outcome = Some(Outcome::GaveUp);
                    }
                }
            }
            if let Some(outcome) = outcome {
                // A thread with words its model has not read reads them in a new turn before it
                // rests, whatever became of the old one.
                then.ends = Some(Ends { slot, outcome, below: false, tell: Some(true), reads: true });
            }
            Answer::Accepted
        }

        TreeEvent::Failed { failure, .. } => {
            match failure {
                Failure::Transient if this.retries < MAXIMUM_RETRIES => {
                    this.retries += 1;
                    enter(this, Phase::Backoff);
                }
                // The coordinator's model is like any other: its work ends as failed, the person sees why and says
                // whether it goes on, and no thread stands still for it (D800).
                Failure::Transient => {
                    // If words wait for it, the request that carries them is a new one.
                    this.retries = 0;
                    then.ends = Some(Ends { slot, outcome: Outcome::Failed, below: false, tell: Some(true), reads: true });
                }
                // What was refused for good would be refused again with the words that wait. They wait on in the
                // inbox, and go with the request that the person asks for.
                Failure::Rejected => {
                    this.retries = 0;
                    then.ends = Some(Ends { slot, outcome: Outcome::Failed, below: false, tell: Some(true), reads: false });
                }
            }
            Answer::Accepted
        }
        TreeEvent::TimerFired { .. } => {
            call(this);
            Answer::Accepted
        }

        TreeEvent::ToolResult { failed, changed, .. } => {
            this.turn = turn_tool_result(this.turn, failed, changed);
            if changed {
                landed(tree, this.variant);
            }
            Answer::Accepted
        }

        TreeEvent::ToolsDone { wait, .. } => {
            if this.inbox == 0 && wait && has_reporting_child(tree, slot) {
                enter(this, Phase::Waiting);
            } else {
                call(this);
            }
            Answer::Accepted
        }

        TreeEvent::Checked { verdict, .. } => {
            then.finish = Some((slot, Some(verdict)));
            Answer::Accepted
        }

        TreeEvent::Start { role, own, local, .. } => {
            let started = rule(rules, role);
            if !permits(this.grants, MAY_START) {
                return refused(Denial::NotPermitted);
            }
            if !may_start(rule(rules, this.role), role) || usize::from(role) >= rules.count {
                return refused(Denial::NotAllowed);
            }
            if working(tree) >= limits.at_once {
                return refused(Denial::TooManyAtOnce);
            }
            seat(tree, slot, *this, role, started, own, local, None)
        }

        TreeEvent::Message { to, .. } => {
            if !permits(this.grants, MAY_MESSAGE) {
                return refused(Denial::NotPermitted);
            }
            let Some(receiver) = named else { return missing(tree, to) };
            let that = tree.agents[receiver];
            let up = slot != ROOT && usize::from(this.parent) == receiver;
            let down = receiver != ROOT && usize::from(that.parent) == slot;
            // Peers write to each other only when both roles say so, so that one that is written
            // to can always write back.
            let peers = rule(rules, this.role).peers && rule(rules, that.role).peers;
            let across = slot != ROOT && receiver != ROOT && this.parent == that.parent && peers;
            if slot == receiver || !(up || down || across) {
                return refused(Denial::NotAllowed);
            }
            // Words from below or beside wake nobody whom the person interrupted or whose model failed.
            let wakes = that.phase == Phase::Resting && (down || !rests_halted(&that));
            if wakes && working(tree) >= limits.at_once {
                return refused(Denial::TooManyAtOnce);
            }
            // When its starter writes to it, its starter is to hear how it ends.
            then.hears = Some(Hears { slot: receiver, wake: true, owes: down, report: false, quiet: !down });
            if wakes { Answer::Woke } else { Answer::Delivered }
        }

        TreeEvent::StopAgent { agent, .. } | TreeEvent::Resolve { agent, .. } => {
            if !permits(this.grants, MAY_START) {
                return refused(Denial::NotPermitted);
            }
            let Some(target) = named else { return missing(tree, agent) };
            if target == ROOT || usize::from(tree.agents[target].parent) != slot {
                return refused(Denial::NotAllowed);
            }
            if let TreeEvent::Resolve { asked, .. } = event {
                if !tree.agents[target].durable {
                    return refused(Denial::NotAllowed);
                }
                if !asked {
                    // A question is the person's to answer or to put away, or its holder's to answer. No agent frees
                    // the seat of a thread that rests on one, or of a thread above it.
                    if asks_at_or_below(tree, target) {
                        return refused(Denial::Busy);
                    }
                    // Nor of one that the person interrupted,
                    if halted_at_or_below(tree, target) {
                        return refused(Denial::Halted);
                    }
                    // nor of one that is at work with words of theirs.
                    if heard_at_or_below(tree, target) {
                        return refused(Denial::Answering);
                    }
                }
                // Resolving ends what runs. The agent that asked is told by its tool.
                if works_at_or_below(tree, target) {
                    then.ends = Some(Ends { slot: target, outcome: Outcome::Stopped, below: true, tell: None, reads: false });
                }
                then.frees = Some(target);
                return Answer::Released;
            }
            // No agent stops a thread: it writes to it, changes its model or resolves it.
            if tree.agents[target].durable {
                return refused(Denial::NotAllowed);
            }
            if !works_at_or_below(tree, target) {
                return Answer::Ignored;
            }
            // The agent that asked is told by its tool.
            then.ends = Some(Ends { slot: target, outcome: Outcome::Stopped, below: true, tell: None, reads: false });
            Answer::Stopped
        }

        TreeEvent::Ask { .. } => {
            if !permits(this.grants, MAY_ASK) {
                return refused(Denial::NotPermitted);
            }
            // The coordinator asks by answering. A worker has no surface to ask on.
            if slot == ROOT || !this.durable {
                return refused(Denial::NotAllowed);
            }
            if this.inbox > 0 {
                return refused(Denial::Unread);
            }
            if has_reporting_child(tree, slot) {
                return refused(Denial::Busy);
            }
            then.ends = Some(Ends { slot, outcome: Outcome::Asked, below: false, tell: Some(true), reads: true });
            Answer::Accepted
        }

        _ => Answer::Ignored,
    }
}

/// Put a new agent in a free seat, below the thread in seat `parent`: at work when one of its
/// starter's tools asked for it, at rest when it is opened again. `rests` is then what was kept of it.
#[allow(clippy::too_many_arguments)]
fn seat(tree: &mut Board, parent: usize, starter: Agent, role: u8, started: RoleRule, own: bool, local: bool, rests: Option<Kept>) -> Answer {
    if let Some(why) = fits_below(&starter, started) {
        return Answer::Refused { why };
    }
    // Only a thread has a variant of its own: it keeps its seat when its work ends, so the
    // variant can still be chosen then. A worker's would be out of reach the moment it reports.
    if own && !started.durable {
        return Answer::Refused { why: Denial::NotAllowed };
    }
    let Some(slot) = first_free(tree) else { return Answer::Refused { why: Denial::NoRoom } };
    if tree.births == u32::MAX {
        return Answer::Refused { why: Denial::NoRoom };
    }
    let id = tree.births;
    tree.births += 1;
    let mut agent = Agent {
        role,
        id,
        parent: parent as u8,
        above: starter.parent,
        layer: started.layer,
        durable: started.durable,
        grants: started.grants,
        variant: if own { id } else { starter.variant },
        local: local || tree.confined,
        // A thread that rested on a question when it left its seat still owes its starter the
        // report of what it was started for, if it owed one then.
        reports: match rests {
            None => true,
            Some(kept) => kept.reports && kept.outcome == Outcome::Asked,
        },
        outcome: match rests {
            None => Outcome::Done,
            Some(kept) => kept.outcome,
        },
        ticket: tree.agents[slot].ticket,
        turn: turn_initial(),
        ..NOBODY
    };
    if rests.is_some() && permits(agent.grants, MAY_CHANGE) {
        // What was known of its copy left with its seat. It measures before it next says done.
        agent.turn.verdict = Verdict::Unchecked;
    }
    match rests {
        None => call(&mut agent),
        Some(kept) => {
            enter(&mut agent, Phase::Resting);
            if rests_halted(&agent) {
                agent.inbox = kept.unread;
            }
            if kept.heard && rests_asking(&agent) {
                tree.heard |= 1 << slot;
            }
        }
    }
    tree.agents[slot] = agent;
    Answer::Started { agent: slot as u8, id }
}

/// The thread in `slot`, which rests, leaves its seat with every thread below it.
fn release(tree: &mut Board, slot: usize) -> Answer {
    if slot == ROOT || !tree.agents[slot].durable {
        return Answer::Refused { why: Denial::NotAllowed };
    }
    if works_at_or_below(tree, slot) {
        return Answer::Refused { why: Denial::Busy };
    }
    free(tree, slot);
    Answer::Released
}

/// The seats of the thread in `slot` and of everything below it are empty again.
fn free(tree: &mut Board, slot: usize) {
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        if agent.phase != Phase::Free && (other == slot || lies_below(&agent, slot, other)) {
            enter(&mut tree.agents[other], Phase::Free);
        }
        other += 1;
    }
}

/// One event for the tree. The host saves `next` before it acts on it, then gives every seat
/// what [`tree_owes`] says. A tree of the wrong size is left as it is. Under a topology with more
/// roles than the machine counts nobody is started and no agent begins another round of tools,
/// and every other event is still taken: stop always works.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_step(topology: &Topology, tree: Tree, event: TreeEvent) -> TreeStep {
    let Some(mut board) = Board::of(&tree) else {
        return TreeStep { next: tree, answer: Answer::Ignored };
    };
    let rules = Rules::usable(topology);
    let answer = board_step(&rules, &mut board, event);
    TreeStep { next: board.tree(), answer }
}

// ------------------------------------------------------------ invariant ----

/// Whether a tree is one the machine can have reached under this topology.
///
/// The host asks it of every tree it reads from disk, and of the open tree when the topology or
/// a role is to change. When only [`tree_strangers`] stand in the way, it sets those aside.
/// Otherwise it sets every thread aside in the project's record and starts from
/// [`tree_restart`]. It is the invariant of the proofs ([`board_fits`]), and that every agent is
/// as its role says in this topology.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_fits(topology: &Topology, tree: &Tree) -> bool {
    let (Some(rules), Some(board)) = (Rules::of(topology), Board::of(tree)) else { return false };
    let mut fits = rules_are_sound(&rules) && board_fits(&rules, &board);
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        fits &= slot_agrees(&rules, &board, slot);
        slot += 1;
    }
    fits
}

/// The numbers of the agents that are not as their role says in this topology: a role was
/// edited, or the topology is another one. The host sets those threads aside (`Release`) before
/// it uses the topology, and a thread that is opened again is seated by the new rules.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_strangers(topology: &Topology, tree: &Tree) -> Vec<u32> {
    let (Some(rules), Some(board)) = (Rules::of(topology), Board::of(tree)) else { return Vec::new() };
    (0..MAXIMUM_AGENTS).filter(|slot| !slot_agrees(&rules, &board, *slot)).map(|slot| board.agents[slot].id).collect()
}

/// Whether the agent in a seat is as its role says in this topology.
pub fn slot_agrees(rules: &Rules, tree: &Board, slot: usize) -> bool {
    if slot >= MAXIMUM_AGENTS {
        return false;
    }
    let agent = tree.agents[slot];
    let own = rule(rules, agent.role);
    agent.phase == Phase::Free
        || (usize::from(agent.role) < rules.count && agent.layer == own.layer && agent.durable == own.durable && agent.grants == own.grants)
}

/// The invariant: it holds for [`board_initial`], and a step from a tree that fits gives a tree
/// that fits, under any topology whose limits are sound. It is [`run_fits`] and, for every seat,
/// [`seat_fits`].
pub fn board_fits(rules: &Rules, tree: &Board) -> bool {
    let mut fits = run_fits(rules.limits, tree);
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        fits &= seat_fits(tree, slot);
        slot += 1;
    }
    fits
}

/// The part of fitting that is about one seat and the agents next to it.
pub fn seat_fits(tree: &Board, slot: usize) -> bool {
    slot_fits(tree, slot, has_reporting_child(tree, slot), has_working_mate(tree, slot))
}

/// The part of fitting that is about the tree as a whole.
pub fn run_fits(limits: Limits, tree: &Board) -> bool {
    let root = tree.agents[ROOT];
    let idle = tree.phase == RunPhase::Idle;
    // The coordinator is there, with number 0, and changes what the person sees.
    let mut fits = limits_are_sound(limits)
        && root.phase != Phase::Free
        && root.role == 0
        && root.id == COORDINATOR
        && root.parent == 0
        && root.above == 0
        && root.layer == 0
        && root.durable
        && root.variant == 0
        && !root.reports
        && tree.births >= 1;
    // Idle is when nobody is at work. Otherwise the tree runs exactly when there is no reason to pause.
    fits &= idle != anyone_works(tree);
    fits &= tree.why & !ANY_PAUSE == 0 && (idle || (tree.phase == RunPhase::Paused) == (tree.why != 0));
    // The model on the device answers an agent that asks it, whenever one does.
    let mut wanted = false;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        let agent = tree.agents[slot];
        wanted |= holds_device(tree, slot);
        // What the person keeps on the device has no agent that asks a model elsewhere.
        fits &= !tree.confined || agent.phase == Phase::Free || agent.local;
        // No two agents share a number.
        let mut other = slot + 1;
        while other < MAXIMUM_AGENTS {
            let taken = agent.phase != Phase::Free && tree.agents[other].phase != Phase::Free;
            fits &= !taken || agent.id != tree.agents[other].id;
            other += 1;
        }
        slot += 1;
    }
    // The person's words are counted only for a thread that is at work with them, or rests on a question about them.
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        let agent = tree.agents[slot];
        fits &= tree.heard & (1 << slot) == 0 || (agent.durable && (at_work(agent.phase) || rests_asking(&agent)));
        slot += 1;
    }
    fits && if wanted { holds_device(tree, usize::from(tree.device)) } else { tree.device == NO_SEAT }
}

/// [`seat_fits`], given whether an agent it started is at work and will report (`reporter`),
/// and whether a worker it started is at work (`worker`).
fn slot_fits(tree: &Board, slot: usize, reporter: bool, worker: bool) -> bool {
    if slot >= MAXIMUM_AGENTS {
        return false;
    }
    let agent = tree.agents[slot];
    if agent.phase == Phase::Free {
        return true;
    }
    let mut fits = agent.retries <= MAXIMUM_RETRIES && agent.layer < MAXIMUM_LAYERS && agent.id < tree.births;
    // A worker never rests, and always reports. A thread at rest is owed to nobody, unless it
    // rests on a question to the person.
    fits &= agent.durable || (at_work(agent.phase) && agent.reports);
    fits &= at_work(agent.phase) || !agent.reports || agent.outcome == Outcome::Asked;
    // What nobody has read waits for an agent at work, or for one that rests until the person's word.
    fits &= at_work(agent.phase) || agent.inbox == 0 || rests_halted(&agent);
    // Only a request, in flight or waiting to be sent again, carries words.
    fits &= agent.carries == 0 || agent.phase == Phase::Calling || agent.phase == Phase::Backoff;
    // Waiting is for someone below who is at work and will report, and nothing unread is waited on.
    fits &= agent.phase != Phase::Waiting || (agent.inbox == 0 && reporter);
    // The model is measured when no worker of this agent can still change it.
    fits &= agent.phase != Phase::Checking || !worker;
    if slot != ROOT {
        let (parent, above) = (usize::from(agent.parent), usize::from(agent.above));
        if parent >= MAXIMUM_AGENTS || above >= MAXIMUM_AGENTS || parent == slot {
            return false;
        }
        let starter = tree.agents[parent];
        // Its parent is a thread in a layer above.
        fits &= starter.phase != Phase::Free && starter.durable && starter.layer < agent.layer;
        // `above` is its parent's parent, and that one was started by the coordinator.
        fits &= agent.above == starter.parent && tree.agents[above].parent == 0;
        // It is allowed nothing its parent lacks, and changes its parent's copy or, if it is a
        // thread, a variant of its own.
        fits &= permits(starter.grants, agent.grants) && agent.id != COORDINATOR;
        fits &= (agent.variant == agent.id && agent.durable) || agent.variant == starter.variant;
        // A worker at work has a parent at work, whose turn it is part of.
        fits &= agent.durable || at_work(starter.phase);
    }
    fits
}

// -------------------------------------------------------------- changes ----

/// One thing a change writes: a file of the model, the starting file, or the values over it.
/// A version is a name for one state: two are the same or not, and neither is older.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Written {
    /// Its version when the agent last read it.
    pub base: u64,
    /// Its version now.
    pub current: u64,
}

/// Whether a change lands. It lands whole or not at all, and only when nobody has written
/// anything it writes since its agent read it. The host then gives each written thing a version
/// it never had.
///
/// So two agents that change different files never refuse each other, and of two that change the
/// same file from the same reading, the second is refused with the text as it is now. This is
/// what the harness offers over today's document; the scene engine's own `propose` replaces it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn change_lands(written: &[Written]) -> bool {
    let mut index = 0;
    while index < written.len() {
        if written[index].base != written[index].current {
            return false;
        }
        index += 1;
    }
    true
}
