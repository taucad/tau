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
//! Five ideas keep a tree from stalling and from doing what it may not:
//!
//! 1. An agent waits only for agents it started. Waiting follows the tree downwards, so no two
//!    agents can wait for each other. A question to the person is a report, never a wait.
//! 2. Every agent at work is owed exactly one thing by the host ([`Owed`]), or waits for an agent
//!    below it, or for the one model on the device, which the machine hands on by itself. The
//!    host gives each thing it owes a deadline.
//! 3. Everything an agent can repeat draws on a count that only the person refills.
//! 4. An agent is never started with a permission its starter lacks, and writes only to peers
//!    that are allowed no more than itself, so nothing is gained by having another agent do it.
//! 5. An agent is named by a number that is never used again, so nothing meant for one that has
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
/// Most answers from models before the person is asked whether to go on, whatever a topology says.
pub const MAXIMUM_CALLS: u8 = 100;
/// Most messages between agents in one request, whatever a topology says.
pub const MAXIMUM_MESSAGES: u8 = 40;
/// Most agents one request may start, whatever a topology says.
pub const MAXIMUM_STARTS: u8 = 32;
/// Most model answers one agent may use tools after, in one turn. `protocol` stops at the same number.
pub const MAXIMUM_STEPS: u8 = 24;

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
    /// Read the model's text and values, the libraries and the shared notes.
    Read,
    /// Write shared notes.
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
    /// Model answers it may use tools after, in one turn: from when it starts or wakes until it rests.
    pub steps: u8,
    /// What it is allowed, one bit for each [`Permission`].
    pub grants: u16,
}

/// What one request may use, across the whole tree.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Limits {
    /// Agents at work at the same time, the coordinator included. Agents cannot go past it; the
    /// person, writing to a thread, can.
    pub at_once: u8,
    /// Agents started by one request.
    pub in_all: u8,
    /// Answers from models before the person is asked whether to go on.
    pub calls: u8,
    /// Messages between agents in one request.
    pub messages: u8,
    /// Cost before the person is asked whether to go on, in millionths of a US dollar.
    pub budget: u32,
}

/// Who may start and message whom, with which permissions, and how much. Role 0 is the coordinator.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Topology {
    pub roles: Vec<RoleRule>,
    pub limits: Limits,
}

const NO_ROLE: RoleRule = RoleRule { layer: 0, starts: 0, peers: false, durable: false, steps: 1, grants: 0 };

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
}

fn rule(rules: &Rules, role: u8) -> RoleRule {
    let index = usize::from(role);
    if index < rules.count && index < MAXIMUM_ROLES { rules.roles[index] } else { NO_ROLE }
}

fn may_start(rule: RoleRule, role: u8) -> bool {
    usize::from(role) < MAXIMUM_ROLES && rule.starts >> role & 1 == 1
}

/// Whether a topology says what it means. The host checks every topology it is given, from
/// settings or from the content pack, and uses a built-in one when the answer is no.
///
/// - Starting leads to a greater layer, so the tree has at most [`MAXIMUM_LAYERS`] layers.
/// - Only a thread starts agents. A worker is a leaf: its work is part of its starter's turn.
/// - The coordinator has full access, and a role is never allowed more than a role that may start it.
/// - A role that starts others may manage agents, one that writes to its peers may message, and
///   only a thread, which the person can see, may ask the person.
/// - Every limit is within what the machine counts.
///
/// The machine holds a tree to the first three at every start by itself, also under a topology
/// that this function refuses. So the answer says whether a topology is useful, not whether it
/// is safe.
#[cfg_attr(not(kani), uniffi::export)]
pub fn topology_is_sound(topology: &Topology) -> bool {
    Rules::of(topology).is_some_and(|rules| rules_are_sound(&rules))
}

