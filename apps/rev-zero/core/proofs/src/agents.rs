//! Proofs for the tree of agents. The machine is included by path, as the protocol is.
//!
//! Every harness starts from *any* tree that fits (`board_fits`) under *any* topology whose limits
//! the machine can count, with every seat and all eight roles, and takes one step. Fitting is
//! proved to hold at the start and after every step, so each property holds in every tree the
//! app can reach, for the topologies it ships and for any later one.
//!
//! The roles of that topology may say anything at all: the machine holds a tree to its shape and
//! its permissions by itself. `rules_are_sound` is assumed only in the two harnesses that are
//! about sound topologies.
//!
//! There is one harness for each kind of event. Each proves what holds of every step
//! (`every_step`) and what that event in particular promises. Every assertion carries the
//! property it proves in words, which is what Kani prints when a change to the machine breaks it.
//!
//! The harnesses work on `Board` and `Rules`, the forms with a fixed number of places that the
//! machine itself works on. `Tree` and `Topology` are the same things as lists, for the host;
//! the last harnesses show that going from one to the other loses nothing.
//!
//! What these one-step results add up to over a whole run is proved in
//! `specs/agents/AgentRuns.lean`: its three premises are the assertions of `every_step` that
//! speak of fitting and of `rank`.

use crate::protocol::*;

const ROOT: usize = 0;
const SEATS: u8 = MAXIMUM_AGENTS as u8;

fn below(limit: u8) -> u8 {
    let value: u8 = kani::any();
    kani::assume(value < limit);
    value
}

pub(crate) fn any_seat() -> usize {
    usize::from(below(SEATS))
}

fn any_role() -> RoleRule {
    RoleRule {
        layer: kani::any(),
        starts: kani::any(),
        peers: kani::any(),
        durable: kani::any(),
        grants: kani::any(),
    }
}

/// Any eight roles, of which any number count, with any limits: sound or not.
fn any_rules() -> Rules {
    let mut roles = [any_role(); MAXIMUM_ROLES];
    let mut index = 1;
    while index < MAXIMUM_ROLES {
        roles[index] = any_role();
        index += 1;
    }
    let limits = Limits { at_once: kani::any() };
    Rules { roles, count: kani::any(), limits }
}

/// Any topology with limits the machine can count. Its roles may say anything.
pub(crate) fn sound_rules() -> Rules {
    let rules = any_rules();
    kani::assume(limits_are_sound(rules.limits));
    rules
}

fn any_phase() -> Phase {
    match below(7) {
        0 => Phase::Free,
        1 => Phase::Calling,
        2 => Phase::Tools,
        3 => Phase::Waiting,
        4 => Phase::Backoff,
        5 => Phase::Checking,
        _ => Phase::Resting,
    }
}

pub(crate) fn any_outcome() -> Outcome {
    match below(7) {
        0 => Outcome::Done,
        1 => Outcome::Flawed,
        2 => Outcome::GaveUp,
        3 => Outcome::Failed,
        4 => Outcome::Declined,
        5 => Outcome::Stopped,
        _ => Outcome::Asked,
    }
}

fn any_verdict() -> Verdict {
    match below(4) {
        0 => Verdict::Unchecked,
        1 => Verdict::Sound,
        2 => Verdict::Doubtful,
        _ => Verdict::Broken,
    }
}

pub(crate) fn any_pause() -> Pause {
    match below(8) {
        0 => Pause::Suspended,
        1 => Pause::Offline,
        2 => Pause::Limited,
        3 => Pause::SignedOut,
        4 => Pause::NoCredit,
        5 => Pause::ModelPaused,
        6 => Pause::Closed,
        _ => Pause::Held,
    }
}

fn any_agent() -> Agent {
    Agent {
        phase: any_phase(),
        role: kani::any(),
        id: kani::any(),
        parent: kani::any(),
        above: kani::any(),
        layer: kani::any(),
        durable: kani::any(),
        grants: kani::any(),
        variant: kani::any(),
        local: kani::any(),
        reports: kani::any(),
        ticket: kani::any(),
        retries: kani::any(),
        inbox: kani::any(),
        carries: kani::any(),
        outcome: any_outcome(),
        turn: TurnState {
            failures: kani::any(),
            repairs: kani::any(),
            verdict: any_verdict(),
            told: kani::any(),
        },
    }
}

/// Every seat holding anything at all.
fn any_board() -> Board {
    let mut agents = [any_agent(); MAXIMUM_AGENTS];
    let mut slot = 1;
    while slot < MAXIMUM_AGENTS {
        agents[slot] = any_agent();
        slot += 1;
    }
    Board {
        agents,
        phase: match below(3) {
            0 => RunPhase::Idle,
            1 => RunPhase::Running,
            _ => RunPhase::Paused,
        },
        why: kani::any(),
        births: kani::any(),
        device: kani::any(),
        confined: kani::any(),
        heard: kani::any(),
    }
}

pub(crate) fn fitting_board(rules: &Rules) -> Board {
    let board = any_board();
    kani::assume(board_fits(rules, &board));
    board
}

/// One step, as the app takes it.
fn stepped(rules: &Rules, board: Board, event: TreeEvent) -> (Board, Answer) {
    let mut next = board;
    let answer = board_step(rules, &mut next, event);
    (next, answer)
}

fn any_ending() -> Ending {
    match below(4) {
        0 => Ending::Tools,
        1 => Ending::Done,
        2 => Ending::CutOff,
        _ => Ending::Refused,
    }
}

fn any_failure() -> Failure {
    if kani::any() { Failure::Transient } else { Failure::Rejected }
}

/// Any event at all.
pub(crate) fn any_event() -> TreeEvent {
    let (agent, ticket, id): (u8, u32, u32) = (kani::any(), kani::any(), kani::any());
    let (role, own, local): (u8, bool, bool) = (kani::any(), kani::any(), kani::any());
    match below(23) {
        0 => TreeEvent::Reply { agent, ticket, ending: any_ending() },
        1 => TreeEvent::Failed { agent, ticket, failure: any_failure() },
        2 => TreeEvent::TimerFired { agent, ticket },
        3 => TreeEvent::ToolsDone { agent, ticket, wait: kani::any() },
        4 => TreeEvent::Checked { agent, ticket, verdict: any_verdict() },
        5 => TreeEvent::ToolResult { agent, ticket, failed: kani::any(), changed: kani::any() },
        6 => TreeEvent::Start { by: agent, ticket, role, own, local },
        7 => TreeEvent::Message { from: agent, ticket, to: id },
        8 => TreeEvent::StopAgent { by: agent, ticket, agent: id },
        9 => TreeEvent::Resolve { by: agent, ticket, agent: id, asked: kani::any() },
        10 => TreeEvent::Ask { by: agent, ticket },
        11 => TreeEvent::Said { to: id },
        12 => TreeEvent::Stop,
        13 => TreeEvent::StopOne { agent: id },
        14 => TreeEvent::Reopen { parent: id, role, own, local, kept: kani::any() },
        15 => TreeEvent::Release { agent: id },
        16 => TreeEvent::Interrupt { why: any_pause() },
        17 => TreeEvent::Resume { why: any_pause() },
        18 => TreeEvent::Landed { copy: id },
        19 => TreeEvent::Confine { on: kani::any() },
        20 => TreeEvent::ResolveOne { agent: id },
        21 => TreeEvent::Copied,
        _ => TreeEvent::Route { agent: id, local },
    }
}

pub(crate) fn at_work(phase: Phase) -> bool {
    !matches!(phase, Phase::Free | Phase::Resting)
}

/// The reasons to pause that the person's words end.
fn words_end() -> u16 {
    pause_bit(Pause::Suspended) | pause_bit(Pause::Closed)
}

/// Whether both roles let their agents write to the agents beside them.
fn both_peers(rules: &Rules, one: u8, other: u8) -> bool {
    let says = |role: u8| usize::from(role) < rules.count && usize::from(role) < MAXIMUM_ROLES && rules.roles[usize::from(role)].peers;
    says(one) && says(other)
}

/// Whether the agent in this seat asks the model on the device.
fn asks_device(tree: &Board, slot: usize) -> bool {
    tree.agents[slot].phase == Phase::Calling && tree.agents[slot].local
}

/// Whether anything is at work in seat `target` or below it.
fn busy_at_or_below(tree: &Board, target: usize) -> bool {
    let mut busy = at_work(tree.agents[target].phase);
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        busy |= at_work(tree.agents[other].phase) && under(&tree.agents[other], target, other);
        other += 1;
    }
    busy
}

fn seated(agent: &Agent) -> bool {
    agent.phase != Phase::Free
}

/// Whether the agent in seat `slot` lies below the one in seat `target`.
pub(crate) fn under(agent: &Agent, target: usize, slot: usize) -> bool {
    slot != ROOT && slot != target && seated(agent) && (usize::from(agent.parent) == target || usize::from(agent.above) == target)
}

/// Whether this agent's tools are running under this ticket.
fn runs_tools(tree: &Board, by: u8, ticket: u32) -> bool {
    let slot = usize::from(by);
    tree.phase == RunPhase::Running && slot < MAXIMUM_AGENTS && tree.agents[slot].phase == Phase::Tools && tree.agents[slot].ticket == ticket
}

/// The answer the host owes for this event, if it is one: the seat, the ticket and what is owed.
fn answers(event: TreeEvent) -> Option<(u8, u32, Owed)> {
    match event {
        TreeEvent::Reply { agent, ticket, .. } | TreeEvent::Failed { agent, ticket, .. } => Some((agent, ticket, Owed::Reply)),
        TreeEvent::TimerFired { agent, ticket } => Some((agent, ticket, Owed::Timer)),
        TreeEvent::ToolsDone { agent, ticket, .. } => Some((agent, ticket, Owed::Tools)),
        TreeEvent::Checked { agent, ticket, .. } => Some((agent, ticket, Owed::Check)),
        _ => None,
    }
}

/// Whether the event is the answer the host owes this tree now: for the right agent, in the
/// phase that asked for it, with that phase's ticket.
pub(crate) fn is_owed(tree: &Board, event: TreeEvent) -> bool {
    let Some((agent, ticket, wanted)) = answers(event) else { return false };
    let slot = usize::from(agent);
    slot < MAXIMUM_AGENTS && owed(tree, slot) == wanted && tree.agents[slot].ticket == ticket
}

/// How much is left to do before a model has to answer again. It is a whole number, and every
/// other answer the host owes lowers it. So nothing goes round by itself: a request goes on only
/// as long as its models find something to do.
///
/// It says how far each agent is from its next answer. Words that no request has carried yet count
/// as one more request with all its retries, because a thread whose request fails over them sends
/// a new one. An agent weighs eight times one of the layer above, because its report may wake the
/// agent that started it, or be such words.
pub(crate) fn rank(tree: &Board) -> u32 {
    if tree.phase == RunPhase::Idle {
        return 0;
    }
    let mut near = 0u32;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        near += weight(&tree.agents[slot]);
        slot += 1;
    }
    near + u32::from(tree.phase == RunPhase::Running)
}

/// What one agent adds to [`rank`].
pub(crate) fn weight(agent: &Agent) -> u32 {
    let retries = u32::from(MAXIMUM_RETRIES);
    let left = retries.saturating_sub(u32::from(agent.retries));
    let steps = match agent.phase {
        Phase::Free | Phase::Resting => 0,
        Phase::Calling => 2 * left + 1,
        Phase::Backoff => 2 * left + 2,
        Phase::Waiting => 2 * retries + 1,
        Phase::Tools | Phase::Checking => 2 * retries + 2,
    };
    let steps = if agent.inbox > 0 && at_work(agent.phase) { steps + 2 * retries + 1 } else { steps };
    match agent.layer {
        0 => steps,
        1 => steps << 3,
        2 => steps << 6,
        _ => steps << 9,
    }
}

/// What holds of every step, whatever the event. One seat, any one, stands for all of them.
fn every_step(rules: &Rules, tree: &Board, event: TreeEvent, next: &Board, answer: Answer) {
    still_fits(rules, tree, next, answer);
    keeps_its_word(rules, tree, event, next, answer);
    leaves_less(tree, event, next, answer);
}

/// The invariant holds after the step, and what an agent is never changes.
fn still_fits(rules: &Rules, tree: &Board, next: &Board, answer: Answer) {
    let limits = rules.limits;
    let slot = any_seat();
    let (before, after) = (tree.agents[slot], next.agents[slot]);

    // Fitting is `run_fits` for the tree and `seat_fits` for every seat.
    assert!(run_fits(limits, next), "the tree still fits: as a whole");
    assert!(seat_fits(next, slot), "the tree still fits: every seat");
    assert!(!matches!(answer, Answer::Refused { .. } | Answer::Ignored) || *next == *tree, "an event that is refused or ignored changes nothing");

    if seated(&before) && seated(&after) {
        let same = after.id == before.id && after.role == before.role && after.grants == before.grants && after.variant == before.variant;
        let placed = after.parent == before.parent && after.above == before.above && after.layer == before.layer && after.durable == before.durable;
        assert!(same && placed, "what an agent is never changes while it has its seat");
    }
    assert!(next.births >= tree.births, "numbers only grow");
    // A seat's ticket goes forward only, also when its agent leaves and another takes the seat,
    // so no answer meant for one agent of a seat is taken for the next.
    let moved = after.ticket.wrapping_sub(before.ticket);
    assert!(moved < 8, "the ticket of a seat only goes forward");
    assert!(!seated(&after) || (seated(&before) && after.id == before.id) || moved > 0, "a new agent in a seat begins under a ticket that no agent of that seat had");
    assert!(!slot_agrees(rules, tree, slot) || slot_agrees(rules, next, slot), "an agent stays as its role says");
}

