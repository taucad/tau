//! What the host owes the tree of agents, and by when. An answer that does not come in its time is given here instead, so
//! no agent waits for ever for a kernel, a check or a model.
//!
//! [`due_step`] is the step of the tree with its clock. It keeps the time left for every seat that is owed something, and
//! takes the time that passed off all of them. When a seat's time is over it gives the tree the answer that says "this did
//! not come", and tells the host whose it was. The host cannot forget a deadline, because it has none to keep.
//!
//! The same thing asked for again, as when a change lands during a check, starts no new time. That is what makes the wait
//! end whatever else happens: see `specs/agents/AgentRuns.lean`.

use super::*;

/// The most time that one tick may take off, in milliseconds. An app that was asleep, or held by a debugger, does not spend
/// everybody's time at once.
pub const TICK_MOST: u32 = 2_000;

/// How long the host has for what it owes, in milliseconds. It is known when the step begins. `tries` counts the requests
/// that failed.
pub fn time_for(owed: Owed, tries: u8) -> u32 {
    match owed {
        Owed::Nothing => 0,
        // The connection has shorter limits of its own for a model that says nothing. A long answer may take this long.
        Owed::Reply => 1_800_000,
        // For all the tools of one answer together.
        Owed::Tools => 600_000,
        Owed::Check => 300_000,
        Owed::Timer => seconds_until_retry(tries) * 1_000 + 5_000,
    }
}

/// What one seat is owed, and the time left for it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Due {
    pub owed: Owed,
    pub left: u32,
}

const NOTHING: Due = Due { owed: Owed::Nothing, left: 0 };

/// The tree with its clock.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Timed {
    pub tree: Board,
    pub dues: [Due; MAXIMUM_AGENTS],
}

/// A time that ran out. The answer was given to the tree already. What is left for the host is to say so and to stop
/// working on it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Late {
    pub agent: u8,
    pub ticket: u32,
    pub owed: Owed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TimedEvent {
    /// The app ran for this many milliseconds since the last tick.
    Tick { passed: u32 },
    Tree { event: TreeEvent },
}

/// The answer that is given when what was owed did not come.
fn instead(late: Late) -> TreeEvent {
    let Late { agent, ticket, owed } = late;
    match owed {
        Owed::Reply => TreeEvent::Failed { agent, ticket, failure: Failure::Transient },
        Owed::Tools => TreeEvent::ToolsDone { agent, ticket, wait: false },
        Owed::Check => TreeEvent::Checked { agent, ticket, verdict: Verdict::Unchecked },
        Owed::Timer | Owed::Nothing => TreeEvent::TimerFired { agent, ticket },
    }
}

/// The seat that an answer of the host is for.
fn answered(event: TreeEvent) -> Option<u8> {
    match event {
        TreeEvent::Reply { agent, .. }
        | TreeEvent::Failed { agent, .. }
        | TreeEvent::TimerFired { agent, .. }
        | TreeEvent::ToolsDone { agent, .. }
        | TreeEvent::Checked { agent, .. } => Some(agent),
        _ => None,
    }
}

/// The time that every seat has after a step of the tree. Only an answer that was taken, or something else that is owed,
/// starts a new time.
fn times(state: &mut Timed, event: TreeEvent, answer: Answer) {
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        let now = owed(&state.tree, slot);
        let is_answered = answer == Answer::Accepted && answered(event) == Some(slot as u8);
        if now != state.dues[slot].owed || is_answered {
            state.dues[slot] = Due { owed: now, left: time_for(now, state.tree.agents[slot].retries) };
        }
        slot += 1;
    }
}

/// Take the time that passed off every seat, and name the first whose time is over.
pub fn overdue(state: &mut Timed, passed: u32) -> Option<Late> {
    let passed = if passed < TICK_MOST { passed } else { TICK_MOST };
    let mut late = None;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        let due = &mut state.dues[slot];
        due.left = due.left.saturating_sub(passed);
        if due.owed != Owed::Nothing && due.left == 0 && late.is_none() {
            late = Some(Late { agent: slot as u8, ticket: state.tree.agents[slot].ticket, owed: due.owed });
        }
        slot += 1;
    }
    late
}