/// Whether every limit is within what the machine counts.
pub fn limits_are_sound(limits: Limits) -> bool {
    limits.at_once >= 1
        && usize::from(limits.at_once) <= MAXIMUM_AGENTS
        && limits.in_all <= MAXIMUM_STARTS
        && limits.calls >= 1
        && limits.calls <= MAXIMUM_CALLS
        && limits.messages <= MAXIMUM_MESSAGES
        && limits.budget >= 1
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
            sound &= placed && role.steps >= 1 && role.steps <= MAXIMUM_STEPS;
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
const BUILDER_MAY: u16 = MAY_LOOK | MAY_READ | MAY_NOTE | MAY_CHANGE;
const READER_MAY: u16 = MAY_LOOK | MAY_READ | MAY_NOTE;

/// The roles every shipped topology has, in the same places, so a project can move from one
/// topology to another and keep its threads: the coordinator, a thread, a builder, a reader and
/// an inspector. `reach` is what the coordinator may start.
fn standard_roles(reach: u8) -> Vec<RoleRule> {
    let worker = |steps, grants| RoleRule { layer: 2, starts: 0, peers: false, durable: false, steps, grants };
    vec![
        // Full access.
        RoleRule { layer: 0, starts: reach, peers: false, durable: true, steps: 24, grants: MAY_EVERYTHING },
        // Everything but the app itself.
        RoleRule { layer: 1, starts: 0b11100, peers: true, durable: true, steps: 24, grants: THREAD_MAY },
        // Changes the model.
        worker(16, BUILDER_MAY),
        // Reads, looks and takes notes.
        worker(12, READER_MAY),
        // Only takes and views pictures and measurements.
        worker(8, MAY_LOOK),
    ]
}

/// The coordinator alone. It starts nobody; threads the project already has can still be written to.
#[cfg_attr(not(kani), uniffi::export)]
pub fn topology_solo() -> Topology {
    Topology { roles: standard_roles(0), limits: Limits { at_once: 2, in_all: 0, calls: 24, messages: 4, budget: 500_000 } }
}

/// The coordinator and its workers: builders, readers and inspectors.
#[cfg_attr(not(kani), uniffi::export)]
pub fn topology_flat() -> Topology {
    Topology { roles: standard_roles(0b11100), limits: Limits { at_once: 4, in_all: 6, calls: 40, messages: 20, budget: 1_000_000 } }
}

/// The coordinator, threads that stay with the project, and the workers of both.
#[cfg_attr(not(kani), uniffi::export)]
pub fn topology_threaded() -> Topology {
    Topology { roles: standard_roles(0b11110), limits: Limits { at_once: 6, in_all: 10, calls: 80, messages: 40, budget: 2_000_000 } }
}

// ----------------------------------------------------------------- tree ----

/// Where one agent is. All but the first and the last are *at work*.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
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
pub enum Outcome {
    /// Finished, and nothing is wrong that its model was not told about.
    Done,
    /// Finished, but a fault remains in the model.
    Flawed,
    /// Too many steps, or the same failure again and again.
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
    /// Reports and messages that arrived and that its model has not read.
    pub inbox: u8,
    /// How its work last ended. Meaningful while it rests, and in a free seat.
    pub outcome: Outcome,
    /// Its steps in this turn and what is known of the model it changed.
    pub turn: TurnState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum RunPhase {
    /// Nobody is at work.
    Idle,
    Running,
    /// Nothing moves until `Resume` or `Stop`. The host has no request in flight.
    Paused,
}

/// Why everything is paused, for the host to say and to know when it may go on by itself.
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
    /// The coordinator's model failed again and again. Set by the machine.
    NoAnswer,
    /// The cost reached the limit for one go. Only the person's word ends this pause.
    Budget,
    /// The models answered as often as one go allows. Only the person's word ends this pause.
    Steps,
}

/// A pause that asks the person whether to spend more. Going on from it is their consent.
fn asks_the_person(why: Pause) -> bool {
    matches!(why, Pause::Budget | Pause::Steps)
}

/// A pause that only the person can end: by signing in, adding credit, opening the project or
/// saying to go on. What the phone clears by itself never takes its place.
fn needs_the_person(why: Pause) -> bool {
    asks_the_person(why) || matches!(why, Pause::SignedOut | Pause::NoCredit | Pause::Closed | Pause::NoAnswer)
}

/// A pause that the person's words end, because writing is saying to go on: a question about
/// spending, or a coordinator whose model did not answer.
fn ends_on_words(why: Pause) -> bool {
    asks_the_person(why) || why == Pause::NoAnswer
}

#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Tree {
    /// Always [`MAXIMUM_AGENTS`] seats. Seat 0 is the coordinator.
    pub agents: Vec<Agent>,
    pub phase: RunPhase,
    /// Meaningful while paused.
    pub why: Pause,
    /// Model answers since the person last said to go.
    pub calls: u8,
    /// Cost since the person last said to go, in millionths of a US dollar.
    pub spent: u32,
    /// Agents started since nobody was at work.
    pub started: u8,
    /// Messages between agents since nobody was at work.
    pub sent: u8,
    /// The number the next agent gets. It only grows.
    pub births: u32,
    /// The seat of the agent the model on the device is answering, or [`NO_SEAT`].
    pub device: u8,
}

/// A tree as the machine reads it, with its seats in place. The proofs are about this form, and
/// [`Tree`] is how it crosses to the host and to disk.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Board {
    pub agents: [Agent; MAXIMUM_AGENTS],
    pub phase: RunPhase,
    pub why: Pause,
    pub calls: u8,
    pub spent: u32,
    pub started: u8,
    pub sent: u8,
    pub births: u32,
    pub device: u8,
}