/// What a step promises about pausing, ending, reporting and measuring.
fn keeps_its_word(rules: &Rules, tree: &Board, event: TreeEvent, next: &Board, answer: Answer) {
    let limits = rules.limits;
    let slot = any_seat();
    let (before, after) = (tree.agents[slot], next.agents[slot]);

    let words = matches!(event, TreeEvent::Said { .. }) && matches!(answer, Answer::Woke | Answer::Delivered);
    // A reason to pause goes only when the host says that it passed, or when the person's words end it.
    let passed = match event {
        TreeEvent::Resume { why } => pause_bit(why),
        TreeEvent::Said { .. } if words => words_end(),
        _ => 0,
    };
    assert!(tree.why & !next.why & !passed == 0, "no reason to pause is dropped: it passes, or the person's words end it");
    assert!(next.why & !tree.why == 0 || matches!(event, TreeEvent::Interrupt { .. }), "only the phone gives a reason to pause, and the machine none of its own");
    assert!(next.confined == tree.confined || matches!(event, TreeEvent::Confine { .. }), "only the person's choice of model keeps a project on the device, or lets it go");
    if !matches!(event, TreeEvent::Said { .. } | TreeEvent::Copied) {
        assert!(working(next) <= working(tree) || working(next) <= limits.at_once, "no agent's doing puts more agents to work at once than the topology allows");
    }

    if at_work(before.phase) && !at_work(after.phase) {
        let checked = after.turn.verdict == Verdict::Sound || (after.turn.verdict == Verdict::Doubtful && after.turn.told);
        assert!(after.outcome != Outcome::Done || checked, "a quiet end is a checked model");
        let finished = matches!(after.outcome, Outcome::Done | Outcome::Flawed);
        assert!(!finished || (before.inbox == 0 && !has_reporting_child(tree, slot)), "nothing is reported over unread words or an agent that is still to report");
        // The person's own stop, their resolve, and a resolve that they asked an agent for.
        let own_stop = matches!(event, TreeEvent::Stop | TreeEvent::StopOne { .. } | TreeEvent::ResolveOne { .. } | TreeEvent::Resolve { asked: true, .. });
        // Words that a request carried are answered when its reply is taken. A request that
        // failed for good did carry them, and the thread shows that it failed.
        let answered = answers_for(event, slot) && is_owed(tree, event);
        // What was refused for good would be refused again with the words that wait: they stay unread.
        let for_good = answered && matches!(event, TreeEvent::Failed { failure: Failure::Rejected, .. });
        // An agent's resolve ends a thread over reports and over words of agents, never over the person's.
        let resolved = matches!(event, TreeEvent::Resolve { asked: false, .. }) && !hears_person(tree, slot);
        let read = before.inbox == 0 && (before.carries == 0 || answered);
        assert!(!before.durable || own_stop || for_good || resolved || read, "only the person's own stop or resolve ends a thread over words that it has not read or that nobody answered, an agent's resolve over none of theirs, and a refusal for good over those that wait");
        assert!(!hears_person(tree, slot) || own_stop || for_good || read, "the person's words are never ended over by an agent");
        // What nobody has read at the end waits with the agent, unless the work was for it to read (`read`).
        // That is what came since its last request, and what a request carried that got no answer.
        let waited = if answered && matches!(event, TreeEvent::Reply { .. }) { u16::from(before.inbox) } else { unanswered(&before) };
        assert!(!seated(&after) || u16::from(after.inbox) == waited.min(u16::from(u8::MAX)), "what an agent has not read when its work ends waits for it");
    }
    // What waits for an agent that rests until the person's word: nothing lowers it but the turn that carries it.
    if rests_halted(&before) && seated(&after) {
        if at_work(after.phase) {
            assert!(after.inbox == 0 && after.carries == before.inbox.saturating_add(1), "what waited goes with the first request, and with it the words that woke the agent");
            let down = matches!(event, TreeEvent::Message { from, .. } if usize::from(from) == usize::from(before.parent));
            assert!(matches!(event, TreeEvent::Said { to } if to == before.id) || down, "only the person, or its starter's own words, set an agent going that they interrupted or whose model failed");
        } else {
            assert!(rests_halted(&after) && after.outcome == before.outcome && after.inbox >= before.inbox, "what waits for an agent that rests until the person's word is never dropped");
            assert!(after.inbox <= before.inbox.saturating_add(1), "one step brings one report");
        }
    }
    // The person's words are counted for a thread exactly while it is at work with them: from their writing to the end
    // of that work. A question on the way is not the end.
    let asked = after.phase == Phase::Resting && after.outcome == Outcome::Asked;
    assert!(!hears_person(next, slot) || at_work(after.phase) || asked, "the person's words are counted only for an agent at work with them, or that rests on a question about them");
    if hears_person(next, slot) && !hears_person(tree, slot) {
        let again = matches!(event, TreeEvent::Reopen { kept: Kept { heard: true, .. }, .. }) && !seated(&before);
        assert!(again || matches!(event, TreeEvent::Said { to } if to == after.id), "only the person's writing makes work theirs");
    }
    if hears_person(tree, slot) && seated(&after) && !hears_person(next, slot) {
        assert!(at_work(before.phase) && !at_work(after.phase) && !asked, "work that the person's words began stays theirs until it ends, also over a question");
    }
    if at_work(before.phase) && at_work(after.phase) && after.id == before.id && unanswered(&before) < u16::from(u8::MAX) {
        let replied = matches!(event, TreeEvent::Reply { .. }) && answers_for(event, slot) && is_owed(tree, event);
        let kept = if replied { u16::from(before.inbox) } else { unanswered(&before) };
        assert!(unanswered(&after) >= kept, "words that wait for an answer are never dropped while their agent works");
    }
    // Whoever is to hear how an agent's work ended does: at once if it waits, at its next step if
    // it is busy, and woken from rest unless the agent was stopped. Only the starter that stopped
    // it by its own tool is not told again.
    if at_work(before.phase) && !at_work(after.phase) && before.reports && slot != ROOT && !matches!(event, TreeEvent::StopAgent { .. }) {
        let parent = usize::from(before.parent);
        let (was, is) = (tree.agents[parent], next.agents[parent]);
        // An agent that was stopped because its starter's own turn ended is not reported to
        // the starter that ended it. Every other ending is, also the person's stop of a thread.
        let told = after.outcome != Outcome::Stopped || matches!(event, TreeEvent::StopOne { agent } | TreeEvent::ResolveOne { agent } if agent == before.id);
        if at_work(was.phase) && at_work(is.phase) && told {
            assert!(unanswered(&is) > unanswered(&was) || unanswered(&was) >= u16::from(u8::MAX), "a report reaches the agent that is to hear it");
        }
        let halted = was.phase == Phase::Resting && matches!(was.outcome, Outcome::Stopped | Outcome::Failed);
        if !at_work(was.phase) && after.outcome != Outcome::Stopped && !halted {
            assert!(is.phase == Phase::Calling && is.carries > 0 && (parent == ROOT || is.reports), "a report wakes a starter at rest, whose request carries it, and which then owes its own starter one");
        }
        if halted && !matches!(event, TreeEvent::Said { .. }) {
            // Unless it is resolved in the same step, with everything below it.
            let leaves = matches!(event, TreeEvent::Resolve { .. } | TreeEvent::ResolveOne { .. }) && !seated(&is);
            let waits = Agent { inbox: was.inbox.saturating_add(1), ..was };
            assert!(leaves || is == waits || (!told && is == was), "a report wakes nobody whom the person interrupted or whose model failed: it is counted, and waits unread for their word");
        }
    }
    // The model on the device goes round: whoever it answers next is the first in line after
    // the one it answered last, under a ticket of its own.
    let (last, turn) = (usize::from(tree.device), usize::from(next.device));
    if let TreeEvent::Reply { agent, .. } | TreeEvent::Failed { agent, .. } = event {
        if is_owed(tree, event) && usize::from(agent) == last && turn == last {
            assert!(slot == last || !asks_device(next, slot), "an agent that asks the model on the device again goes to the back of the line");
        }
    }
    if turn < MAXIMUM_AGENTS && turn != last {
        assert!(asks_device(next, turn) && next.agents[turn].ticket != tree.agents[turn].ticket, "the model on the device is asked under a new ticket");
        let first = if last < MAXIMUM_AGENTS { last + 1 } else { 0 };
        let passed = if first <= turn { slot >= first && slot < turn } else { slot >= first || slot < turn };
        assert!(!passed || !asks_device(next, slot), "the model on the device answers the next in line, going round");
    }
    if seated(&before) && seated(&after) && before.turn.verdict == Verdict::Unchecked && after.turn.verdict != Verdict::Unchecked {
        let own_check = matches!(event, TreeEvent::Checked { agent, .. } if usize::from(agent) == slot) && before.phase == Phase::Checking;
        assert!(own_check, "only an agent's own check clears a change");
    }
}

/// Whether the agent in this seat is at work with words of the person's.
fn hears_person(tree: &Board, slot: usize) -> bool {
    tree.heard & (1 << slot) != 0
}

/// Whether an agent rests because the person interrupted it or because its model failed.
fn rests_halted(agent: &Agent) -> bool {
    agent.phase == Phase::Resting && matches!(agent.outcome, Outcome::Stopped | Outcome::Failed)
}

/// The words and reports for an agent that no answer of its model was given to: those no
/// request has carried, and those its request carries.
fn unanswered(agent: &Agent) -> u16 {
    u16::from(agent.inbox) + u16::from(agent.carries)
}

/// Whether the event is a reply, or a failure, of the request of the agent in this seat.
fn answers_for(event: TreeEvent, slot: usize) -> bool {
    matches!(event, TreeEvent::Reply { agent, .. } | TreeEvent::Failed { agent, .. } if usize::from(agent) == slot)
}

/// Every answer the host owes, other than a model's, leaves less to do. Beside a model's answer
/// only what its tools ask for, and the person's word, leave more.
fn leaves_less(tree: &Board, event: TreeEvent, next: &Board, answer: Answer) {
    let (was, is) = (rank(tree), rank(next));
    if answers(event).is_some() {
        if is_owed(tree, event) {
            let model = matches!(event, TreeEvent::Reply { .. });
            assert!(answer == Answer::Accepted && (model || is < was), "every answer the host owes is taken, and leaves less to do unless a model gave it");
        } else {
            assert!(answer == Answer::Ignored && *next == *tree, "a stale answer changes nothing");
        }
    } else if !matches!(event, TreeEvent::Said { .. } | TreeEvent::Copied | TreeEvent::Resume { .. } | TreeEvent::Start { .. } | TreeEvent::Message { .. }) {
        assert!(is <= was, "nothing but the person's words, their word to go on and what a model asked for leaves more to do");
    }
}

/// Any tree that fits, one step with this event, and everything that holds of every step.
fn step(event: TreeEvent) -> (Rules, Board, Board, Answer) {
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    let (next, answer) = stepped(&rules, tree, event);
    every_step(&rules, &tree, event, &next, answer);
    (rules, tree, next, answer)
}

// ------------------------------------------------------------ topologies ----

/// Coordinator, leads, threads and workers: the four layers that may come later.
fn topology_four_layers() -> Topology {
    let lead = MAY_EVERYTHING & !MAY_STEER;
    let thread = lead & !MAY_ASK;
    Topology {
        roles: vec![
            RoleRule { layer: 0, starts: 0b0010, peers: false, durable: true, grants: MAY_EVERYTHING },
            RoleRule { layer: 1, starts: 0b1100, peers: true, durable: true, grants: lead },
            RoleRule { layer: 2, starts: 0b1000, peers: true, durable: true, grants: thread },
            RoleRule { layer: 3, starts: 0, peers: false, durable: false, grants: MAY_LOOK | MAY_READ | MAY_CHANGE },
        ],
        limits: Limits { at_once: 8 },
    }
}

/// The three topologies the app ships, and a fourth with four layers, say what they mean. The
/// three have the same roles in the same places, so a project can move between them.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn the_shipped_topologies_are_sound() {
    let (solo, flat, threaded) = (topology_solo(), topology_flat(), topology_threaded());
    assert!(topology_is_sound(&solo) && topology_is_sound(&flat) && topology_is_sound(&threaded), "the shipped topologies are sound");
    assert!(topology_is_sound(&topology_four_layers()), "a topology of four layers is a value, and sound");
    assert!(solo.roles.len() == flat.roles.len() && flat.roles.len() == threaded.roles.len());
    let index = usize::from(below(4));
    let (one, two, three) = (solo.roles[index], flat.roles[index], threaded.roles[index]);
    let same = one.layer == two.layer && one.durable == two.durable && one.grants == two.grants;
    assert!(same && two.layer == three.layer && two.durable == three.durable && two.grants == three.grants, "the shipped topologies share their roles");
    // A helper may do all that a worker may, but change the model.
    let (explores, works, all) = (threaded.roles[3].grants, threaded.roles[2].grants, threaded.roles[0].grants);
    assert!(works == explores | MAY_CHANGE && !permits(explores, MAY_CHANGE) && all == MAY_EVERYTHING, "a helper lacks the change of the model and nothing else that a worker has");
    // How deep a tree goes, by who starts whom: the assistant, the ones it starts, and the helpers of a thread.
    let (starter, started) = (1 + below(3), below(4));
    for topology in [&solo, &flat, &threaded] {
        let starts = |role: u8| topology.roles[usize::from(role)].starts;
        assert!(starts(starter) >> started & 1 == 0 || (starter == 1 && started == 3 && starts(started) == 0), "below the coordinator only a thread starts anybody, and only helpers, which start nobody");
        assert!(starts(0) >> 4 == 0 && starts(0) & 1 == 0, "the coordinator starts only roles that there are");
    }
    assert!(solo.roles[0].starts == 0 && flat.roles[0].starts == 0b1100 && threaded.roles[0].starts == 0b1010, "alone it starts nobody, in Workers workers and helpers, in Threads threads and helpers");
}

/// The coordinator of a team leaves the change of the model to the others, under any topology and in any tree, also ones that
/// do not fit. Nobody else is held back from what their role allows, whoever they can start.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn who_leads_never_changes_the_model() {
    let (rules, tree) = (any_rules(), any_board());
    let (by, ticket, needs): (u8, u32, u16) = (kani::any(), kani::any(), kani::any());
    if usize::from(by) < MAXIMUM_AGENTS {
        let agent = tree.agents[usize::from(by)];
        let role = usize::from(agent.role);
        let team = role == 0 && rules.roles[0].starts != 0;
        if team && needs & HANDED_ON != 0 {
            assert!(!tool_allowed(&rules, &tree, by, ticket, needs), "the coordinator of a team runs no tool that is for the others");
        }
        if team && permits(HANDED_ON, MAY_CHANGE) {
            assert!(write_target(&rules, &tree, by, ticket).is_none(), "the coordinator of a team changes no model");
        }
        if runs_tools(&tree, by, ticket) {
            assert!(tool_allowed(&rules, &tree, by, ticket, MAY_NOTE), "every agent has the project's memory, whatever its role");
            assert!(team && needs & HANDED_ON != 0 || tool_allowed(&rules, &tree, by, ticket, needs) == permits(agent.grants | MAY_NOTE, needs), "nobody else is refused a tool that they are allowed");
        }
        // What the host offers is what the machine lets it run.
        if role < rules.count && role < MAXIMUM_ROLES && agent.grants == rules.roles[role].grants && runs_tools(&tree, by, ticket) {
            assert!(tool_allowed(&rules, &tree, by, ticket, needs) == permits(uses(&rules, agent.role), needs), "an agent is offered exactly the tools it may run");
        }
    }
    let (solo, flat, threaded) = (topology_solo(), topology_flat(), topology_threaded());
    assert!(role_uses(&solo, 0) == MAY_EVERYTHING && !role_leads(&solo, 0), "a coordinator that is alone does everything itself");
    assert!(role_leads(&flat, 0) && role_leads(&threaded, 0), "the coordinator of a team leads");
    let other = 1 + below(3);
    for topology in [&solo, &flat, &threaded] {
        assert!(!role_leads(topology, other) && role_uses(topology, other) == topology.roles[usize::from(other)].grants | MAY_NOTE, "everybody else uses all they are allowed");
        assert!(permits(role_uses(topology, 0), MAY_LOOK | MAY_READ | MAY_NOTE | MAY_STEER | MAY_ASK), "the coordinator always reads and looks for itself");
    }
}

fn shipped(which: u8) -> Topology {
    match which {
        0 => topology_solo(),
        1 => topology_flat(),
        _ => topology_threaded(),
    }
}