/// One step of the tree with its clock. One time that ran out is dealt with in each tick, so the host ticks again, with no
/// time passed, until none is late.
pub fn due_step(rules: &Rules, state: &mut Timed, event: TimedEvent) -> (Answer, Option<Late>) {
    let (event, late) = match event {
        TimedEvent::Tree { event } => (event, None),
        TimedEvent::Tick { passed } => match overdue(state, passed) {
            Some(late) => (instead(late), Some(late)),
            None => return (Answer::Accepted, None),
        },
    };
    let answer = board_step(rules, &mut state.tree, event);
    times(state, event, answer);
    (answer, late)
}

/// The least time left of all that the tree is owed.
pub fn soonest(state: &Timed) -> u32 {
    let mut least = u32::MAX;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        let due = state.dues[slot];
        if due.owed != Owed::Nothing && due.left < least {
            least = due.left;
        }
        slot += 1;
    }
    least
}

/// Whether every seat has a time for what it is owed, and none has more than there is for that.
pub fn times_fit(state: &Timed) -> bool {
    let mut fit = true;
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        let due = state.dues[slot];
        fit &= due.owed == owed(&state.tree, slot) && due.left <= time_for(due.owed, state.tree.agents[slot].retries);
        slot += 1;
    }
    fit
}

/// What the host gets back from a step: [`TreeStep`] with the clock.
#[derive(Clone, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TimedStep {
    pub next: Tree,
    pub dues: Vec<Due>,
    pub answer: Answer,
    pub late: Option<Late>,
}

/// [`due_step`] for the host, which keeps the times beside the tree while the project is open. A tree without them, as one
/// that was read from disk, gets the full time for all that it is owed.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tree_timed_step(topology: &Topology, tree: Tree, dues: Vec<Due>, event: TimedEvent) -> TimedStep {
    let Some(tree_now) = Board::of(&tree) else {
        return TimedStep { next: tree, dues: Vec::new(), answer: Answer::Ignored, late: None };
    };
    let mut state = Timed { tree: tree_now, dues: [NOTHING; MAXIMUM_AGENTS] };
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        let now = owed(&state.tree, slot);
        let whole = Due { owed: now, left: time_for(now, state.tree.agents[slot].retries) };
        state.dues[slot] = dues.get(slot).filter(|due| due.owed == now).map_or(whole, |due| Due { owed: now, left: due.left.min(whole.left) });
        slot += 1;
    }
    let (answer, late) = due_step(&Rules::usable(topology), &mut state, event);
    TimedStep { next: state.tree.tree(), dues: state.dues.to_vec(), answer, late }
}

/// What an agent reads in place of the result of a tool that did not end in time. `has_begun` says whether it was at it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn late_tool(has_begun: bool) -> String {
    let minutes = time_for(Owed::Tools, 0) / 60_000;
    let how = if has_begun {
        "This one was still going, so it was stopped. What it was to change may or may not be in the model: read the model before you go on"
    } else {
        "This one was not begun, so nothing was changed by it"
    };
    format!(
        "Not finished: the tools of one answer have {minutes} minutes together. {how}. Do not ask for the same again as it was. Make the part it works on simpler, or ask for less at once."
    )
}

/// What an agent reads when the check of the model did not end in time.
#[cfg_attr(not(kani), uniffi::export)]
pub fn late_check() -> String {
    let minutes = time_for(Owed::Check, 0) / 60_000;
    format!(
        "The check did not finish in {minutes} minutes, so nothing is known about the model as it is now. A part of it takes very long to work out. Make the part you changed last simpler, or say plainly that the model was not checked."
    )
}

/// What the person reads when a turn ends with that.
#[cfg_attr(not(kani), uniffi::export)]
pub fn late_check_told() -> String {
    format!("Rev0 could not check the model in {} minutes. A part of it takes very long to work out.", time_for(Owed::Check, 0) / 60_000)
}