impl Board {
    /// `None` when the tree does not have exactly the machine's seats.
    pub fn of(tree: &Tree) -> Option<Board> {
        let agents: [Agent; MAXIMUM_AGENTS] = tree.agents.as_slice().try_into().ok()?;
        Some(Board {
            agents,
            phase: tree.phase,
            why: tree.why,
            calls: tree.calls,
            spent: tree.spent,
            started: tree.started,
            sent: tree.sent,
            births: tree.births,
            device: tree.device,
        })
    }

    pub fn tree(&self) -> Tree {
        Tree {
            agents: self.agents.to_vec(),
            phase: self.phase,
            why: self.why,
            calls: self.calls,
            spent: self.spent,
            started: self.started,
            sent: self.sent,
            births: self.births,
            device: self.device,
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
    outcome: Outcome::Done,
    turn: TurnState { steps: 0, failures: 0, repairs: 0, verdict: Verdict::Sound, told: false },
};

/// A project that has not been spoken to: the coordinator rests and every other seat is free.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_initial() -> Tree {
    board_initial().tree()
}

pub fn board_initial() -> Board {
    let mut agents = [NOBODY; MAXIMUM_AGENTS];
    agents[ROOT].phase = Phase::Resting;
    agents[ROOT].durable = true;
    agents[ROOT].grants = MAY_EVERYTHING;
    Board { agents, phase: RunPhase::Idle, why: Pause::Suspended, calls: 0, spent: 0, started: 0, sent: 0, births: 1, device: NO_SEAT }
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

/// Everything that can happen to a tree. The person and the phone name an agent by its number;
/// the host answers for a seat with the ticket it was given; an agent's tool names its own seat
/// and ticket, and any other agent by number.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TreeEvent {
    /// The person wrote or said something to the coordinator or to a thread.
    Said { to: u32 },
    /// The person pressed stop for everything.
    Stop,
    /// The person pressed stop in one thread. It and everything it started stop.
    StopOne { agent: u32 },
    /// The person opens a thread again that had left its seat. It rests until it is written to.
    /// `own` gives it a variant of its own.
    Reopen { parent: u32, role: u8, own: bool, local: bool },
    /// A resting thread leaves its seat, with every thread below it: the person resolved it, or
    /// the host needs the room. The project's record keeps it.
    Release { agent: u32 },
    /// Nothing can go on for now. The host has ended every request in flight.
    Interrupt { why: Pause },
    /// The person, or the host when the reason has passed, lets a paused tree go on. From a pause
    /// that asks whether to spend more, only the person does.
    Resume,
    /// The model that answers for an agent changed between the device and Tau.
    Route { agent: u32, local: bool },

    /// A model answered. `cost` is in millionths of a US dollar.
    Reply { agent: u8, ticket: u32, ending: Ending, cost: u32 },
    /// A model did not answer.
    Failed { agent: u8, ticket: u32, failure: Failure },
    /// The wait before sending again is over.
    TimerFired { agent: u8, ticket: u32 },
    /// One tool finished. `changed` means it changed the agent's working copy of the model. A
    /// change is counted also when it arrives late, because one that landed has to be measured.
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
    /// An agent asks, through a tool, to stop one it started.
    StopAgent { by: u8, ticket: u32, agent: u32 },
    /// An agent asks, through a tool, to resolve a resting thread it started.
    Resolve { by: u8, ticket: u32, agent: u32 },
    /// A thread asks the person a question, through a tool, and rests.
    Ask { by: u8, ticket: u32 },
}

/// Why the machine said no. Nothing changed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Refusal {
    /// Nothing is running, or all is paused.
    NotRunning,
    /// The topology does not let this agent do that to that one, or the call is not from an
    /// agent whose tools are running now.
    NotAllowed,
    /// The agent's role lacks the permission, or would hand on one it lacks.
    NotPermitted,
    /// As many agents are at work as may be at once.
    TooManyAtOnce,
    /// This request has started as many agents as it may.
    TooManyInAll,
    /// Every seat is taken. A resting thread has to give up its seat first.
    NoRoom,
    /// No agent ever had this number.
    NoSuchAgent,
    /// That agent has left its seat: its work ended, or its thread was resolved or set aside.
    Gone,
    /// This request has sent as many messages as it may.
    TooManyMessages,
    /// It, or an agent below it, is still at work.
    Busy,
    /// Words or a report arrived that its model has not read. It reads them first.
    Unread,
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
    Refused { why: Refusal },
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
    /// A request to its model with this ticket, answered by `Reply` or `Failed` before a deadline.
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
/// running now, under this ticket, and it holds every one of them.
pub fn tool_allowed(tree: &Board, agent: u8, ticket: u32, needs: u16) -> bool {
    current(tree, agent, ticket, Phase::Tools) && permits(tree.agents[usize::from(agent)].grants, needs)
}

/// The copy of the model a change by this agent goes to: 0 for what the person sees, otherwise
/// the number of the agent whose variant it is. `None` when it may not change anything now.
pub fn write_target(tree: &Board, agent: u8, ticket: u32) -> Option<u32> {
    tool_allowed(tree, agent, ticket, MAY_CHANGE).then(|| tree.agents[usize::from(agent)].variant)
}

/// The copy that takes over the variant of agent `from`, when this agent chooses it: its own
/// working copy. `None` unless it may choose and change, it started `from`, and `from` has a
/// variant of its own. Only a thread has one, and a thread keeps its seat until it is resolved
/// or set aside, so its variant can be chosen after its work has ended.
pub fn adoption_target(tree: &Board, agent: u8, ticket: u32, from: u32) -> Option<u32> {
    if !tool_allowed(tree, agent, ticket, MAY_CHOOSE | MAY_CHANGE) {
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
pub fn tree_allows(tree: &Tree, agent: u8, ticket: u32, needs: u16) -> bool {
    Board::of(tree).is_some_and(|board| tool_allowed(&board, agent, ticket, needs))
}

/// [`write_target`] for the host.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_write_target(tree: &Tree, agent: u8, ticket: u32) -> Option<u32> {
    Board::of(tree).and_then(|board| write_target(&board, agent, ticket))
}

/// [`adoption_target`] for the host.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_adoption_target(tree: &Tree, agent: u8, ticket: u32, from: u32) -> Option<u32> {
    Board::of(tree).and_then(|board| adoption_target(&board, agent, ticket, from))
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

/// The agent asks its model. When that is the model on the device, [`settle`] says whose turn it is.
fn call(agent: &mut Agent) {
    enter(agent, Phase::Calling);
}

/// Put back what a step may change of the agent in a seat. What an agent is (its number, role,
/// place, permissions and copy) is written once, when it is seated, and never here.
fn put(tree: &mut Board, slot: usize, agent: &Agent) {
    let seat = &mut tree.agents[slot];
    seat.phase = agent.phase;
    seat.ticket = agent.ticket;
    seat.retries = agent.retries;
    seat.inbox = agent.inbox;
    seat.outcome = agent.outcome;
    seat.reports = agent.reports;
    seat.turn = agent.turn;
}

/// The work of an agent ends. A thread rests and keeps its seat. A worker leaves: its seat is
/// empty again and says how it ended.
fn end(agent: &mut Agent, outcome: Outcome) {
    enter(agent, if agent.durable { Phase::Resting } else { Phase::Free });
    agent.outcome = outcome;
    agent.inbox = 0;
    agent.retries = 0;
    // A thread that rests on a question has not finished what it was started for. When the
    // person answers and it ends, its starter still hears.
    agent.reports &= agent.durable && outcome == Outcome::Asked;
}

/// A turn of its own begins, with its steps again. What is known of the model stays: a change
/// nobody measured, or a fault its model was told about, is not forgotten by resting.
fn begin_turn(agent: &mut Agent) {
    agent.turn = TurnState { verdict: agent.turn.verdict, told: agent.turn.told, ..turn_initial() };
    agent.inbox = 0;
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

/// A change by `maker`, in seat `slot`, reaches everyone who answers for the copy it changed:
/// the agents above it that work on the same copy, and whoever the copy belongs to. None of
/// them can report "done" before its own measurement.
fn change_reaches(tree: &mut Board, maker: Agent, slot: usize) {
    let (parent, above) = (usize::from(maker.parent), usize::from(maker.above));
    if slot != ROOT && parent < MAXIMUM_AGENTS && above < MAXIMUM_AGENTS {
        if tree.agents[parent].phase != Phase::Free && tree.agents[parent].variant == maker.variant {
            unmeasured(tree, parent);
        }
        if tree.agents[above].phase != Phase::Free && tree.agents[above].variant == maker.variant {
            unmeasured(tree, above);
        }
    }
    let owner = seat_of(tree, maker.variant).unwrap_or(ROOT);
    unmeasured(tree, owner);
}

/// What an event leads to beyond what it changed itself. Each is carried out once, in this
/// order, so that every rule about ending, telling and pausing is written in one place.
#[derive(Clone, Copy)]
struct Then {
    /// The model of this agent has nothing more to do, or its check ended with this verdict.
    finish: Option<(usize, Option<Verdict>)>,
    /// The work of this agent ends.
    ends: Option<Ends>,
    /// Words or a report arrive for this agent.
    hears: Option<Hears>,
    /// Everything pauses.
    pause: Option<Pause>,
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
        agent.turn.steps = agent.turn.steps.saturating_add(1);
        if agent.inbox > 0 {
            agent.inbox = 0;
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
            _ if agent.inbox > 0 => {
                // Words arrived during the check. They are read before anything is reported.
                agent.inbox = 0;
                call(&mut agent);
            }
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
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        let worker = other != slot && usize::from(agent.parent) == slot && !agent.durable;
        if at_work(agent.phase) && if ends.below { lies_below(&agent, slot, other) } else { worker } {
            end(&mut tree.agents[other], Outcome::Stopped);
        }
        other += 1;
    }
    let mut agent = tree.agents[slot];
    let (parent, reports) = (usize::from(agent.parent), agent.reports);
    end(&mut agent, ends.outcome);
    put(tree, slot, &agent);
    match ends.tell {
        Some(wake) if slot != ROOT && reports && parent < MAXIMUM_AGENTS => Some(Hears { slot: parent, wake, owes: false, report: true }),
        _ => None,
    }
}

/// A report or a message arrives. A waiting agent wakes; a busy one reads it at its next step;
/// a resting one wakes when `wake` says so.
fn deliver(tree: &mut Board, hears: Hears) {
    let mut agent = tree.agents[hears.slot];
    match agent.phase {
        Phase::Waiting => call(&mut agent),
        Phase::Calling | Phase::Tools | Phase::Backoff | Phase::Checking => agent.inbox = agent.inbox.saturating_add(1),
        Phase::Resting if hears.wake => {
            begin_turn(&mut agent);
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
fn fits_below(starter: &Agent, started: RoleRule) -> Option<Refusal> {
    if !starter.durable || started.layer <= starter.layer || started.layer >= MAXIMUM_LAYERS {
        Some(Refusal::NotAllowed)
    } else if !permits(starter.grants, started.grants) {
        Some(Refusal::NotPermitted)
    } else {
        None
    }
}

/// Why nobody has this number now: it was never given, or its agent has left.
fn missing(tree: &Board, id: u32) -> Answer {
    Answer::Refused { why: if id < tree.births { Refusal::Gone } else { Refusal::NoSuchAgent } }
}

/// The agent an event names by its number, if it names one.
fn named_by(event: TreeEvent) -> Option<u32> {
    match event {
        TreeEvent::Said { to } | TreeEvent::Message { to, .. } => Some(to),
        TreeEvent::Reopen { parent, .. } => Some(parent),
        TreeEvent::StopOne { agent }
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

/// What has to hold after every event, put right in one place: nobody at work means idle, a
/// pause voids what was in flight, and the model on the device answers the first in line once
/// the agent it was answering has its reply or has gone.
fn settle(tree: &mut Board, asked: Option<Pause>) {
    if tree.phase != RunPhase::Idle && !anyone_works(tree) {
        tree.phase = RunPhase::Idle;
        tree.calls = 0;
        tree.spent = 0;
        tree.started = 0;
        tree.sent = 0;
    }
    if let Some(why) = asked {
        if tree.phase == RunPhase::Running {
            tree.phase = RunPhase::Paused;
            tree.why = why;
            let mut slot = 0;
            while slot < MAXIMUM_AGENTS {
                let phase = tree.agents[slot].phase;
                if at_work(phase) {
                    // Whatever was in flight is void, and comes back under a new ticket.
                    enter(&mut tree.agents[slot], if phase == Phase::Backoff { Phase::Calling } else { phase });
                }
                slot += 1;
            }
        }
    }
    if !holds_device(tree, usize::from(tree.device)) {
        // The next in line is the first seat after the one it answered last, going round, so
        // that no agent is passed over twice by the same one. Its request is sent now, under a
        // new ticket.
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
        if usize::from(next) < MAXIMUM_AGENTS {
            enter(&mut tree.agents[usize::from(next)], Phase::Calling);
        }
    }
}

/// Whether the agent in this seat is asking the model on the device.
fn holds_device(tree: &Board, slot: usize) -> bool {
    slot < MAXIMUM_AGENTS && tree.agents[slot].phase == Phase::Calling && tree.agents[slot].local
}

/// One event for the tree, in the machine's own form.
pub fn board_step(rules: &Rules, tree: &mut Board, event: TreeEvent) -> Answer {
    let mut then = Then { finish: None, ends: None, hears: None, pause: None };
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
            let answer = inside(rules, tree, &mut this, slot, event, named, &mut then);
            put(tree, slot, &this);
            answer
        }
        Some(_) => late(tree, event),
    };
    if let Some((slot, checked)) = then.finish {
        if let Some(outcome) = finish_turn(tree, slot, checked) {
            then.ends = Some(Ends { slot, outcome, below: false, tell: Some(true) });
        }
    }
    if let Some(ends) = then.ends {
        then.hears = conclude(tree, ends);
    }
    if let Some(hears) = then.hears {
        deliver(tree, hears);
    }
    settle(tree, then.pause);
    answer
}

/// An answer or a tool call that is late, doubled, for another agent or for another phase.
fn late(tree: &mut Board, event: TreeEvent) -> Answer {
    match event {
        TreeEvent::ToolResult { agent, changed: true, .. } => {
            // A change that landed has to be measured: by whoever sits in that seat now and by
            // everyone who answers for its copy, and, since the seat may have changed hands, by
            // the coordinator for what the person sees.
            let slot = usize::from(agent);
            if slot < MAXIMUM_AGENTS && tree.agents[slot].phase != Phase::Free {
                let maker = tree.agents[slot];
                unmeasured(tree, slot);
                change_reaches(tree, maker, slot);
            }
            unmeasured(tree, ROOT);
            Answer::Accepted
        }
        TreeEvent::Start { .. } | TreeEvent::Message { .. } | TreeEvent::StopAgent { .. } | TreeEvent::Resolve { .. } | TreeEvent::Ask { .. } => {
            Answer::Refused { why: if tree.phase == RunPhase::Running { Refusal::NotAllowed } else { Refusal::NotRunning } }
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
                return refused(Refusal::NotAllowed);
            }
            if tree.phase == RunPhase::Idle {
                tree.phase = RunPhase::Running;
            } else if tree.phase == RunPhase::Paused && ends_on_words(tree.why) {
                // Writing is saying to go on.
                go_on(tree);
            }
            // The person's words to a thread at rest begin a turn that no agent is owed a report
            // of, unless it rested on a question. They are a new request: it may start and write
            // to as many agents as any other.
            let resting = tree.agents[slot].phase == Phase::Resting;
            if resting {
                tree.started = 0;
                tree.sent = 0;
            }
            then.hears = Some(Hears { slot, wake: true, owes: false, report: false });
            if resting { Answer::Woke } else { Answer::Delivered }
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
                return refused(Refusal::NotAllowed);
            }
            if !works_at_or_below(tree, slot) {
                return Answer::Ignored;
            }
            // Whoever waits for it has to hear of it. Nobody is woken from rest for it.
            then.ends = Some(Ends { slot, outcome: Outcome::Stopped, below: true, tell: Some(false) });
            Answer::Stopped
        }

        TreeEvent::Reopen { parent, role, own, local } => {
            let Some(above) = named else { return missing(tree, parent) };
            let started = rule(rules, role);
            if usize::from(role) >= rules.count || !started.durable {
                return refused(Refusal::NotAllowed);
            }
            seat(tree, above, tree.agents[above], role, started, own, local, false)
        }

        TreeEvent::Release { agent } => {
            let Some(slot) = named else { return missing(tree, agent) };
            release(tree, slot)
        }

        // Only the machine asks the person about spending, so only their word answers it.
        TreeEvent::Interrupt { why } if asks_the_person(why) => Answer::Ignored,

        TreeEvent::Interrupt { why } => match tree.phase {
            RunPhase::Idle => Answer::Ignored,
            RunPhase::Running => {
                then.pause = Some(why);
                Answer::Accepted
            }
            RunPhase::Paused => {
                // What only the person can end stays open whatever else happens.
                if needs_the_person(tree.why) || tree.why == why {
                    return Answer::Ignored;
                }
                tree.why = why;
                Answer::Accepted
            }
        },

        TreeEvent::Resume => {
            if tree.phase != RunPhase::Paused {
                return Answer::Ignored;
            }
            go_on(tree);
            Answer::Accepted
        }

        TreeEvent::Route { agent, local } => {
            let Some(slot) = named else { return missing(tree, agent) };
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

/// A paused tree goes on. After a question about spending that is the person's consent to
/// another go.
fn go_on(tree: &mut Board) {
    tree.phase = RunPhase::Running;
    if asks_the_person(tree.why) {
        tree.calls = 0;
        tree.spent = 0;
    }
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        // Whatever kept a model from answering may have passed.
        tree.agents[slot].retries = 0;
        slot += 1;
    }
}

/// Whether the agent in `slot`, which is not the coordinator's, or anything below it is at work.
fn works_at_or_below(tree: &Board, slot: usize) -> bool {
    let mut busy = at_work(tree.agents[slot].phase);
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        busy |= at_work(agent.phase) && lies_below(&agent, slot, other);
        other += 1;
    }
    busy
}

/// An answer the host owed the agent in seat `slot`, or a tool of that agent. `this` is the
/// agent, which the caller puts back; `named` is the seat of the agent the event names.
fn inside(rules: &Rules, tree: &mut Board, this: &mut Agent, slot: usize, event: TreeEvent, named: Option<usize>, then: &mut Then) -> Answer {
    let limits = rules.limits;
    let refused = |why| Answer::Refused { why };
    match event {
        TreeEvent::Reply { ending, cost, .. } => {
            tree.calls = tree.calls.saturating_add(1);
            tree.spent = tree.spent.saturating_add(cost);
            this.retries = 0;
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
                    let allowed = u32::from(rule(rules, this.role).steps);
                    if step.decision == TurnDecision::RunTools && step.next.steps < allowed {
                        enter(this, Phase::Tools);
                    } else {
                        outcome = Some(Outcome::GaveUp);
                    }
                }
            }
            if let Some(outcome) = outcome {
                if this.durable && this.inbox > 0 {
                    // Words arrived that its model has not read. It reads them in a new turn
                    // before it rests, whatever became of the old one.
                    begin_turn(this);
                } else {
                    then.ends = Some(Ends { slot, outcome, below: false, tell: Some(true) });
                }
            }
            // One go is used up: ask before spending more, if anything is left to do.
            if tree.spent >= limits.budget {
                then.pause = Some(Pause::Budget);
            } else if tree.calls >= limits.calls {
                then.pause = Some(Pause::Steps);
            }
            Answer::Accepted
        }

        TreeEvent::Failed { failure, .. } => {
            match failure {
                Failure::Transient if this.retries < MAXIMUM_RETRIES => {
                    this.retries += 1;
                    enter(this, Phase::Backoff);
                }
                // Without the coordinator there is nobody to decide what to do instead, so its
                // workers keep what they have and the person is asked.
                Failure::Transient if slot == ROOT => then.pause = Some(Pause::NoAnswer),
                Failure::Transient | Failure::Rejected => {
                    then.ends = Some(Ends { slot, outcome: Outcome::Failed, below: false, tell: Some(true) });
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
                change_reaches(tree, *this, slot);
            }
            Answer::Accepted
        }

        TreeEvent::ToolsDone { wait, .. } => {
            if this.inbox == 0 && wait && has_reporting_child(tree, slot) {
                enter(this, Phase::Waiting);
            } else {
                this.inbox = 0;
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
                return refused(Refusal::NotPermitted);
            }
            if !may_start(rule(rules, this.role), role) || usize::from(role) >= rules.count {
                return refused(Refusal::NotAllowed);
            }
            if tree.started >= limits.in_all {
                return refused(Refusal::TooManyInAll);
            }
            if working(tree) >= limits.at_once {
                return refused(Refusal::TooManyAtOnce);
            }
            let answer = seat(tree, slot, *this, role, started, own, local, true);
            if matches!(answer, Answer::Started { .. }) {
                tree.started += 1;
            }
            answer
        }

        TreeEvent::Message { to, .. } => {
            if !permits(this.grants, MAY_MESSAGE) {
                return refused(Refusal::NotPermitted);
            }
            let Some(receiver) = named else { return missing(tree, to) };
            let that = tree.agents[receiver];
            let up = slot != ROOT && usize::from(this.parent) == receiver;
            let down = receiver != ROOT && usize::from(that.parent) == slot;
            let across = slot != ROOT && receiver != ROOT && this.parent == that.parent && rule(rules, this.role).peers;
            if slot == receiver || !(up || down || across) {
                return refused(Refusal::NotAllowed);
            }
            // A peer is written to only by one that is allowed everything it is, so that no
            // agent has another do what it may not do itself.
            if !(up || down) && !permits(this.grants, that.grants) {
                return refused(Refusal::NotPermitted);
            }
            if tree.sent >= limits.messages {
                return refused(Refusal::TooManyMessages);
            }
            let resting = that.phase == Phase::Resting;
            if resting && working(tree) >= limits.at_once {
                return refused(Refusal::TooManyAtOnce);
            }
            tree.sent += 1;
            // When its starter writes to it, its starter is to hear how it ends.
            then.hears = Some(Hears { slot: receiver, wake: true, owes: down, report: false });
            if resting { Answer::Woke } else { Answer::Delivered }
        }

        TreeEvent::StopAgent { agent, .. } | TreeEvent::Resolve { agent, .. } => {
            if !permits(this.grants, MAY_START) {
                return refused(Refusal::NotPermitted);
            }
            let Some(target) = named else { return missing(tree, agent) };
            if target == ROOT || usize::from(tree.agents[target].parent) != slot {
                return refused(Refusal::NotAllowed);
            }
            if matches!(event, TreeEvent::Resolve { .. }) {
                return release(tree, target);
            }
            if !works_at_or_below(tree, target) {
                return Answer::Ignored;
            }
            // The agent that asked is told by its tool.
            then.ends = Some(Ends { slot: target, outcome: Outcome::Stopped, below: true, tell: None });
            Answer::Stopped
        }

        TreeEvent::Ask { .. } => {
            if !permits(this.grants, MAY_ASK) {
                return refused(Refusal::NotPermitted);
            }
            // The coordinator asks by answering. A worker has no surface to ask on.
            if slot == ROOT || !this.durable {
                return refused(Refusal::NotAllowed);
            }
            if this.inbox > 0 {
                return refused(Refusal::Unread);
            }
            if has_reporting_child(tree, slot) {
                return refused(Refusal::Busy);
            }
            then.ends = Some(Ends { slot, outcome: Outcome::Asked, below: false, tell: Some(true) });
            Answer::Accepted
        }

        _ => Answer::Ignored,
    }
}

/// Put a new agent in a free seat, below the thread in seat `parent`: at work when one of its
/// starter's tools asked for it, at rest when the person opened it again.
#[allow(clippy::too_many_arguments)]
fn seat(tree: &mut Board, parent: usize, starter: Agent, role: u8, started: RoleRule, own: bool, local: bool, works: bool) -> Answer {
    if let Some(why) = fits_below(&starter, started) {
        return Answer::Refused { why };
    }
    // Only a thread has a variant of its own: it keeps its seat when its work ends, so the
    // variant can still be chosen then. A worker's would be out of reach the moment it reports.
    if own && !started.durable {
        return Answer::Refused { why: Refusal::NotAllowed };
    }
    let Some(slot) = first_free(tree) else { return Answer::Refused { why: Refusal::NoRoom } };
    if tree.births == u32::MAX {
        return Answer::Refused { why: Refusal::NoRoom };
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
        local,
        reports: works,
        ticket: tree.agents[slot].ticket,
        turn: turn_initial(),
        ..NOBODY
    };
    if works { call(&mut agent) } else { enter(&mut agent, Phase::Resting) }
    tree.agents[slot] = agent;
    Answer::Started { agent: slot as u8, id }
}

/// The thread in `slot`, which rests, leaves its seat with every thread below it.
fn release(tree: &mut Board, slot: usize) -> Answer {
    if slot == ROOT || !tree.agents[slot].durable {
        return Answer::Refused { why: Refusal::NotAllowed };
    }
    if works_at_or_below(tree, slot) {
        return Answer::Refused { why: Refusal::Busy };
    }
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        if agent.phase != Phase::Free && (other == slot || lies_below(&agent, slot, other)) {
            enter(&mut tree.agents[other], Phase::Free);
        }
        other += 1;
    }
    Answer::Released
}

/// One event for the tree. The host saves `next` before it acts on it, then gives every seat
/// what [`tree_owes`] says. A tree of the wrong size is left as it is. A topology with more roles
/// than the machine counts starts nobody and allows nothing new, and every other event is still
/// taken: stop always works.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_step(topology: &Topology, tree: Tree, event: TreeEvent) -> TreeStep {
    let Some(mut board) = Board::of(&tree) else {
        return TreeStep { next: tree, answer: Answer::Ignored };
    };
    let rules = Rules::of(topology).unwrap_or(Rules { roles: [NO_ROLE; MAXIMUM_ROLES], count: 0, limits: topology.limits });
    let answer = board_step(&rules, &mut board, event);
    TreeStep { next: board.tree(), answer }
}

// ------------------------------------------------------------ invariant ----

/// Whether a tree is one the machine can have reached under this topology.
///
/// The host asks it of every tree it reads from disk, and of the open tree when the topology or
/// a role is to change. When the answer is no, it sets every thread aside in the project's
/// record and starts from [`tree_initial`]; a thread that is opened again is seated by the new
/// rules. It is the invariant of the proofs ([`board_fits`]), and that every agent is as its
/// role says in this topology.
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
    let asked = tree.phase == RunPhase::Paused && asks_the_person(tree.why);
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
        && tree.births >= 1;
    // Idle is when nobody is at work, and then nothing is counted.
    fits &= idle != anyone_works(tree);
    fits &= !idle || (tree.calls == 0 && tree.spent == 0 && tree.started == 0 && tree.sent == 0);
    // A go has room left, or the person is being asked.
    fits &= idle || asked || (tree.calls < limits.calls && tree.spent < limits.budget);
    fits &= tree.started <= limits.in_all && tree.sent <= limits.messages;
    // The model on the device answers an agent that asks it, whenever one does.
    let mut wanted = false;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        let agent = tree.agents[slot];
        wanted |= holds_device(tree, slot);
        // No two agents share a number.
        let mut other = slot + 1;
        while other < MAXIMUM_AGENTS {
            let taken = agent.phase != Phase::Free && tree.agents[other].phase != Phase::Free;
            fits &= !taken || agent.id != tree.agents[other].id;
            other += 1;
        }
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
    fits &= at_work(agent.phase) || (agent.inbox == 0 && (!agent.reports || agent.outcome == Outcome::Asked));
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