/// Under any topology and in any tree, the machine lets an agent run every tool it is offered, and one that only explores is
/// offered none that changes anything. Whoever is offered the start of others can start somebody, and can also wait for them, write
/// to them, read them and end their work: a thread by resolving it, a worker or a helper by stopping it. No agent is
/// offered the stop of a thread. Whoever may wait has all of these but the start and the stop.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn every_tool_on_offer_can_be_run() {
    let (rules, tree, tool) = (any_rules(), any_board(), kani::any());
    let (by, ticket, sees, others): (u8, u32, bool, bool) = (kani::any(), kani::any(), kani::any(), kani::any());
    let role: u8 = kani::any();
    let offered = |tool| offers(&rules, role, sees, others, tool);
    if offered(tool) && runs_tools(&tree, by, ticket) {
        let agent = tree.agents[usize::from(by)];
        if agent.role == role && agent.grants == rules.roles[usize::from(role)].grants {
            assert!(tool_allowed(&rules, &tree, by, ticket, tool_needs(tool)), "the machine lets an agent run every tool it is offered");
            let seat = any_seat();
            let thread = tree.agents[seat];
            let is_its_own = usize::from(thread.parent) == usize::from(by) && thread.variant == thread.id && seat_of(&tree, thread.id) == Some(seat);
            if tool == ToolKind::ChooseVariant && seat != ROOT && is_its_own {
                assert!(adoption_target(&rules, &tree, by, ticket, thread.id) == Some(agent.variant), "whoever is offered the choice can take the variant of every thread it started");
            }
        }
    }
    if offered(tool) {
        let this = rules.roles[usize::from(role)];
        assert!(permits(this.grants, MAY_CHANGE) || !changes(tool), "one that only finds out is offered nothing that changes anything");
        assert!(tool != ToolKind::StartAgent || this.starts != 0, "only one that may start somebody is offered it");
    }
    assert!(usize::from(role) >= rules.count || role as usize >= MAXIMUM_ROLES || offered(ToolKind::ReadMemory), "every agent reads the memory");
    if rules_are_sound(&rules) {
        let reach = offered(ToolKind::ResolveThread) && offered(ToolKind::RenameAgent);
        if usize::from(role) < rules.count && role < MAXIMUM_ROLES as u8 {
            let this = rules.roles[usize::from(role)];
            if this.starts != 0 {
                assert!(offered(ToolKind::StartAgent) && offered(ToolKind::Wait) && reach, "whoever starts others can wait for them and resolve them");
            }
            // The work of each one it may start has a tool that ends it: a thread is resolved, the others are stopped.
            let started: u8 = kani::any();
            if usize::from(started) < rules.count && started < MAXIMUM_ROLES as u8 && this.starts >> started & 1 == 1 {
                let ends = if rules.roles[usize::from(started)].durable { ToolKind::ResolveThread } else { ToolKind::StopAgent };
                assert!(offered(ends), "whoever starts somebody has the tool that ends their work");
            }
            assert!(offered(ToolKind::StopAgent) == starts_others(&rules, this), "only one that starts a worker or a helper is offered the stop");
        }
        assert!(!offered(ToolKind::Wait) || reach, "nobody can wait for somebody they cannot resolve");
    }
}

/// Whether a tool leaves something other than it was: the model, the project, the app or the memory.
fn changes(tool: ToolKind) -> bool {
    use ToolKind::*;
    let model = matches!(tool, WriteModel | WriteExactModel | WriteAssembly | EditModel | SetParameters | ConnectPins | PlaceBeside | ChangeThing | AssignParts | History | Undo | WriteFeatures | ChooseVariant);
    model || matches!(tool, WriteMemory | CreateProject | OpenProject | RenameProject | PinProject | Show | SetAppearance | SetChoices | SetInstructions | WriteReport | ShareReport | Bench)
}

/// Who has which tool in the teams the app ships, tool by tool. Everybody has every tool, and each one that is missing is
/// missing for one of the reasons listed here. So no work is left without a hand to do it, and a thread or a worker can
/// finish by itself, whether or not there is a place for a helper.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn who_has_which_tool() {
    let (which, tool, sees, others): (u8, ToolKind, bool, bool) = (below(3), kani::any(), kani::any(), kani::any());
    let topology = shipped(which);
    let rules = Rules::of(&topology).unwrap();
    use ToolKind::*;
    let role = below(4);
    let has = offers(&rules, role, sees, others, tool);
    let starts = rules.roles[usize::from(role)].starts != 0;
    let model = matches!(tool, WriteModel | WriteExactModel | WriteAssembly | EditModel | SetParameters | ConnectPins | PlaceBeside | ChangeThing | AssignParts | History | Undo);
    let reaching = matches!(tool, MessageAgent | ListAgents | ReadAgent | Wait | ResolveThread | RenameAgent | AnswerQuestion | PassQuestion);
    // No agent stops a thread. Only one that starts workers or helpers has somebody to stop.
    let stops = tool == StopAgent && !starts_others(&rules, rules.roles[usize::from(role)]);
    // Only one the person can write to hears that they want another model.
    let switches = tool == SwitchModel && role >= 2;
    // The shape of the tree: who starts whom, and whom they can reach.
    let shape = (tool == StartAgent && !starts) || (reaching && !(role < 2 && (starts || others)));
    // The work is done where the person can follow it.
    let handed_on = role == 0 && which != 0 && model && permits(HANDED_ON, MAY_CHANGE);
    // A helper explores and reports.
    let explores = role == 3 && changes(tool);
    // One of them holds the project and hears whether others may see it and whether a board may move, and one that can be written to speaks with the
    // person.
    let person = (role != 0 && matches!(tool, CreateProject | OpenProject | ShareReport | Bench)) || (role >= 2 && tool == AskPerson);
    // Only threads have a variant of their own, and only the coordinator starts threads.
    let chooses = tool == ChooseVariant && !(role == 0 && (which == 2 || others));
    // The model that answers, and where the app has a place for a list.
    let host = tool == WriteFeatures || (tool == LookAtModel && !sees) || (tool == SetTasks && role == 0);
    // One that is alone goes through the history. Beside others each takes back its own.
    let is_alone = role == 0 && !starts && !others;
    let back = (tool == History && !is_alone) || (tool == Undo && is_alone);
    assert!(has == !(shape || handed_on || explores || person || chooses || host || back || stops || switches), "nobody lacks a tool but for one of these reasons");
    // The coordinator and every thread can change a model when the person asks, and no worker or helper can.
    assert!(tool != SwitchModel || has == (role < 2));
    // Whoever is offered the tool to stop has a role to start that the machine lets it stop.
    assert!(tool != StopAgent || !has || starts);
    // What it takes to finish a piece of work alone.
    if matches!(tool, ReadModel | MeasureModel | CheckClaims | TryModel | CheckModel | AskModel | RunChecks | LookUpLibrary | FindPart | LookUpPart) || (model && !back && (role == 1 || role == 2 || (role == 0 && which == 0))) {
        assert!(has, "whoever does the work can read, change, measure, ask, try and take back without anybody else");
    }
}

/// Nobody waits for ever. An agent waits in one of two ways: it rests until one it started reports, or its tool waits for a
/// free place. Whatever tree fits, and whoever is in the queue for a place, one of two things is true. The host owes an
/// answer to somebody who is in no queue, so somebody goes on. Or whoever is in the queue is told that no place comes, and
/// goes on themselves. An agent that rests has somebody at work in a layer below, and the last layer cannot rest, so the
/// first kind of waiting never forms a ring.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn nobody_waits_for_ever() {
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    kani::assume(tree.phase == RunPhase::Running);
    let queue: u16 = kani::any();
    let (mut moves, mut queued, mut rests, mut below_it) = (false, false, false, false);
    let slot = any_seat();
    let mut other = 0;
    while other < MAXIMUM_AGENTS {
        let agent = tree.agents[other];
        let is_queued = queue >> other & 1 == 1;
        // Only a tool that runs can wait for a place.
        kani::assume(!is_queued || agent.phase == Phase::Tools);
        let answered = owed(&tree, other) != Owed::Nothing;
        moves |= answered && !is_queued;
        queued |= answered && is_queued;
        if other == slot {
            rests = agent.phase == Phase::Waiting;
        }
        below_it |= at_work(agent.phase) && usize::from(agent.parent) == slot && other != slot && agent.layer > tree.agents[slot].layer;
        other += 1;
    }
    let comes = place_comes(&tree, queue);
    assert!(comes == moves, "a place is waited for only while somebody outside the queue goes on");
    assert!(moves || (queued && !comes), "somebody goes on, or the queue is told that no place comes");
    assert!(!rests || (below_it && tree.agents[slot].layer + 1 < MAXIMUM_LAYERS), "one that rests waits for somebody at work in a layer below");
}

/// A project of an app from before a worker and a helper took the places of three roles goes on where it was: its tree
/// fits the new roles, and nobody loses their place, their number or what they were doing.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn an_older_project_is_carried_over() {
    let which = below(3);
    let mut old = shipped(which);
    // The five roles there were: a builder, a reader and an inspector.
    let leaf = |grants| RoleRule { layer: 2, starts: 0, peers: false, durable: false, grants };
    old.roles[0].starts = [0, 0b11100, 0b11110][usize::from(which)];
    old.roles[1].starts = 0b11100;
    old.roles[2] = leaf(MAY_LOOK | MAY_READ | MAY_NOTE | MAY_CHANGE);
    old.roles[3] = leaf(MAY_LOOK | MAY_READ | MAY_NOTE);
    old.roles.push(leaf(MAY_LOOK));
    let new = topology_carried(&old);
    assert!(new == shipped(which), "the older roles are carried over to those of the same team");
    let board = any_board();
    let tree = board.tree();
    kani::assume(tree_fits(&old, &tree));
    let carried = Board::of(&tree_carried(&old, tree)).unwrap();
    assert!(tree_fits(&new, &carried.tree()), "a tree that is carried over fits the new roles");
    let slot = any_seat();
    let (was, is) = (board.agents[slot], carried.agents[slot]);
    assert!(is == Agent { role: is.role, grants: is.grants, ..was } && is.role == was.role.min(3), "nobody loses their place, their number or what they were doing");
    assert!(topology_carried(&new) == new && Board::of(&tree_carried(&new, carried.tree())) == Some(carried), "what is new already stays as it is");
}

/// The coordinator of a team always thinks the least it can, whatever anybody chose. So do the helpers it starts itself
/// beside threads. Everyone else gets what was asked for it, or the usual.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn how_hard_an_agent_thinks() {
    let (asked, usual): (Option<u8>, u8) = (kani::any(), kani::any());
    let (starter, worker) = (below(2), 2 + below(2));
    let wanted = asked.unwrap_or(usual);
    let (solo, flat, threaded) = (topology_solo(), topology_flat(), topology_threaded());
    assert!(effort_level(&flat, 0, 0, asked, usual) == 0 && effort_level(&threaded, 0, 0, asked, usual) == 0, "the coordinator of a team thinks the least it can");
    assert!(effort_level(&solo, 0, 0, asked, usual) == usual, "a coordinator that is alone thinks as hard as the person chose");
    assert!(effort_level(&threaded, 0, worker, asked, usual) == 0, "beside threads, the coordinator's own helpers think the least they can");
    assert!(effort_level(&threaded, 1, worker, asked, usual) == wanted && effort_level(&threaded, 0, 1, asked, usual) == wanted, "a thread and its workers think as hard as was asked for them");
    assert!(effort_level(&flat, starter, worker, asked, usual) == wanted, "without threads, a worker thinks as hard as was asked for it");
    let rules = any_rules();
    let any = effort_of(&rules, kani::any(), kani::any(), asked, usual);
    assert!(any == 0 || any == wanted || any == usual, "nobody thinks harder than was asked for it or is usual");
}

/// In a sound topology, starting leads to a greater layer, only a thread starts agents, and no
/// role is allowed more than a role that may start it, however long the chain.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_sound_topology_hands_nothing_down_that_it_lacks() {
    let rules = any_rules();
    kani::assume(rules_are_sound(&rules));
    let (first, second, third) = (below(MAXIMUM_ROLES as u8), below(MAXIMUM_ROLES as u8), below(MAXIMUM_ROLES as u8));
    kani::assume(usize::from(first) < rules.count);
    assert!(rules.roles[0].grants == MAY_EVERYTHING && rules.roles[0].layer == 0, "in a sound topology the coordinator has full access");
    // A new tree is as every sound topology says, so the app never refuses its own beginning.
    assert!(board_fits(&rules, &board_initial()) && slot_agrees(&rules, &board_initial(), any_seat()), "a new tree is as every sound topology says");
    let starter = rules.roles[usize::from(first)];
    if starter.starts >> second & 1 == 1 {
        assert!(usize::from(second) < rules.count);
        let started = rules.roles[usize::from(second)];
        assert!(started.layer > starter.layer && started.layer < MAXIMUM_LAYERS && starter.durable, "a sound topology starts downwards, from threads");
        assert!(permits(starter.grants, started.grants) && permits(starter.grants, MAY_START), "a sound topology hands down nothing it lacks");
        assert!(!permits(started.grants, MAY_ASK) || started.durable, "in a sound topology only a thread may ask the person");
        if started.starts >> third & 1 == 1 {
            let last = rules.roles[usize::from(third)];
            assert!(permits(starter.grants, last.grants) && last.layer > starter.layer + 1, "a sound topology hands down nothing it lacks, however long the chain");
        }
    }
}

// ------------------------------------------------------------- invariant ----

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_new_tree_fits_every_sound_topology() {
    let rules = sound_rules();
    assert!(board_fits(&rules, &board_initial()), "a new tree fits");
}

/// Any tree and any topology at all, also ones that do not fit: the step returns, without a
/// panic, an overflow or a read outside the seats. So do the questions the host asks.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn the_machine_never_fails() {
    let rules = any_rules();
    let tree = any_board();
    let _ = board_fits(&rules, &tree);
    let _ = slot_agrees(&rules, &tree, kani::any());
    let _ = owed(&tree, kani::any());
    let _ = tool_allowed(&rules, &tree, kani::any(), kani::any(), kani::any());
    let _ = adoption_target(&rules, &tree, kani::any(), kani::any(), kani::any());
    let _ = stepped(&rules, tree, any_event());
}

/// A tree in which nobody is at work fits every topology with sound limits. So the topology of
/// a project can change between requests and nothing has to be thrown away for the machine's sake.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn an_idle_tree_fits_every_topology() {
    let (rules, other) = (sound_rules(), sound_rules());
    let tree = fitting_board(&rules);
    kani::assume(tree.phase == RunPhase::Idle);
    assert!(run_fits(other.limits, &tree), "an idle tree fits every topology");
}

// ------------------------------------------------- what fitting tells us ----

/// What is true of every tree that fits, without a step.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn what_every_fitting_tree_is_like() {
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    let slot = any_seat();
    let agent = tree.agents[slot];

    // While a tree runs, the host owes at least one agent an answer. Whoever waits has someone
    // at work below, and whoever is in line for the model on the device has one ahead who is
    // owed its reply.
    let (mut somebody, mut answering) = (false, 0u8);
    let mut other = 0;
    while other < MAXIMUM_AGENTS {
        somebody |= owed(&tree, other) != Owed::Nothing;
        answering += u8::from(tree.agents[other].local && owed(&tree, other) == Owed::Reply);
        other += 1;
    }
    assert!(tree.phase != RunPhase::Running || somebody, "a running tree always owes someone");
    assert!(tree.phase != RunPhase::Running || tree.why == 0, "a tree runs only while nothing says to pause");
    assert!(tree.phase != RunPhase::Paused || tree.why != 0, "a paused tree says why");
    assert!(!tree.agents[ROOT].reports, "the coordinator reports to nobody");
    if tree.confined {
        assert!(!seated(&agent) || agent.local, "what the person keeps on the device has no agent that asks a model elsewhere");
        assert!(owed(&tree, slot) != Owed::Reply || agent.local, "while the person keeps a project on the device, no request goes to a model elsewhere");
    }
    assert!(answering <= 1, "the model on the device answers one agent at a time");
    if tree.phase == RunPhase::Running && agent.phase == Phase::Calling && agent.local {
        assert!(answering == 1, "whoever is in line for the model on the device has one ahead who is owed its reply");
    }

    // An agent waits only for one it started, which is at work, will report and lies in a layer
    // below: the agents that wait never form a ring. A model is measured when no worker of its
    // agent can still change it, and a worker at work has its starter at work to hear it.
    let (mut reporter, mut worker) = (false, false);
    let mut other = 1;
    while other < MAXIMUM_AGENTS {
        let child = tree.agents[other];
        if other != slot && usize::from(child.parent) == slot && at_work(child.phase) {
            reporter |= child.reports && child.layer > agent.layer;
            worker |= !child.durable;
        }
        other += 1;
    }
    assert!(agent.phase != Phase::Waiting || reporter, "waiting goes down the tree, to an agent at work that will report");
    assert!(agent.phase != Phase::Checking || !worker, "a model is measured when no worker of its agent is at work");
    if slot != ROOT && seated(&agent) {
        let (parent, above) = (tree.agents[usize::from(agent.parent)], tree.agents[usize::from(agent.above)]);
        assert!(agent.durable || (at_work(agent.phase) && at_work(parent.phase)), "a worker is at work, and so is its starter");
        assert!(seated(&parent) && seated(&above) && parent.durable, "every agent has its starter, a thread, in its seat");
        // No agent is allowed anything that the agents above it lack: whatever tool it may run,
        // they may run too, so nothing is gained by having another agent do it.
        let needs: u16 = kani::any();
        let also = permits(parent.grants, needs) && permits(above.grants, needs) && permits(tree.agents[ROOT].grants, needs);
        assert!(!permits(agent.grants, needs) || also, "no agent is allowed more than those above it");
    }
    assert!(!(seated(&agent) && agent.phase == Phase::Resting) || (agent.durable && owed(&tree, slot) == Owed::Nothing), "a thread at rest uses nothing");
    if seated(&agent) && agent.phase == Phase::Resting {
        assert!(!agent.reports || agent.outcome == Outcome::Asked, "a thread at rest owes a report only if it rests on a question");
        assert!(agent.inbox == 0 || rests_halted(&agent), "nothing waits unread for an agent at rest, unless it rests until the person's word");
    }
    assert!(!seated(&agent) || slot == ROOT || agent.durable || agent.variant != agent.id, "only a thread has a variant of its own");

    // A tool is allowed only to an agent whose tools are running and whose role covers it. A
    // change goes only to the agent's own copy. What the person sees is changed only by agents
    // that work on it all the way up to the coordinator. A variant is chosen only by the agent
    // that started its owner, into its own copy, if it may choose.
    let (by, ticket, wanted, from): (u8, u32, u16, u32) = (below(SEATS), kani::any(), kani::any(), kani::any());
    let caller = tree.agents[usize::from(by)];
    if tool_allowed(&rules, &tree, by, ticket, wanted) {
        assert!(runs_tools(&tree, by, ticket) && wanted & !(caller.grants | MAY_NOTE) == 0, "a tool is run only by an agent whose role covers it, but for the memory, which is everybody's");
    }
    if let Some(copy) = write_target(&rules, &tree, by, ticket) {
        assert!(runs_tools(&tree, by, ticket) && permits(caller.grants, MAY_CHANGE) && copy == caller.variant, "a change goes only to the agent's own copy");
        let (parent, above) = (tree.agents[usize::from(caller.parent)], tree.agents[usize::from(caller.above)]);
        if copy == 0 {
            assert!(parent.variant == 0 && above.variant == 0, "what the person sees is changed only by agents that work on it all the way up");
        } else {
            let owned = copy == caller.id || copy == parent.id || copy == above.id;
            assert!(usize::from(by) != ROOT && owned && seat_of(&tree, copy).is_some(), "a variant belongs to the agent that changes it or to one above it");
        }
    }
    if let Some(copy) = adoption_target(&rules, &tree, by, ticket, from) {
        let owner = tree.agents[seat_of(&tree, from).unwrap()];
        assert!(permits(caller.grants, MAY_CHOOSE | MAY_CHANGE) && owner.parent == by && owner.variant == from, "a variant is chosen only by the agent that started its owner");
        assert!(from != 0 && copy == caller.variant && copy != from && runs_tools(&tree, by, ticket), "a chosen variant goes into the chooser's own copy");
    }
}

// --------------------------------------------------- answers the host owes ----

/// A model answered.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_reply() {
    let event = TreeEvent::Reply { agent: kani::any(), ticket: kani::any(), ending: any_ending() };
    let (rules, tree, next, _) = step(event);
    if let TreeEvent::Reply { agent, ending, .. } = event {
        if is_owed(&tree, event) {
            let (before, after) = (tree.agents[usize::from(agent)], next.agents[usize::from(agent)]);
            assert!(after.retries == 0, "a request that follows an answer is sent afresh");
            // How the turn goes on is what the rules of one turn say, and how the work ends is
            // what the answer said.
            match ending {
                Ending::Refused => assert!(at_work(after.phase) || after.outcome == Outcome::Declined, "an agent whose model declined ends as declined"),
                Ending::Tools | Ending::CutOff => {
                    let counted = if ending == Ending::CutOff { turn_tool_result(before.turn, true, false) } else { before.turn };
                    let step = turn_step(counted, true, false);
                    assert!(after.phase != Phase::Tools || after.turn == step.next, "every answer that runs tools goes by the rules of the turn, and one that was cut off counts as a failure");
                    let stuck = counted.failures >= MAXIMUM_FAILURES_IN_A_ROW || usize::from(before.role) >= rules.count;
                    assert!(stuck || after.phase == Phase::Tools, "an agent that is not failing goes on for as long as its model finds something to do");
                    assert!(at_work(after.phase) || after.outcome == Outcome::GaveUp, "an agent that fails again and again gives up");
                }
                Ending::Done => {
                    let step = turn_step(before.turn, false, false);
                    assert!(after.phase != Phase::Tools, "an answer that asks for no tool runs none");
                    if !at_work(after.phase) {
                        let ends = match step.decision {
                            TurnDecision::Finish => Outcome::Done,
                            TurnDecision::FinishFlawed => Outcome::Flawed,
                            _ => Outcome::GaveUp,
                        };
                        assert!(after.outcome == ends, "an agent's work ends as the rules of its turn say");
                    }
                }
            }
            // What its request carried is answered. If it asks again at once, the new request
            // carries what arrived meanwhile and nothing else.
            let carried = if after.phase == Phase::Calling { before.inbox } else { 0 };
            assert!(after.carries == carried, "an answer is given to everything its request carried");
            assert!(after.phase != Phase::Tools || usize::from(after.role) < rules.count, "a role the topology does not know runs no tool");
        }
    }
}

/// The coordinator's model did not answer. This and the next four proofs share out every failure between them, because
/// one proof of all of them takes more than an hour.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_failure_of_the_coordinator() {
    let event = TreeEvent::Failed { agent: ROOT as u8, ticket: kani::any(), failure: any_failure() };
    let (_, tree, next, _) = step(event);
    if is_owed(&tree, event) {
        fails_as_it_says(&tree, event, &next);
    }
}

/// A failure of any other agent, or of a seat that there is not, that the host does not owe.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_stale_failure() {
    let event = failure_of_another(any_failure());
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    kani::assume(!is_owed(&tree, event));
    let (next, answer) = stepped(&rules, tree, event);
    // A step that changes nothing keeps all that held, and that is the whole of what `every_step` asks of it.
    assert!(answer == Answer::Ignored && next == tree, "a stale answer changes nothing");
}

/// The model of any other agent did not answer.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_failure_that_may_pass() {
    let (rules, tree, event, next, answer) = owed_failure(Failure::Transient);
    still_fits(&rules, &tree, &next, answer);
    keeps_its_word(&rules, &tree, event, &next, answer);
    fails_as_it_says(&tree, event, &next);
}

/// The request of any other agent was turned down.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_failure_that_stays() {
    let (rules, tree, event, next, answer) = owed_failure(Failure::Rejected);
    still_fits(&rules, &tree, &next, answer);
    keeps_its_word(&rules, &tree, event, &next, answer);
    fails_as_it_says(&tree, event, &next);
}

/// A failure of any other agent leaves less to do, as `leaves_less` asks. [`rank`] is a sum over the seats. The agent and
/// its starter together weigh less than before, and no other seat weighs more, so the sum is less. Adding up the eight
/// seats here instead is what took the hour.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_failure_leaves_less() {
    let (_, tree, event, next, answer) = owed_failure(any_failure());
    let TreeEvent::Failed { agent, .. } = event else { unreachable!() };
    let agent = usize::from(agent);
    let parent = usize::from(tree.agents[agent].parent);
    let both = |board: &Board| weight(&board.agents[agent]) + weight(&board.agents[parent]) + u32::from(board.phase == RunPhase::Running);
    assert!(answer == Answer::Accepted && parent != agent && tree.phase == RunPhase::Running, "a failure that the host owes is taken");
    assert!(next.phase == RunPhase::Idle || both(&next) < both(&tree), "an agent that fails and its starter have less to do together");
    let other = any_seat();
    assert!(other == agent || other == parent || weight(&next.agents[other]) <= weight(&tree.agents[other]), "a failure gives nobody else more to do");
}

fn failure_of_another(failure: Failure) -> TreeEvent {
    let agent = kani::any();
    kani::assume(usize::from(agent) != ROOT);
    TreeEvent::Failed { agent, ticket: kani::any(), failure }
}

/// Any tree that fits, and one step with a failure that the host owes it.
fn owed_failure(failure: Failure) -> (Rules, Board, TreeEvent, Board, Answer) {
    let event = failure_of_another(failure);
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    kani::assume(is_owed(&tree, event));
    let (next, answer) = stepped(&rules, tree, event);
    (rules, tree, event, next, answer)
}

fn fails_as_it_says(tree: &Board, event: TreeEvent, next: &Board) {
    let TreeEvent::Failed { agent, failure, .. } = event else { unreachable!() };
    let (before, after) = (tree.agents[usize::from(agent)], next.agents[usize::from(agent)]);
    if failure == Failure::Transient && before.retries < MAXIMUM_RETRIES {
        assert!(after.retries == before.retries + 1 && after.ticket != before.ticket, "a model that did not answer is asked again, a limited number of times");
        assert!(next.phase == RunPhase::Running && after.phase == Phase::Backoff, "a model that did not answer is asked again after a wait");
    } else if failure == Failure::Transient && before.durable && before.inbox > 0 {
        let anew = after.phase == Phase::Calling && after.ticket != before.ticket && after.inbox == 0 && after.carries > 0 && after.retries == 0;
        assert!(anew, "a thread whose request failed over words it has not read sends a new one that carries them");
    } else {
        // Also over words that wait: what was refused for good is not asked again at once for each of them.
        assert!(!at_work(after.phase) && after.outcome == Outcome::Failed, "an agent whose model does not answer, or refuses for good, gives up");
    }
    // A model that fails stops no thread: no reason to pause comes of it, also when it is the coordinator's.
    assert!(next.why & !tree.why == 0, "a failure pauses nobody");
    let other = any_seat();
    let (was, is) = (tree.agents[other], next.agents[other]);
    if other != usize::from(agent) && was.durable && at_work(was.phase) {
        assert!(at_work(is.phase), "a thread goes on when the model of another agent fails");
    }
    // A worker or a helper is part of its starter's turn. It goes on unless that turn ended, and then it is cut off:
    // its seat says so, and its session is shown as interrupted, never as done with.
    if other != usize::from(agent) && !was.durable && at_work(was.phase) {
        // The starter's work ended unless it asks its model again: for the same, or for words that waited.
        let cut = usize::from(was.parent) == usize::from(agent) && !at_work(after.phase);
        assert!(at_work(is.phase) != cut, "a worker goes on when a model fails, unless it was its starter's and the starter's work ended");
        assert!(!cut || (is.phase == Phase::Free && is.outcome == Outcome::Stopped), "a worker that is cut off says that it was stopped");
    }
}

/// The wait before asking again is over.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_timer() {
    step(TreeEvent::TimerFired { agent: kani::any(), ticket: kani::any() });
}

/// All tools of an answer finished.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn finished_tools() {
    let (agent, wait) = (kani::any(), kani::any());
    let event = TreeEvent::ToolsDone { agent, ticket: kani::any(), wait };
    let (_, tree, next, _) = step(event);
    if is_owed(&tree, event) {
        let slot = usize::from(agent);
        let rests = wait && tree.agents[slot].inbox == 0 && has_reporting_child(&tree, slot);
        let expected = if rests { Phase::Waiting } else { Phase::Calling };
        assert!(next.agents[slot].phase == expected, "an agent that wishes to wait does while there is somebody to wait for and nothing to read, and any other asks its model again");
        // The host lets an agent wait exactly when this gives it something new to read, now or later.
        let reads = next.agents[slot].phase == Phase::Waiting || tree.agents[slot].inbox > 0;
        assert!(!wait || wait_ends(&tree, slot) == reads, "an agent is told to go on by itself exactly when nothing will arrive for it");
    }
}

/// The check of a model ended.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_check() {
    let (agent, verdict) = (kani::any(), any_verdict());
    let event = TreeEvent::Checked { agent, ticket: kani::any(), verdict };
    let (_, tree, next, _) = step(event);
    if is_owed(&tree, event) {
        let (before, after) = (tree.agents[usize::from(agent)], next.agents[usize::from(agent)]);
        let step = turn_checked(before.turn, verdict, false);
        assert!(after.turn == step.next, "what a check found is what the agent knows of its model");
        if step.decision == TurnDecision::Repair {
            assert!(after.phase == Phase::Calling && after.turn.told, "a model whose work has a fault is told and asked again");
        }
        if !at_work(after.phase) {
            let ends = match step.decision {
                TurnDecision::Finish => Outcome::Done,
                TurnDecision::FinishFlawed => Outcome::Flawed,
                _ => Outcome::GaveUp,
            };
            assert!(after.outcome == ends, "after its check an agent's work ends as the rules of its turn say");
        }
    }
}

// ------------------------------------------------------ what tools ask for ----

/// A change leaves its copy unmeasured for every agent that works on that copy and may change
/// it: its maker, an agent beside it, the agents above them and the thread whose variant it
/// is. A check of any of them that is in flight is asked for again. Every other agent's
/// measurement is left alone. `maker` is the seat of the agent whose tool made the change.
fn reaches(tree: &Board, next: &Board, copy: u32, maker: Option<usize>) {
    let other = any_seat();
    let (before, after) = (tree.agents[other], next.agents[other]);
    if seated(&before) && before.variant == copy && permits(before.grants, MAY_CHANGE) {
        assert!(after.turn.verdict == Verdict::Unchecked, "a change leaves its copy unmeasured for every agent that works on it and may change it");
        assert!(before.phase != Phase::Checking || after.ticket != before.ticket, "a check in flight does not clear a later change");
    } else if maker != Some(other) {
        assert!(after.turn == before.turn && after.ticket == before.ticket, "a change to one copy leaves every other agent's measurement alone");
    }
    assert!(at_work(after.phase) == at_work(before.phase), "a change stops and starts nobody");
}

/// One tool finished. A change it made is unmeasured for its maker and for everyone who answers
/// for the copy. A result that comes late changes nothing: the host reports a change that
/// landed by its copy.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_tool_result() {
    let (agent, ticket, changed): (u8, u32, bool) = (kani::any(), kani::any(), kani::any());
    let event = TreeEvent::ToolResult { agent, ticket, failed: kani::any(), changed };
    let (_, tree, next, answer) = step(event);
    let slot = usize::from(agent);
    if runs_tools(&tree, agent, ticket) {
        assert!(answer == Answer::Accepted, "the result of a tool that is running is taken");
        let failed = matches!(event, TreeEvent::ToolResult { failed: true, .. });
        assert!(next.agents[slot].turn == turn_tool_result(tree.agents[slot].turn, failed, changed), "every result of a tool is counted in its agent's turn");
        if changed {
            let copy = tree.agents[slot].variant;
            assert!(next.agents[slot].turn.verdict == Verdict::Unchecked, "a change is unmeasured for its maker");
            reaches(&tree, &next, copy, Some(slot));
            let owner = seat_of(&tree, copy);
            assert!(owner.is_some(), "every copy belongs to an agent in its seat");
            assert!((copy == 0) == (owner == Some(ROOT)), "the coordinator answers for what the person sees, and for nothing else");
        }
    } else {
        assert!(answer == Answer::Ignored && next == tree, "the result of a tool that is no longer running changes nothing");
    }
}

/// A change landed that no tool result told of: the person's own, or one whose agent was stopped
/// or paused before its result came. It is unmeasured for everyone who answers for the copy, in
/// every state of the tree.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_change_that_landed() {
    let copy: u32 = kani::any();
    let (_, tree, next, _) = step(TreeEvent::Landed { copy });
    reaches(&tree, &next, copy, None);
    assert!(next.phase == tree.phase && next.why == tree.why, "a change that landed pauses nothing and starts nothing");
}

/// An agent is started only by an agent whose tools are running, whose role may start its role
/// and may manage agents. It sits a layer or more below a thread, with a number nobody had, and
/// is allowed nothing its starter lacks. This holds for any topology, also one that
/// `topology_is_sound` would refuse.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_start() {
    let (by, ticket, role, own): (u8, u32, u8, bool) = (kani::any(), kani::any(), kani::any(), kani::any());
    let (rules, tree, next, answer) = step(TreeEvent::Start { by, ticket, role, own, local: kani::any() });
    if let Answer::Started { agent, id } = answer {
        let (starter, started) = (tree.agents[usize::from(by)], next.agents[usize::from(agent)]);
        assert!(usize::from(agent) != ROOT && !seated(&tree.agents[usize::from(agent)]), "a new agent takes a free seat");
        assert!(runs_tools(&tree, by, ticket) && permits(starter.grants, MAY_START), "only an agent that may manage agents starts one");
        let known = usize::from(starter.role) < rules.count && usize::from(role) < rules.count;
        assert!(known && rules.roles[usize::from(starter.role)].starts >> role & 1 == 1, "only the topology decides who starts whom");
        assert!(started.phase == Phase::Calling && started.parent == by && started.role == role && started.reports, "a started agent is at work and will report");
        assert!(started.layer > starter.layer && starter.durable && permits(starter.grants, started.grants), "a started agent sits below a thread and is allowed nothing its starter lacks");
        assert!(slot_agrees(&rules, &next, usize::from(agent)), "a started agent is as its role says");
        assert!(started.id == id && id == tree.births && next.births == id + 1 && seat_of(&tree, id).is_none(), "a new agent gets a number nobody had");
        assert!(started.variant == if own { id } else { starter.variant }, "a new agent changes its own variant or its starter's copy");
        assert!(!own || started.durable, "only a thread is given a variant of its own");
        assert!(working(&tree) < rules.limits.at_once, "starting keeps within the limits");
    } else {
        assert!(matches!(answer, Answer::Refused { .. }), "a start is answered");
    }
    if runs_tools(&tree, by, ticket) {
        let role_of = |role: u8| if usize::from(role) < rules.count && usize::from(role) < MAXIMUM_ROLES { Some(rules.roles[usize::from(role)]) } else { None };
        let starter = tree.agents[usize::from(by)];
        let mut room = false;
        let mut slot = 1;
        while slot < MAXIMUM_AGENTS {
            room |= !seated(&tree.agents[slot]);
            slot += 1;
        }
        let expected = match (role_of(starter.role), role_of(role)) {
            (Some(own_rule), Some(wanted)) => {
                let may = permits(starter.grants, MAY_START) && own_rule.starts >> role & 1 == 1;
                let below = starter.durable && wanted.layer > starter.layer && wanted.layer < MAXIMUM_LAYERS && permits(starter.grants, wanted.grants);
                let within = working(&tree) < rules.limits.at_once;
                may && below && within && room && (!own || wanted.durable) && tree.births < u32::MAX
            }
            _ => false,
        };
        assert!(matches!(answer, Answer::Started { .. }) == expected, "a start is refused only for a reason that holds");
    }
    if usize::from(by) < MAXIMUM_AGENTS && !permits(tree.agents[usize::from(by)].grants, MAY_START) {
        assert!(matches!(answer, Answer::Refused { .. }), "a tool without its permission is refused");
    }
}

/// A message that was taken is with the agent it names and with no other: unread in its inbox,
/// or it has just been woken to read it. It goes up, down or to a peer, from an agent that may
/// write, and an agent whose starter wrote to it will report. A message to an agent that has
/// left its seat, or never was, is answered with that: the next one in its seat does not get it.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_message() {
    let (from, ticket, to): (u8, u32, u32) = (kani::any(), kani::any(), kani::any());
    let (rules, tree, next, answer) = step(TreeEvent::Message { from, ticket, to });
    let sender = usize::from(from);
    if matches!(answer, Answer::Delivered | Answer::Woke) {
        let receiver = seat_of(&tree, to).unwrap();
        let (this, before, after) = (tree.agents[sender], tree.agents[receiver], next.agents[receiver]);
        assert!(runs_tools(&tree, from, ticket) && permits(this.grants, MAY_MESSAGE), "only an agent that may write to others does");
        let up = usize::from(this.parent) == receiver && sender != ROOT;
        let down = usize::from(before.parent) == sender && receiver != ROOT;
        // Words from below or beside wake nobody whom the person interrupted or whose model failed. They wait unread
        // until the person writes there.
        let kept = !down && rests_halted(&before);
        assert!(after.id == to && (at_work(after.phase) || kept), "a taken message is with the agent it names, which is at work unless it was interrupted or failed");
        assert!((answer == Answer::Woke) == (before.phase == Phase::Resting && !kept));
        assert!(!kept || after == Agent { inbox: before.inbox.saturating_add(1), ..before }, "one that was interrupted or failed rests on, and words from below or beside are counted for it");
        let read = unanswered(&after) > unanswered(&before) || unanswered(&before) >= u16::from(u8::MAX);
        assert!(read, "a taken message waits for its agent: unread, or carried by the request it was woken for");
        let across = this.parent == before.parent && sender != ROOT && receiver != ROOT && sender != receiver;
        assert!(up || down || across, "a message goes up, down or to a peer");
        assert!(up || down || both_peers(&rules, this.role, before.role), "peers write to each other only when both roles say so, so that one can always write back");
        assert!(!down || after.reports, "an agent whose starter wrote to it will report");
        let other = any_seat();
        if other != receiver {
            let untouched = next.agents[other].inbox == tree.agents[other].inbox && at_work(next.agents[other].phase) == at_work(tree.agents[other].phase);
            assert!(untouched, "a message reaches no agent but the one it names");
        }
    } else {
        assert!(matches!(answer, Answer::Refused { .. }), "a message is answered");
    }
    if let (true, Some(receiver)) = (runs_tools(&tree, from, ticket), seat_of(&tree, to)) {
        let (this, that) = (tree.agents[sender], tree.agents[receiver]);
        let up = sender != ROOT && usize::from(this.parent) == receiver;
        let down = receiver != ROOT && usize::from(that.parent) == sender;
        let across = sender != ROOT && receiver != ROOT && this.parent == that.parent && both_peers(&rules, this.role, that.role);
        let wakes = that.phase == Phase::Resting && (down || !rests_halted(&that));
        let within = !wakes || working(&tree) < rules.limits.at_once;
        let expected = permits(this.grants, MAY_MESSAGE) && sender != receiver && (up || down || across) && within;
        assert!(matches!(answer, Answer::Delivered | Answer::Woke) == expected, "a message is refused only for a reason that holds");
    }
    if seat_of(&tree, to).is_none() {
        assert!(matches!(answer, Answer::Refused { .. }), "a message to an agent that left is refused");
        if runs_tools(&tree, from, ticket) && permits(tree.agents[sender].grants, MAY_MESSAGE) {
            let why = if to < tree.births { Denial::Gone } else { Denial::NoSuchAgent };
            assert!(answer == Answer::Refused { why }, "whoever writes to an agent that left learns that it left");
        }
    }
    if sender < MAXIMUM_AGENTS && !permits(tree.agents[sender].grants, MAY_MESSAGE) {
        assert!(matches!(answer, Answer::Refused { .. }), "a tool without its permission is refused");
    }
}

/// An agent stops a worker or a helper it started: that one and everything below it, and nobody else. It never stops
/// a thread: that is refused whatever the thread is doing (D802).
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn stopping_an_agent() {
    let (by, ticket, id): (u8, u32, u32) = (kani::any(), kani::any(), kani::any());
    let (_, tree, next, answer) = step(TreeEvent::StopAgent { by, ticket, agent: id });
    if answer == Answer::Stopped {
        let target = seat_of(&tree, id).unwrap();
        let caller = tree.agents[usize::from(by)];
        assert!(runs_tools(&tree, by, ticket) && permits(caller.grants, MAY_START) && tree.agents[target].parent == by, "an agent stops only one it started");
        assert!(!tree.agents[target].durable, "no agent stops a thread");
        let slot = any_seat();
        let (before, after) = (tree.agents[slot], next.agents[slot]);
        if slot == target || under(&before, target, slot) {
            assert!(!at_work(after.phase), "a stopped agent and everything below it stop");
            assert!(!before.durable, "nothing below a worker or a helper is a thread, so no thread is stopped with it");
        } else {
            assert!(at_work(before.phase) == at_work(after.phase), "stopping an agent stops nobody else");
        }
    }
    if usize::from(by) < MAXIMUM_AGENTS && !permits(tree.agents[usize::from(by)].grants, MAY_START) {
        assert!(matches!(answer, Answer::Refused { .. }), "a tool without its permission is refused");
    }
    if let Some(target) = seat_of(&tree, id) {
        // Whoever asks, and whatever the thread is doing.
        assert!(!tree.agents[target].durable || matches!(answer, Answer::Refused { .. } | Answer::Ignored), "no agent stops a thread");
        let slot = any_seat();
        if tree.agents[target].durable && slot == target {
            assert!(next.agents[slot] == tree.agents[slot], "a thread that an agent tried to stop is as it was");
        }
    }
    if let (true, Some(target)) = (runs_tools(&tree, by, ticket) && permits(tree.agents[usize::from(by)].grants, MAY_START), seat_of(&tree, id)) {
        if target != ROOT && tree.agents[target].parent == by && !tree.agents[target].durable && busy_at_or_below(&tree, target) {
            assert!(answer == Answer::Stopped, "an agent can always stop a worker or a helper it started that is at work");
        }
    }
}

/// An agent resolves a thread it started, whatever the thread is doing: what runs in it and below it ends, and they
/// leave their seats, in one step. So nothing that is resolved runs. Without the person's ask it is refused exactly
/// while a thread among them rests on a question, was interrupted by the person, or is at work with words of theirs.
/// With their ask it is their own resolve, and nothing stands in its way.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn resolving_a_thread() {
    let (by, ticket, id, asked): (u8, u32, u32, bool) = (kani::any(), kani::any(), kani::any(), kani::any());
    let (_, tree, next, answer) = step(TreeEvent::Resolve { by, ticket, agent: id, asked });
    if answer == Answer::Released {
        let target = seat_of(&tree, id).unwrap();
        let caller = tree.agents[usize::from(by)];
        assert!(runs_tools(&tree, by, ticket) && permits(caller.grants, MAY_START) && tree.agents[target].parent == by, "an agent resolves only a thread it started");
        let slot = any_seat();
        let agent = tree.agents[slot];
        let leaves = slot == target || under(&agent, target, slot);
        if !asked {
            assert!(!leaves || agent.phase != Phase::Resting || agent.outcome != Outcome::Asked, "no agent frees the seat of a thread that rests on a question, or of a thread above it");
            assert!(!leaves || agent.phase != Phase::Resting || agent.outcome != Outcome::Stopped, "no agent resolves a thread that the person interrupted");
            assert!(!leaves || !hears_person(&tree, slot), "no agent resolves a thread that is at work with the person's words");
        }
        left(&tree, &next, id);
    }
    if usize::from(by) < MAXIMUM_AGENTS && !permits(tree.agents[usize::from(by)].grants, MAY_START) {
        assert!(matches!(answer, Answer::Refused { .. }), "a tool without its permission is refused");
    }
    if let (true, Some(target)) = (runs_tools(&tree, by, ticket) && permits(tree.agents[usize::from(by)].grants, MAY_START), seat_of(&tree, id)) {
        if target != ROOT && tree.agents[target].parent == by && tree.agents[target].durable {
            let (mut asks, mut halted, mut heard) = (false, false, false);
            let mut slot = 1;
            while slot < MAXIMUM_AGENTS {
                let agent = tree.agents[slot];
                let here = slot == target || under(&agent, target, slot);
                asks |= here && agent.phase == Phase::Resting && agent.outcome == Outcome::Asked;
                halted |= here && agent.phase == Phase::Resting && agent.outcome == Outcome::Stopped;
                heard |= here && hears_person(&tree, slot);
                slot += 1;
            }
            let expected = if asked {
                Answer::Released
            } else if asks {
                Answer::Refused { why: Denial::Busy }
            } else if halted {
                Answer::Refused { why: Denial::Halted }
            } else if heard {
                Answer::Refused { why: Denial::Answering }
            } else {
                Answer::Released
            };
            assert!(answer == expected, "an agent can resolve a thread it started, also one at work, unless something there rests on a question, was interrupted, or works with the person's words, and always when the person asked");
            // A thread whose first request is out, or that reads its starter's own message, is resolved at once.
            kani::cover!(answer == Answer::Released && !asked && at_work(tree.agents[target].phase) && tree.agents[target].inbox > 0);
        }
    }
}

/// The person resolves a thread: always, whatever it and everything below it are doing. All of that ends and leaves
/// its seat in the same step, nobody else is taken from their work, and whoever waited for it hears.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn the_person_resolves_a_thread() {
    let id: u32 = kani::any();
    let (_, tree, next, answer) = step(TreeEvent::ResolveOne { agent: id });
    if answer == Answer::Released {
        left(&tree, &next, id);
    } else {
        assert!(matches!(answer, Answer::Refused { .. }), "resolving is answered");
    }
    if let Some(slot) = seat_of(&tree, id) {
        if slot != ROOT && tree.agents[slot].durable {
            assert!(answer == Answer::Released, "the person can always resolve a thread");
        }
    }
}

/// What holds when a thread was resolved, at rest or at work: it and everything below it have no seat, so none of it
/// runs or is owed anything, and nobody else was taken from their work or lost a seat.
fn left(tree: &Board, next: &Board, id: u32) {
    let target = seat_of(tree, id).unwrap();
    assert!(target != ROOT && tree.agents[target].durable && !seated(&next.agents[target]), "a resolved thread has no seat");
    let slot = any_seat();
    let (before, after) = (tree.agents[slot], next.agents[slot]);
    let leaves = slot == target || under(&before, target, slot);
    assert!(seated(&after) == (seated(&before) && !leaves), "what leaves is the thread and everything below it");
    assert!(!leaves || (!at_work(after.phase) && owed(next, slot) == Owed::Nothing), "nothing that was resolved runs, and no answer is awaited for it");
    // The starter of the thread may be woken by the news. Nobody else changes between work and rest.
    let hears = slot == usize::from(tree.agents[target].parent);
    assert!(leaves || hears || at_work(before.phase) == at_work(after.phase), "resolving a thread takes nobody else from their work");
    assert!(leaves || !at_work(before.phase) || at_work(after.phase), "resolving a thread ends nobody else's work");
    assert!(seat_of(next, id).is_none(), "a thread that left is in no seat");
}

/// What holds when a thread has left its seat: it rested, nobody was taken from their work, and
/// what left is the thread and the threads below it.
fn leaving(tree: &Board, next: &Board, id: u32) {
    let target = seat_of(tree, id).unwrap();
    assert!(target != ROOT && tree.agents[target].phase == Phase::Resting && !seated(&next.agents[target]), "only a resting thread leaves its seat");
    let slot = any_seat();
    let (before, after) = (tree.agents[slot], next.agents[slot]);
    assert!(at_work(before.phase) == at_work(after.phase), "leaving a seat takes nobody from their work");
    assert!(seated(&after) == (seated(&before) && slot != target && !under(&before, target, slot)), "what leaves is the thread and the threads below it");
    assert!(seat_of(next, id).is_none() && next.phase == tree.phase, "a thread that left is in no seat");
}

/// A question to the person is a report: the thread rests, nothing is owed for it, nobody waits
/// for the answer, and every other agent goes on. Whoever was to hear of it does.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_question() {
    let (by, ticket): (u8, u32) = (kani::any(), kani::any());
    let (_, tree, next, answer) = step(TreeEvent::Ask { by, ticket });
    let slot = usize::from(by);
    if answer == Answer::Accepted {
        let (before, after) = (tree.agents[slot], next.agents[slot]);
        assert!(slot != ROOT && before.durable && permits(before.grants, MAY_ASK) && runs_tools(&tree, by, ticket), "only a thread that may ask the person does");
        assert!(before.inbox == 0 && !has_reporting_child(&tree, slot), "a thread asks only when it has read everything and nothing is to report to it");
        assert!(after.reports == before.reports, "a thread that rests on a question still owes its report");
        assert!(after.phase == Phase::Resting && after.outcome == Outcome::Asked && owed(&next, slot) == Owed::Nothing, "a thread that asked rests and is owed nothing");
        let other = any_seat();
        let (was, is) = (tree.agents[other], next.agents[other]);
        if other != slot {
            assert!(!at_work(was.phase) || at_work(is.phase), "a question takes nobody else from their work");
        }
        if before.reports && other == usize::from(before.parent) {
            let hears = at_work(is.phase) && (is.inbox > was.inbox || was.inbox == u8::MAX || is.ticket != was.ticket);
            // One that the person interrupted, or whose model failed, is not woken for it: the question is the person's
            // anyway, and the report waits for their word.
            assert!(if rests_halted(&was) { is == Agent { inbox: was.inbox.saturating_add(1), ..was } } else { hears }, "whoever was to hear of a question does, at once or at its next step, unless it rests until the person's word");
        }
    } else {
        assert!(matches!(answer, Answer::Refused { .. }), "a question is answered");
    }
    if runs_tools(&tree, by, ticket) {
        let asker = tree.agents[slot];
        let expected = slot != ROOT && asker.durable && permits(asker.grants, MAY_ASK) && asker.inbox == 0 && !has_reporting_child(&tree, slot);
        assert!((answer == Answer::Accepted) == expected, "a question is refused only for a reason that holds");
    }
    if slot < MAXIMUM_AGENTS && !permits(tree.agents[slot].grants, MAY_ASK) {
        assert!(matches!(answer, Answer::Refused { .. }), "a tool without its permission is refused");
    }
}

// ----------------------------------------------- the person and the phone ----

/// The person's words reach the coordinator or any thread in its seat, in every state: at rest,
/// at work, paused, and whether or not the coordinator is at work. No limit refuses them. They
/// stop nobody, and a thread the person woke owes no agent a report unless it rested on a
/// question. They end every pause that waits for the person.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn the_persons_words() {
    let to: u32 = kani::any();
    let (_, tree, next, answer) = step(TreeEvent::Said { to });
    let known = seat_of(&tree, to).filter(|slot| tree.agents[*slot].durable);
    if let Some(slot) = known {
        let (before, after) = (tree.agents[slot], next.agents[slot]);
        assert!(answer == if before.phase == Phase::Resting { Answer::Woke } else { Answer::Delivered }, "the person's words always reach a thread in its seat");
        assert!(at_work(after.phase) && next.phase != RunPhase::Idle, "a thread the person wrote to is at work");
        assert!(hears_person(&next, slot), "work that the person's words began is theirs: no agent resolves it before it ends");
        assert!(next.why == tree.why & !words_end(), "the person's words end the reasons that wait for their word or say that they are away");
        assert!((next.phase == RunPhase::Paused) == (next.why != 0), "the person's words go on unless the phone or the account still says no");
        assert!(unanswered(&after) > unanswered(&before) || unanswered(&before) >= u16::from(u8::MAX), "the person's words wait for an answer: unread, or carried by a request");
        let sent_now = tree.phase == RunPhase::Paused && next.phase == RunPhase::Running && after.inbox == 0;
        match before.phase {
            Phase::Resting => {
                let owes = before.outcome == Outcome::Asked && before.reports;
                assert!(after.phase == Phase::Calling && after.reports == owes, "a thread the person woke begins a turn of its own, and owes a report only if it had asked");
                assert!(after.inbox == 0 && after.carries == before.inbox.saturating_add(1), "the person's words carry with them everything that waited");
            }
            Phase::Waiting => assert!(after.phase == Phase::Calling, "a waiting thread reads the person's words at once"),
            Phase::Calling => assert!(after.inbox == before.inbox.saturating_add(1) || sent_now, "a thread that asks its model reads the person's words at its next step, or in the request that is sent now"),
            _ => assert!(after.inbox == before.inbox.saturating_add(1), "a busy thread reads the person's words at its next step"),
        }
        let other = any_seat();
        if other != slot {
            assert!(at_work(next.agents[other].phase) == at_work(tree.agents[other].phase), "the person's words to one thread stop and start nobody else");
        }
    } else {
        assert!(matches!(answer, Answer::Refused { .. }), "words to nobody are refused");
    }
}

/// A copy of what the person wrote in a thread reaches the coordinator like an agent's words: it reads it at its next step,
/// or wakes for it. One that the person interrupted, or whose model failed, rests on, and the copy waits with the
/// reports. So writing in a thread never sets a stopped coordinator going. The copy lifts no pause, makes no work the
/// person's, and changes nobody else.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_copy_of_the_persons_words() {
    let (_, tree, next, answer) = step(TreeEvent::Copied);
    let (before, after) = (tree.agents[ROOT], next.agents[ROOT]);
    assert!(next.why == tree.why && next.heard == tree.heard, "a copy lifts no pause and makes no work the person's");
    if rests_halted(&before) {
        assert!(answer == Answer::Delivered && next.phase == tree.phase, "a copy sets nobody going");
        assert!(after == Agent { inbox: before.inbox.saturating_add(1), ..before }, "a copy wakes no coordinator that the person stopped or whose model failed, and waits for their words");
    } else {
        assert!(at_work(after.phase) && (answer == Answer::Woke) == (before.phase == Phase::Resting), "a copy wakes a coordinator that has nothing to do");
        assert!(unanswered(&after) > unanswered(&before) || unanswered(&before) >= u16::from(u8::MAX), "a copy is read: at once, or at the next step");
    }
    let slot = any_seat();
    assert!(slot == ROOT || at_work(next.agents[slot].phase) == at_work(tree.agents[slot].phase), "a copy starts and stops nobody else");
}

/// Stop ends everything from any state: nobody is at work, nothing is owed, the threads rest.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn stop() {
    let (_, tree, next, _) = step(TreeEvent::Stop);
    let slot = any_seat();
    let (before, after) = (tree.agents[slot], next.agents[slot]);
    assert!(next.phase == RunPhase::Idle && !at_work(after.phase) && owed(&next, slot) == Owed::Nothing, "stop always ends everything");
    assert!(!(seated(&before) && before.durable) || after.phase == Phase::Resting, "a stopped thread keeps its seat");
    assert!(!at_work(before.phase) || after.outcome == Outcome::Stopped, "what was stopped says so");
    assert!(next.why == tree.why, "stop leaves what the phone said");
}

/// Stop in one thread stops it and everything below it, and nobody else. Stop in the project's own conversation stops
/// the coordinator's answer and the workers that are part of it, and no thread. What was stopped is at rest and says
/// so, under a new ticket: an answer to the request that was under way is no longer taken (`a_late_answer`).
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn stopping_one_thread() {
    let id: u32 = kani::any();
    let (_, tree, next, answer) = step(TreeEvent::StopOne { agent: id });
    if answer == Answer::Stopped {
        let target = seat_of(&tree, id).unwrap();
        let slot = any_seat();
        let (before, after) = (tree.agents[slot], next.agents[slot]);
        let part = if target == ROOT { usize::from(before.parent) == ROOT && !before.durable && seated(&before) && slot != ROOT } else { under(&before, target, slot) };
        if slot == target || part {
            assert!(!at_work(after.phase), "stop in one thread stops it and everything below it");
            if at_work(before.phase) {
                assert!(after.outcome == Outcome::Stopped && after.ticket != before.ticket, "what was interrupted says so, and its request is void");
                assert!(!before.durable || (after.phase == Phase::Resting && after.id == before.id), "an interrupted thread keeps its seat and rests");
            } else {
                assert!(after == before, "stop in a thread at rest leaves how it rests, and a question it rests on");
            }
        } else {
            assert!(at_work(before.phase) == at_work(after.phase), "stop in one thread stops nobody else");
            assert!(target != ROOT || !before.durable || after == before || slot == usize::from(next.device) || slot == usize::from(tree.device), "stop in the main conversation leaves every thread as it is");
        }
    } else if let Some(target) = seat_of(&tree, id) {
        if target == ROOT {
            assert!(!at_work(tree.agents[ROOT].phase) && !has_working_mate(&tree, ROOT), "the coordinator's answer can always be stopped");
        } else {
            assert!(!busy_at_or_below(&tree, target), "a thread can always be stopped, with everything below it, also when it rests itself");
        }
    }
}

/// An answer that comes after its agent was interrupted, resolved or went on to another request is dropped: whatever
/// tree fits, an answer, a failure, a timer, a check or a tool result that the host does not owe changes nothing. With
/// `stopping_one_thread` and `the_person_resolves_a_thread`, which void the ticket, this is "a reply after an interrupt
/// is dropped and the thread is idle".
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_late_answer() {
    let (agent, ticket): (u8, u32) = (kani::any(), kani::any());
    let event = match below(5) {
        0 => TreeEvent::Reply { agent, ticket, ending: any_ending() },
        1 => TreeEvent::Failed { agent, ticket, failure: any_failure() },
        2 => TreeEvent::TimerFired { agent, ticket },
        3 => TreeEvent::Checked { agent, ticket, verdict: any_verdict() },
        _ => TreeEvent::ToolResult { agent, ticket, failed: kani::any(), changed: kani::any() },
    };
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    let slot = usize::from(agent);
    // The agent rests or is gone, or the answer is under another ticket than the one of its request.
    kani::assume(slot >= MAXIMUM_AGENTS || !at_work(tree.agents[slot].phase) || tree.agents[slot].ticket != ticket);
    let (next, answer) = stepped(&rules, tree, event);
    assert!(answer == Answer::Ignored && next == tree, "a late answer changes nothing");
}

/// Opening a thread again seats it at rest, below a thread, with a new number and nothing its
/// parent lacks. It costs nothing until it is written to, and counts against no limit.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn reopening_a_thread() {
    let (parent, role, own): (u32, u8, bool) = (kani::any(), kani::any(), kani::any());
    let kept: Kept = kani::any();
    let (rules, tree, next, answer) = step(TreeEvent::Reopen { parent, role, own, local: kani::any(), kept });
    if let Answer::Started { agent, id } = answer {
        let slot = usize::from(agent);
        let above = seat_of(&tree, parent).unwrap();
        let (starter, started) = (tree.agents[above], next.agents[slot]);
        assert!(!seated(&tree.agents[slot]) && started.phase == Phase::Resting && started.durable, "a reopened thread is seated at rest");
        let asked = kept.outcome == Outcome::Asked;
        assert!(started.inbox == if rests_halted(&started) { kept.unread } else { 0 }, "what waited for a thread when it left its seat waits for it still");
        assert!(hears_person(&next, slot) == (kept.heard && asked), "work that was the person's when a thread asked is theirs still");
        assert!(started.outcome == kept.outcome && started.reports == (kept.reports && asked), "a reopened thread rests as it rested when it left, and one that had asked owes its report if it owed one then");
        assert!(!permits(started.grants, MAY_CHANGE) || started.turn.verdict == Verdict::Unchecked, "a reopened thread that may change its copy measures it before it says done");
        assert!(usize::from(started.parent) == above && starter.durable && started.layer > starter.layer, "a reopened thread sits below a thread");
        assert!(permits(starter.grants, started.grants) && slot_agrees(&rules, &next, slot), "a reopened thread is allowed nothing its parent lacks");
        assert!(started.id == id && id == tree.births && seat_of(&tree, id).is_none(), "a reopened thread gets a number nobody had");
        assert!(started.variant == if own { id } else { starter.variant });
        let free = working(&next) == working(&tree) && next.phase == tree.phase && owed(&next, slot) == Owed::Nothing;
        assert!(free, "a reopened thread costs nothing until it is written to");
    } else {
        assert!(matches!(answer, Answer::Refused { .. }), "reopening is answered");
    }
}

/// A resting thread leaves its seat when asked, unless something below it is still at work.
/// Leaving takes nobody from their work.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn releasing_a_thread() {
    let id: u32 = kani::any();
    let (_, tree, next, answer) = step(TreeEvent::Release { agent: id });
    if answer == Answer::Released {
        leaving(&tree, &next, id);
    } else {
        assert!(matches!(answer, Answer::Refused { .. }), "releasing is answered");
    }
    if let Some(slot) = seat_of(&tree, id) {
        if slot != ROOT && tree.agents[slot].phase == Phase::Resting {
            let mut busy = false;
            let mut other = 1;
            while other < MAXIMUM_AGENTS {
                busy |= at_work(tree.agents[other].phase) && under(&tree.agents[other], slot, other);
                other += 1;
            }
            let expected = if busy { Answer::Refused { why: Denial::Busy } } else { Answer::Released };
            assert!(answer == expected, "a thread at rest can always leave, unless something below it is at work");
        }
    }
}

/// A reason to pause holds from when it is given: nothing is owed, what was in flight is void,
/// and a reason that came first stays beside it.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn an_interruption() {
    let why = any_pause();
    let bit = pause_bit(why);
    let (_, tree, next, _) = step(TreeEvent::Interrupt { why });
    let slot = any_seat();
    assert!(next.why == tree.why | bit, "a reason to pause holds from when it is given, beside every other, also while nobody is at work");
    assert!(tree.phase == RunPhase::Idle || next.phase == RunPhase::Paused, "an interruption pauses a tree at work");
    if next.phase == RunPhase::Paused {
        assert!(owed(&next, slot) == Owed::Nothing, "a pause holds everything");
        let void = tree.phase != RunPhase::Running || !at_work(tree.agents[slot].phase) || next.agents[slot].ticket != tree.agents[slot].ticket;
        assert!(void, "a pause voids what was in flight");
    }
    assert!(at_work(next.agents[slot].phase) == at_work(tree.agents[slot].phase), "a pause ends nobody's work");
}

/// A reason that has passed is gone, and no other with it. The tree goes on when the last one
/// has passed, and going on loses nothing. Stop is the other way out.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn going_on() {
    let why = any_pause();
    let bit = pause_bit(why);
    let (_, tree, next, answer) = step(TreeEvent::Resume { why });
    let slot = any_seat();
    if tree.why & bit != 0 {
        assert!(answer == Answer::Accepted && next.why == tree.why & !bit, "a reason that passed is gone, and no other with it");
        assert!((next.phase == RunPhase::Running) == (tree.phase == RunPhase::Paused && next.why == 0), "a pause ends when its last reason has passed");
        assert!(next.agents[slot].phase == tree.agents[slot].phase && next.agents[slot].ticket == tree.agents[slot].ticket, "going on loses nothing");
        let (had, has) = (unanswered(&tree.agents[slot]), unanswered(&next.agents[slot]));
        assert!(has == had.min(u16::from(u8::MAX)) || has == had, "going on keeps every word that waits for an answer");
        assert!(next.phase != RunPhase::Running || !at_work(next.agents[slot].phase) || next.agents[slot].retries == 0, "after a pause every model is asked afresh");
    } else {
        assert!(answer == Answer::Ignored);
    }
}

/// The model that answers for an agent moves between the device and Tau.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_change_of_model() {
    let (id, local): (u32, bool) = (kani::any(), kani::any());
    let (_, tree, next, answer) = step(TreeEvent::Route { agent: id, local });
    if let Some(slot) = seat_of(&tree, id) {
        let (before, after) = (tree.agents[slot], next.agents[slot]);
        if tree.confined && !local {
            assert!(answer == Answer::Refused { why: Denial::NotAllowed }, "no agent is moved off the device while the person keeps the project on it");
        } else {
            assert!(answer == Answer::Accepted && after.local == local && after.phase == before.phase, "a change of model is taken in any phase");
            assert!(before.phase != Phase::Calling || after.ticket != before.ticket, "a request in flight goes to the other model under a new ticket");
        }
    } else {
        assert!(matches!(answer, Answer::Refused { .. }));
    }
}

/// The person chose a model on the device for the project: every agent in its seat asks that
/// model from then on, a request on its way elsewhere is void, and nobody's work ends.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn keeping_to_the_device() {
    let on: bool = kani::any();
    let (_, tree, next, _) = step(TreeEvent::Confine { on });
    let slot = any_seat();
    let (before, after) = (tree.agents[slot], next.agents[slot]);
    assert!(next.confined == on, "the person's choice of model is taken in every state");
    assert!(!on || !seated(&after) || after.local, "every agent of a project kept on the device asks the model on the device");
    assert!(after.phase == before.phase, "keeping a project on the device ends nobody's work");
    if on && before.phase == Phase::Calling && !before.local {
        assert!(after.ticket != before.ticket, "a request on its way to a model elsewhere is void");
    }
    assert!(on || after.local == before.local, "letting a project go moves nobody by itself");
}

// --------------------------------------------------------------- changes ----

const UNITS: usize = 3;

/// What one agent would write, and the versions it read.
struct Change {
    base: [u64; UNITS],
    writes: [bool; UNITS],
}

/// Land a change if `change_lands` says so, giving everything it writes a version it did not have.
fn land(current: &mut [u64; UNITS], change: &Change) -> bool {
    let mut written = Vec::with_capacity(UNITS);
    for unit in 0..UNITS {
        if change.writes[unit] {
            written.push(Written { base: change.base[unit], current: current[unit] });
        }
    }
    let lands = change_lands(&written);
    for unit in 0..UNITS {
        if lands && change.writes[unit] {
            // A version is a name: the new one is any that differs from the old.
            let fresh: u64 = kani::any();
            kani::assume(fresh != current[unit]);
            current[unit] = fresh;
        }
    }
    lands
}

/// Two agents read the same model. If both changes land, they wrote different things: neither
/// replaced the other's work without having seen it. A change that is refused writes nothing,
/// and changes to different things never refuse each other.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(5)]
fn no_change_lands_over_one_it_did_not_see() {
    let mut current: [u64; UNITS] = kani::any();
    let (first, second) = (Change { base: current, writes: kani::any() }, Change { base: current, writes: kani::any() });
    let landed = land(&mut current, &first);
    let between = current;
    let also = land(&mut current, &second);
    assert!(landed, "a change to a model nobody else changed lands");
    let mut apart = true;
    for unit in 0..UNITS {
        let both = first.writes[unit] && second.writes[unit];
        apart &= !both;
        assert!(!(also && both), "no change lands over one it did not see");
        assert!(also || current[unit] == between[unit], "a refused change writes nothing");
    }
    assert!(!apart || also, "changes to different things both land");
}

// -------------------------------------------------------------- boundary ----

/// The lists the host holds and the fixed forms the machine works on say the same thing: a
/// tree goes there and back unchanged, and a list of the wrong length is refused, not read.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn nothing_is_lost_at_the_boundary() {
    let board = any_board();
    let tree = board.tree();
    assert!(Board::of(&tree) == Some(board), "a tree goes to the host and back unchanged");
    let slot = any_seat();
    assert!(tree.agents[slot] == board.agents[slot] && tree.phase == board.phase && tree.why == board.why, "the host reads what the machine holds");
    assert!(tree.births == board.births && tree.device == board.device);
    let mut short = tree;
    short.agents.pop();
    assert!(Board::of(&short).is_none() && !tree_fits(&topology_flat(), &short), "a tree of the wrong size is refused");
    assert!(!tree_allows(&topology_flat(), &short, kani::any(), kani::any(), 0), "a tree of the wrong size allows no tool");
    let step = tree_step(&topology_flat(), short.clone(), TreeEvent::Said { to: COORDINATOR });
    assert!(step.answer == Answer::Ignored && step.next == short, "a tree of the wrong size is left as it is");
}

/// A tree from disk may have a reason to pause that this app does not know: an older one gave one that is gone, and a newer
/// one may give others. It is put right, so that it fits and nobody loses their place, and it says that the app was
/// closed. The person's hold goes the same way, because the project keeps it and the app gives it again. So there is an offer to go on, and the tap leaves no reason that nobody can lift.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_reason_nobody_knows_is_put_right() {
    let rules = sound_rules();
    let fits = fitting_board(&rules);
    // The same tree with any reasons at all, standing still when there is one.
    let why: u16 = kani::any();
    let phase = if fits.phase == RunPhase::Idle { RunPhase::Idle } else if why == 0 { RunPhase::Running } else { RunPhase::Paused };
    let tree = Board { why, phase, ..fits };
    let mended = Board::of(&tree_mended(tree.tree())).unwrap();
    assert!(mended == Board { why: why_mended(why), ..tree }, "putting a tree right changes nothing but its reasons");
    assert!(board_fits(&rules, &mended), "a tree with a reason that nobody knows fits once it is put right");
    let known = tree_pauses(&mended.tree()).iter().fold(0, |bits, one| bits | pause_bit(*one));
    assert!(mended.why == known, "every reason that is left has a name");
    assert!(mended.why & pause_bit(Pause::Held) == 0, "the person's hold is the project's to say, and never stays behind in a tree");
    let strange = why != mended.why;
    assert!(strange || tree == mended, "a tree that this app wrote stays as it is");
    assert!(!strange || mended.why & pause_bit(Pause::Suspended) != 0, "a reason that nobody knows reads as the app having been closed");
    assert!(!strange || mended.phase == RunPhase::Idle || go_on_offer(&mended, 0) > 0, "and work under it has its offer to go on");
}

/// A topology crosses whole: every role and limit the host gave is what the machine reads, for
/// each number of roles it counts, and one with more is not read at all.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_topology_crosses_whole() {
    let limits = Limits { at_once: kani::any() };
    let mut roles = Vec::with_capacity(MAXIMUM_ROLES + 1);
    let mut count = 0;
    while count <= MAXIMUM_ROLES {
        let topology = Topology { roles: roles.clone(), limits };
        let rules = Rules::of(&topology).unwrap();
        assert!(rules.count == count && rules.limits == limits, "a topology crosses whole");
        let role = usize::from(below(MAXIMUM_ROLES as u8));
        assert!(role >= count || rules.roles[role] == topology.roles[role], "every role crosses as it was given");
        roles.push(any_role());
        count += 1;
    }
    let topology = Topology { roles, limits };
    assert!(Rules::of(&topology).is_none() && !topology_is_sound(&topology), "a topology with too many roles is not read");
}

/// Under a topology the machine cannot count, no agent begins another round of tools or is
/// started, and stop still ends everything.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn stop_works_under_any_topology() {
    let mut topology = topology_threaded();
    while topology.roles.len() <= MAXIMUM_ROLES {
        topology.roles.push(topology.roles[2]);
    }
    let said = tree_step(&topology, tree_initial(), TreeEvent::Said { to: COORDINATOR });
    assert!(said.answer == Answer::Woke && said.next.phase == RunPhase::Running);
    let ticket = said.next.agents[ROOT].ticket;
    let tools = tree_step(&topology, said.next.clone(), TreeEvent::Reply { agent: 0, ticket, ending: Ending::Tools });
    assert!(tools.next.agents[ROOT].phase == Phase::Resting && tools.next.phase == RunPhase::Idle, "a topology with too many roles runs no tool");
    let stopped = tree_step(&topology, said.next, TreeEvent::Stop);
    assert!(stopped.answer == Answer::Accepted && stopped.next.phase == RunPhase::Idle, "stop works under any topology");
}

/// The questions the host asks of a tree are the proved ones, and a new tree is one that every
/// shipped topology accepts from disk.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn the_host_asks_the_proved_questions() {
    let board = any_board();
    let tree = board.tree();
    let (agent, ticket, id): (u8, u32, u32) = (kani::any(), kani::any(), kani::any());
    let topology = match below(3) {
        0 => topology_solo(),
        1 => topology_flat(),
        _ => topology_threaded(),
    };
    let rules = Rules::of(&topology).unwrap();
    let same = tree_allows(&topology, &tree, agent, ticket, MAY_CHANGE) == tool_allowed(&rules, &board, agent, ticket, MAY_CHANGE)
        && tree_write_target(&topology, &tree, agent, ticket) == write_target(&rules, &board, agent, ticket)
        && tree_adoption_target(&topology, &tree, agent, ticket, id) == adoption_target(&rules, &board, agent, ticket, id)
        && tree_place_comes(&tree, &[agent]) == place_comes(&board, if agent < 8 { 1 << agent } else { 0 })
        && tree_wait_ends(&tree, agent) == wait_ends(&board, usize::from(agent))
        && tree_seat(&tree, id) == seat_of(&board, id).map(|slot| slot as u8);
    assert!(same, "the questions the host asks are the proved ones");
    let (sees, others, tool): (bool, bool, ToolKind) = (kani::any(), kani::any(), kani::any());
    assert!(tool_offered(&topology, agent, sees, others, tool) == offers(&rules, agent, sees, others, tool), "the host offers the proved tools");
    // Every reason to pause has a bit of its own, and the host is told exactly the reasons that hold.
    let (one, other) = (any_pause(), any_pause());
    assert!(pause_bit(one).count_ones() == 1 && pause_bit(one) < 1 << 9 && (one == other || pause_bit(one) != pause_bit(other)), "every reason to pause has a bit of its own");
    assert!(tree_pauses(&tree).contains(&one) == (tree.why & pause_bit(one) != 0), "the host is told every reason that holds, and no other");
    // A tree that starts again gives no number that was given before.
    let births: u32 = kani::any();
    let kept: bool = kani::any();
    let again = tree_restart(births, kept);
    assert!(again.births >= births && tree_fits(&topology_threaded(), &again), "a tree that starts again fits, and gives no number twice");
    assert!(again.confined == kept && again.why == 0 && again.phase == RunPhase::Idle, "a tree that starts again is kept on the device when the person's choice says so");
    assert!(again.agents[0].turn.verdict == Verdict::Unchecked, "a tree that starts again knows of no measurement");
    let fresh = tree_initial();
    assert!(tree_fits(&topology_solo(), &fresh) && tree_fits(&topology_flat(), &fresh) && tree_fits(&topology_threaded(), &fresh), "a new tree is one the app accepts");
}


// ------------------------------------------------- what the rows are told ----
//
// The status of a row, the answer to an agent that wants to resolve a thread, the one offer to go on and the seat for a
// thread that the person wrote in are read from the tree by the core (`gathered.rs`). Here they are held against what
// the tree itself does, for every tree that fits. What every step keeps is proved by the harness of its event, and is
// not asked again here.

/// Any record that the project keeps of the session in this seat.
fn record_of(tree: &Board, slot: usize) -> SessionRecord {
    SessionRecord { id: Some(tree.agents[slot].id), is_thread: tree.agents[slot].durable, ..kani::any() }
}

fn any_holder() -> Option<QuestionHolder> {
    if kani::any() { Some(QuestionHolder::Person) } else { held_by_an_agent() }
}

/// Any holder of a question but the person, and none.
fn held_by_an_agent() -> Option<QuestionHolder> {
    if kani::any() { None } else { Some(QuestionHolder::Agent { id: kani::any() }) }
}

/// A row says what the tree does. Nothing in a seat is shown as resolved or as waiting for a seat, whatever the record
/// says. A session shown at work has an agent at work, its own or the one that has its question, in a project that
/// nothing holds. And an agent at work in a project that nothing holds is shown at work, unless the person is asked.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_row_says_what_the_tree_does() {
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    let slot = any_seat();
    kani::assume(seated(&tree.agents[slot]));
    let record = record_of(&tree, slot);
    let holder = held_by_an_agent();
    let agent = tree.agents[slot];
    assert!(place_of(&tree, record) == Place::Seated { phase: agent.phase, outcome: agent.outcome }, "a seat counts before what was kept");
    let stands = stands_of(&tree, record, holder);
    assert!(stands != ThreadStands::Resolved, "nothing that has a seat is shown as resolved");
    let moves = tree.why & !(pause_bit(Pause::Offline) | pause_bit(Pause::Limited)) == 0;
    let answers = matches!(holder, Some(QuestionHolder::Agent { id }) if seat_of(&tree, id).is_some_and(|other| at_work(tree.agents[other].phase)));
    if stands == (ThreadStands::Open { status: Status::Working }) {
        assert!(moves && (at_work(agent.phase) || (agent.outcome == Outcome::Asked && answers)), "what is shown at work has an agent at work in a project that nothing holds");
    }
    if at_work(agent.phase) {
        assert!((stands == ThreadStands::Open { status: Status::Working }) == moves, "an agent at work is shown at work exactly while nothing holds the project");
        assert!(moves || stands == (ThreadStands::Open { status: Status::Failed }) || stands == (ThreadStands::Open { status: Status::Idle }));
    }
    // The person's question comes before everything, also in a seat.
    assert!(stands_of(&tree, record, Some(QuestionHolder::Person)) == ThreadStands::Open { status: Status::NeedsYou });
}

/// What the app tells an agent that wants to resolve a thread is what the tree answers. The rule comes first
/// (`resolve_meets` over `resolving_of`) and the app asks the tree only for what it lets through: that the tree never
/// refuses. What the tree refuses, the rule refuses for the same reason. Two reasons are the rule's alone, because the tree
/// does not know them: news that the person has not seen, and a question that is with them by its own record. Without
/// that order the tree would let such a thread go. Afterwards it has no seat and stands resolved, and what nobody has read
/// is kept with it.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_resolve_meets_what_the_tree_answers() {
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    let (by, ticket, asked): (u8, u32, bool) = (kani::any(), kani::any(), kani::any());
    let target = any_seat();
    kani::assume(target != ROOT && seated(&tree.agents[target]) && tree.agents[target].durable && tree.agents[target].parent == by);
    kani::assume(runs_tools(&tree, by, ticket) && permits(tree.agents[usize::from(by)].grants, MAY_START));
    let id = tree.agents[target].id;
    let (record, holder, has_news): (SessionRecord, _, bool) = (record_of(&tree, target), any_holder(), kani::any());
    let meets = resolve_meets(Resolver::Agent { asked }, resolving_of(&tree, record, holder, has_news, kani::any()));
    let (next, answer) = stepped(&rules, tree, TreeEvent::Resolve { by, ticket, agent: id, asked });
    match meets {
        ResolveMeets::Resolves { ends_work, drops_questions } => {
            assert!(drops_questions && ends_work == works_at_or_below(&tree, target), "what is resolved ends its work and its questions");
            assert!(answer == Answer::Released, "what the rule lets through the tree never refuses");
            assert!(asked || !has_news && holder != Some(QuestionHolder::Person), "nothing unseen and no question of the person's goes without their word");
            let kept = record_after(&tree, record, RecordEvent::Resolved);
            assert!(stands_of(&next, kept, None) == ThreadStands::Resolved && !works_at_or_below(&next, target), "what was resolved stands resolved and runs nothing");
            assert!(kept.aside.is_some_and(|kept| u16::from(kept.unread) == unanswered(&tree.agents[target]).min(u16::from(u8::MAX))), "what nobody has read is kept with a thread that is resolved");
        }
        ResolveMeets::Stays { why } => {
            assert!(!asked, "the person's word through an agent is never refused");
            match why {
                Unresolved::Asks => assert!(answer == Answer::Refused { why: Denial::Busy } || holder == Some(QuestionHolder::Person)),
                Unresolved::Halted => assert!(answer == Answer::Refused { why: Denial::Halted }),
                Unresolved::Answering => assert!(answer == Answer::Refused { why: Denial::Answering }),
                Unresolved::Unseen => assert!(has_news),
                Unresolved::NotAThread | Unresolved::NotYet => assert!(false, "a thread in its seat is one, and time is not asked"),
            }
        }
        ResolveMeets::Already => assert!(false, "a thread in its seat is not resolved already"),
    }
    assert!(answer == Answer::Released || next == tree, "a resolve that is refused changes nothing");
    // Unseen news that the tree would not have minded.
    kani::cover!(meets == ResolveMeets::Stays { why: Unresolved::Unseen } && answer == Answer::Released);
}

/// The person's own resolve, by hand: the rule never refuses it, the tree never refuses it for a thread, and afterwards
/// the thread stands resolved with nothing of it at work. What unseen news there is makes no difference.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn the_persons_resolve_meets_what_the_tree_answers() {
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    let target = any_seat();
    kani::assume(target != ROOT && seated(&tree.agents[target]) && tree.agents[target].durable);
    let id = tree.agents[target].id;
    let record = record_of(&tree, target);
    let meets = resolve_meets(Resolver::Person, resolving_of(&tree, record, any_holder(), kani::any(), kani::any()));
    assert!(meets == ResolveMeets::Resolves { ends_work: works_at_or_below(&tree, target), drops_questions: true }, "the person resolves whatever it is doing");
    let (next, answer) = stepped(&rules, tree, TreeEvent::ResolveOne { agent: id });
    assert!(answer == Answer::Released, "the tree never refuses the person's resolve of a thread");
    let kept = record_after(&tree, record, RecordEvent::Resolved);
    // Its questions went with it (`drops_questions`), so nobody holds one.
    assert!(stands_of(&next, kept, None) == ThreadStands::Resolved && !works_at_or_below(&next, target), "what the person resolved stands resolved and runs nothing");
}

/// A thread without a seat is resolved under the same conditions as one that has one. Words of the person's that wait for
/// a seat are work that is not done: no agent resolves the thread over them without the person's word, and no week that
/// goes by does, also while the project stands still for that week. Neither goes over a question or unseen news, and an
/// agent not over what the person interrupted. The person always can, and then nothing of it waits for a seat.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_thread_without_a_seat_keeps_its_words() {
    let tree = any_board();
    let record = SessionRecord { id: None, ..kani::any() };
    let (by, holder, has_news, unused): (Resolver, _, bool, u64) = (kani::any(), any_holder(), kani::any(), kani::any());
    let meets = resolve_meets(by, resolving_of(&tree, record, holder, has_news, unused));
    let outcome = record.aside.map_or(Outcome::Stopped, |kept| kept.outcome);
    if let ResolveMeets::Resolves { .. } = meets {
        if matches!(by, Resolver::Time | Resolver::Agent { asked: false }) {
            assert!(!record.is_queued, "words that wait for a seat are never resolved away");
            assert!(!has_news && outcome != Outcome::Asked && holder != Some(QuestionHolder::Person), "nothing unseen and no question is resolved away");
            assert!(by == Resolver::Time || outcome != Outcome::Stopped, "no agent resolves what the person interrupted");
        }
        let kept = record_after(&tree, record, RecordEvent::Resolved);
        assert!(stands_of(&tree, kept, None) == ThreadStands::Resolved && !kept.is_queued, "what was resolved waits for no seat");
        let unread = |record: SessionRecord| record.aside.map_or(0, |kept| kept.unread);
        assert!(unread(kept) == unread(record), "what nobody has read is kept with a thread that is resolved");
        // Opened again it asks nothing a second time and runs nothing until it is written to.
        let back = record_after(&tree, kept, RecordEvent::Opened);
        assert!(matches!(stands_of(&tree, back, None), ThreadStands::Open { status: Status::Idle | Status::Failed }) || !record.is_thread);
        assert!(!record.is_queued || says_of(&tree, back, None, kani::any(), kani::any()) == StatusSays::Interrupted, "words that were not answered are not shown as done");
    } else {
        assert!(!matches!(by, Resolver::Person) || meets == ResolveMeets::Already, "the person is never refused");
    }
    assert!(by != (Resolver::Agent { asked: true }) || !record.is_thread || !matches!(meets, ResolveMeets::Stays { .. }), "nor is their word through an agent");
    // Written in, it waits at work, and seated it is none of that any more.
    let queued = record_after(&tree, record, RecordEvent::Queued);
    assert!(place_of(&tree, queued) == Place::Queued && queued.aside == record.aside);
    // Stopped before it got a seat, it is interrupted like any other, and waits for no seat any more.
    let stopped = record_after(&tree, queued, RecordEvent::SetAside);
    assert!(place_of(&tree, stopped) == Place::Aside { outcome: Outcome::Stopped, is_resolved: false });
    assert!(says_of(&tree, stopped, None, kani::any(), kani::any()) == StatusSays::Interrupted);
    kani::cover!(matches!(meets, ResolveMeets::Resolves { .. }) && by == Resolver::Time);
    kani::cover!(record.is_queued && matches!(meets, ResolveMeets::Stays { why: Unresolved::NotYet }) && unused > UNUSED_SECONDS);
}

/// A thread that gives up its seat comes back as it left: how its work ended, the question it rests on, whether that
/// was asked at work with the person's words, the report it still owes, and everything that waits for it. So nothing is
/// lost by making room for another.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_thread_comes_back_as_it_left() {
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    let target = any_seat();
    let was = tree.agents[target];
    kani::assume(seated(&was));
    let record = record_of(&tree, target);
    let (left, answer) = stepped(&rules, tree, TreeEvent::Release { agent: was.id });
    kani::assume(answer == Answer::Released);
    let away = record_after(&tree, record, RecordEvent::SetAside);
    let status = |tree: &Board, record: SessionRecord| stands_of(tree, record, None);
    assert!(away.id.is_none() && status(&left, away) == status(&tree, SessionRecord { is_resolved: false, is_queued: false, ..record }), "a thread reads the same without its seat");
    let kept = away.aside.unwrap();
    let (back, answer) = stepped(&rules, left, TreeEvent::Reopen { parent: kani::any(), role: kani::any(), own: kani::any(), local: kani::any(), kept });
    kani::assume(matches!(answer, Answer::Started { .. }));
    let Answer::Started { agent, id } = answer else { unreachable!() };
    let is = back.agents[usize::from(agent)];
    let same = is.phase == was.phase && is.outcome == was.outcome && is.reports == was.reports && is.inbox == was.inbox;
    assert!(same && hears_person(&back, usize::from(agent)) == hears_person(&tree, target), "a thread comes back as it left");
    let now = record_after(&left, away, RecordEvent::Seated { id });
    assert!(place_of(&back, now) == Place::Seated { phase: is.phase, outcome: is.outcome } && !now.is_queued && !now.is_resolved);
    kani::cover!(is.inbox > 0);
    kani::cover!(hears_person(&back, usize::from(agent)));
}

/// Whatever was stopped is shown as idle and interrupted, never as resolved or done: a thread that the person stopped,
/// an agent that its starter stopped, and with them every agent whose work was cut off below.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn what_was_stopped_is_shown_as_interrupted() {
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    let target = any_seat();
    kani::assume(seated(&tree.agents[target]));
    let id = tree.agents[target].id;
    let event = if kani::any() { TreeEvent::StopOne { agent: id } } else { TreeEvent::StopAgent { by: kani::any(), ticket: kani::any(), agent: id } };
    let (next, answer) = stepped(&rules, tree, event);
    kani::assume(answer == Answer::Stopped);
    let slot = any_seat();
    let (before, after) = (tree.agents[slot], next.agents[slot]);
    kani::assume(at_work(before.phase) && !at_work(after.phase));
    // A thread keeps its seat. A worker loses it, and the app keeps how its work ended.
    let aside = Some(Kept { outcome: after.outcome, reports: false, heard: false, unread: 0 });
    let record = SessionRecord { id: Some(before.id), is_thread: before.durable, aside, is_resolved: false, is_queued: false };
    assert!(after.outcome == Outcome::Stopped, "work that was cut off says that it was stopped");
    assert!(stands_of(&next, record, None) == ThreadStands::Open { status: Status::Idle }, "what was stopped is idle, not resolved");
    assert!(says_of(&next, record, None, kani::any(), kani::any()) == StatusSays::Interrupted, "what was stopped says that it was interrupted");
    kani::cover!(!before.durable);
}

/// Work that the app left in the middle is never without its offer to go on: in every phase of the tree, whenever an
/// agent has work under way and a reason says the app or the project was closed, the offer is there, and whenever a
/// row says "Interrupted when the app closed" it is too. One tap takes the offer away and sets the project going, whatever
/// else stood in the way: only the person's own hold is left. So no row says "Working" in a project that waits for a word
/// nobody gives. The tap loses nothing.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn work_the_app_left_always_has_its_offer() {
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    let left = pause_bit(Pause::Suspended) | pause_bit(Pause::Closed);
    let slot = any_seat();
    let agent = tree.agents[slot];
    // Threads with words that wait for a seat.
    let waiting: u8 = kani::any();
    let offer = go_on_offer(&tree, waiting);
    let suspended = tree.why & left != 0;
    assert!(!(suspended && waiting > 0) || offer > 0, "words that wait for a seat have the offer too, also when nobody is at work");
    assert!(!(suspended && at_work(agent.phase)) || offer > 0, "suspended work always has its offer, in every phase");
    assert!(offer == 0 || suspended, "the offer is only for work that the app left");
    if seated(&agent) {
        let record = record_of(&tree, slot);
        let says = says_of(&tree, record, held_by_an_agent(), kani::any(), kani::any());
        assert!(says != StatusSays::AppClosed || offer > 0 || tree.why & !(left | pause_bit(Pause::Offline) | pause_bit(Pause::Limited)) != 0, "a row that says the app closed has the offer");
        // No row of work under way says the person paused it when only the app left.
        assert!(!(at_work(agent.phase) && tree.why == tree.why & left && suspended) || says == StatusSays::AppClosed);
    }
    // The tap.
    let (mut next, mut lifted) = (tree, 0u16);
    for why in go_on_lifts() {
        board_step(&rules, &mut next, TreeEvent::Resume { why });
        lifted |= pause_bit(why);
    }
    let held = pause_bit(Pause::Held);
    assert!(lifted & held == 0 && go_on_offer(&next, waiting) == 0 && next.why == tree.why & held, "one tap takes the offer and every reason away, but the person's own hold");
    assert!(next.agents[slot].phase == agent.phase && board_fits(&rules, &next), "the tap loses nothing");
    if tree.why & held == 0 && tree.phase == RunPhase::Paused {
        assert!(next.phase == RunPhase::Running, "after the tap the work goes on, unless the project is on hold");
        assert!(!at_work(agent.phase) || !seated(&agent) || stands_of(&next, record_of(&next, slot), None) == ThreadStands::Open { status: Status::Working });
    }
}

/// The seat for a thread that the person wrote in. `Free`: a seat is free, and opening the thread again is not refused
/// for want of room. `MakeRoom`: the named thread can leave, the tree lets it, and then a seat is free. `Wait`: no seat is
/// free, no thread can leave, and so an agent other than the coordinator is at work. Its work ends by the clock (the
/// rules of `due`), and when the last one below a thread has ended, the thread rests and can leave: `seating` says so
/// in the step in which that happens, so the thread that waits is seated at the next free place. While the project was left,
/// nobody is seated: the words that go to the new seat would set everybody going. So where a seat is given, they lift nothing.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_thread_that_waits_gets_the_next_seat() {
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    let slot = any_seat();
    let agent = tree.agents[slot];
    if tree.why & words_end() != 0 {
        assert!(seating(&tree) == Seating::Wait, "no seat is given while the project was left: stopping one thread, or any other step, sets nobody going");
        return;
    }
    match seating(&tree) {
        Seating::Free => {
            let (_, answer) = stepped(&rules, tree, TreeEvent::Reopen { parent: tree.agents[ROOT].id, role: kani::any(), own: kani::any(), local: kani::any(), kept: kani::any() });
            // The tree also says so when it has no number left to give, after four thousand million agents.
            assert!(answer != Answer::Refused { why: Denial::NoRoom } || tree.births == u32::MAX, "with a free seat nothing is refused for want of room");
        }
        Seating::MakeRoom { id } => {
            assert!(makes_room(&tree, id));
            let (next, answer) = stepped(&rules, tree, TreeEvent::Release { agent: id });
            assert!(answer == Answer::Released && seating(&next) == Seating::Free, "a thread that can leave makes room");
            assert!(at_work(next.agents[slot].phase) == at_work(agent.phase), "making room takes nobody from their work");
        }
        Seating::Wait => {
            assert!(slot == ROOT || agent.phase != Phase::Free, "who waits has no free seat");
            assert!(slot == ROOT || !makes_room(&tree, agent.id) || !seated(&agent), "who waits can take nobody's seat");
            let mut works = false;
            let mut other = 1;
            while other < MAXIMUM_AGENTS {
                works |= at_work(tree.agents[other].phase);
                other += 1;
            }
            assert!(works, "a thread waits for a seat only while other work is under way");
        }
    }
    // The step that ends the last work in a seat makes room in the same step: a thread at rest with nothing at work
    // below it never keeps a waiting thread out.
    if slot != ROOT && agent.phase == Phase::Resting && agent.durable && !works_at_or_below(&tree, slot) {
        assert!(seating(&tree) != Seating::Wait);
    }
}

/// After Stop in the project's own conversation, and after its model failed, reports are kept and wake nobody: whatever
/// the host answers, whatever an agent does and whatever the person writes elsewhere, the coordinator rests as it was, and
/// what waits for it is counted and never lost. The person's next words there carry all of it.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_stopped_coordinator_wakes_only_for_the_person() {
    let rules = sound_rules();
    let tree = fitting_board(&rules);
    let root = tree.agents[ROOT];
    kani::assume(rests_halted(&root));
    let event = any_event();
    let (next, _) = stepped(&rules, tree, event);
    let after = next.agents[ROOT];
    if event == (TreeEvent::Said { to: root.id }) {
        assert!(at_work(after.phase) && after.inbox == 0 && after.carries == root.inbox.saturating_add(1), "the person's words wake it, and carry everything that waited");
    } else {
        assert!(after.phase == Phase::Resting && after.outcome == root.outcome, "a stopped coordinator wakes for nobody but the person");
        assert!(after.inbox >= root.inbox, "what waits for a stopped coordinator is never lost");
        assert!(!may_answer(&next, root.id), "a question that was given to it goes to the person, whatever waits for it");
    }
    kani::cover!(after.phase == Phase::Resting && after.inbox > root.inbox && matches!(event, TreeEvent::Reply { .. }));
    kani::cover!(after.phase == Phase::Resting && after.inbox > root.inbox && event == TreeEvent::Copied);
}
