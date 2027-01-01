//! Proofs for the clock of the tree of agents. As in `agents`, each starts from any tree that fits, under any topology
//! the machine can count, with any time left for every seat.
//!
//! Together they are the premise `nears` of `specs/agents/AgentRuns.lean`: while the tree runs, a calm event that leaves
//! as much to do leaves no more time than there was, less the time it says has passed. The answers that the host owes are
//! not here, because `agents` proves that each one that is taken leaves less to do, and a stale one changes nothing.

use crate::agents::{any_event, any_pause, any_seat, at_work, fitting_board, is_owed, rank, sound_rules, under, weight};
use crate::protocol::*;

/// Any times that a tree may have.
fn any_timed(tree: Board) -> Timed {
    let mut dues = [Due { owed: Owed::Nothing, left: 0 }; MAXIMUM_AGENTS];
    let mut slot = 0;
    while slot < MAXIMUM_AGENTS {
        dues[slot] = Due { owed: owed(&tree, slot), left: kani::any() };
        slot += 1;
    }
    let state = Timed { tree, dues };
    kani::assume(times_fit(&state));
    state
}

/// The answer that a time that ran out stands for, as the host would have given it.
fn stands_for(late: Late) -> TreeEvent {
    let Late { agent, ticket, owed } = late;
    match owed {
        Owed::Reply => TreeEvent::Failed { agent, ticket, failure: Failure::Transient },
        Owed::Tools => TreeEvent::ToolsDone { agent, ticket, wait: false },
        Owed::Check => TreeEvent::Checked { agent, ticket, verdict: Verdict::Unchecked },
        _ => TreeEvent::TimerFired { agent, ticket },
    }
}

/// What a tick finds. Either no time is over, and everybody has the time that passed less. Or it is one that the host owes
/// now, so what `agents` proves of every owed answer holds of the one that is given instead: it is taken, and leaves less
/// to do.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_tick_nears_the_end() {
    let tree = fitting_board(&sound_rules());
    let mut state = any_timed(tree);
    let before = state;
    let passed: u32 = kani::any();
    let took = passed.min(TICK_MOST);
    let late = overdue(&mut state, passed);
    assert!(state.tree == tree, "looking at the clock changes nothing in the tree");
    let slot = any_seat();
    let (was, is) = (before.dues[slot], state.dues[slot]);
    match late {
        Some(late) => {
            assert!(is_owed(&tree, stands_for(late)), "what is given when a time is over is an answer that the host owes now");
            assert!(before.dues[usize::from(late.agent)].left <= took, "no answer is given before its time is over");
        }
        None => {
            assert!(is.owed == was.owed && (was.owed == Owed::Nothing || (is.left > 0 && is.left + took == was.left)), "time that passed is taken off everybody's");
            assert!(times_fit(&state), "every seat still has a time for what it is owed");
            assert!(tree.phase != RunPhase::Running || (soonest(&state) < u32::MAX && soonest(&state) + took <= soonest(&before)), "time is never given back: a tick brings the end nearer");
        }
    }
}

/// After any event at all, whoever is owed something has a time for it, and none has more than was known when it began.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_time_is_known() {
    let rules = sound_rules();
    let mut state = any_timed(fitting_board(&rules));
    let event = if kani::any() { TimedEvent::Tick { passed: kani::any() } } else { TimedEvent::Tree { event: any_event() } };
    let _ = due_step(&rules, &mut state, event);
    assert!(times_fit(&state), "whoever is owed something has a time for it, which was known when it began");
}

/// While the tree runs, a calm event that leaves as much to do leaves no more time than there was.
fn gives_no_time_back(event: TreeEvent) {
    let rules = sound_rules();
    let mut state = any_timed(fitting_board(&rules));
    kani::assume(state.tree.phase == RunPhase::Running);
    let before = state;
    let _ = due_step(&rules, &mut state, TimedEvent::Tree { event });
    assert!(rank(&state.tree) != rank(&before.tree) || soonest(&state) <= soonest(&before), "time is never given back: asking again starts no new time");
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_landed_change_gives_no_time_back() {
    gives_no_time_back(TreeEvent::Landed { copy: kani::any() });
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_tool_result_gives_no_time_back() {
    gives_no_time_back(TreeEvent::ToolResult { agent: kani::any(), ticket: kani::any(), failed: kani::any(), changed: kani::any() });
}

/// One that is stopped leaves less to do, so its time is no matter. [`rank`] is a sum over the seats. The first of those
/// that were at work at the place that is stopped or below it, and the one that hears of it, have less to do together, and
/// nobody else has more. Adding up the eight seats here instead takes hours.
fn a_stop_leaves_less(event: TreeEvent, id: u32) {
    let rules = sound_rules();
    let mut state = any_timed(fitting_board(&rules));
    kani::assume(state.tree.phase == RunPhase::Running);
    let before = state;
    let (answer, _) = due_step(&rules, &mut state, TimedEvent::Tree { event });
    let (tree, next) = (&before.tree, &state.tree);
    if answer != Answer::Stopped {
        assert!(state == before, "time is never given back: what is not stopped keeps its time");
        return;
    }
    let mut target = 0;
    while target < MAXIMUM_AGENTS && !(tree.agents[target].id == id && tree.agents[target].phase != Phase::Free) {
        target += 1;
    }
    assert!(target < MAXIMUM_AGENTS);
    let mut busy = 0;
    while busy < MAXIMUM_AGENTS && !(at_work(tree.agents[busy].phase) && (busy == target || under(&tree.agents[busy], target, busy))) {
        busy += 1;
    }
    assert!(busy < MAXIMUM_AGENTS, "only one that is at work, or has somebody at work below it, is stopped");
    let parent = usize::from(tree.agents[target].parent);
    let together = |board: &Board| weight(&board.agents[busy]) + if parent == busy { 0 } else { weight(&board.agents[parent]) };
    assert!(next.phase != RunPhase::Running || together(next) < together(tree), "a stop leaves less to do for those it is about");
    let other = any_seat();
    assert!(other == busy || other == parent || weight(&next.agents[other]) <= weight(&tree.agents[other]), "a stop gives nobody else more to do");
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn an_agent_that_is_stopped_gives_no_time_back() {
    let id = kani::any();
    a_stop_leaves_less(TreeEvent::StopAgent { by: kani::any(), ticket: kani::any(), agent: id }, id);
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_stop_by_the_person_gives_no_time_back() {
    let id = kani::any();
    a_stop_leaves_less(TreeEvent::StopOne { agent: id }, id);
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_thread_that_is_resolved_gives_no_time_back() {
    gives_no_time_back(TreeEvent::Resolve { by: kani::any(), ticket: kani::any(), agent: kani::any(), asked: kani::any() });
}

/// The person's own resolve: as [`a_stop_leaves_less`], and where nobody at or below the thread was at work, nobody's time
/// changes. Comparing the ranks of all eight seats, as [`gives_no_time_back`] does, does not end in the time there is.
#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_thread_the_person_resolves_gives_no_time_back() {
    let id: u32 = kani::any();
    let rules = sound_rules();
    let mut state = any_timed(fitting_board(&rules));
    kani::assume(state.tree.phase == RunPhase::Running);
    let before = state;
    let (answer, _) = due_step(&rules, &mut state, TimedEvent::Tree { event: TreeEvent::ResolveOne { agent: id } });
    let (tree, next) = (&before.tree, &state.tree);
    if answer != Answer::Released {
        assert!(state == before, "time is never given back: what is not resolved keeps its time");
        return;
    }
    let mut target = 0;
    while target < MAXIMUM_AGENTS && !(tree.agents[target].id == id && tree.agents[target].phase != Phase::Free) {
        target += 1;
    }
    assert!(target < MAXIMUM_AGENTS);
    let mut busy = 0;
    while busy < MAXIMUM_AGENTS && !(at_work(tree.agents[busy].phase) && (busy == target || under(&tree.agents[busy], target, busy))) {
        busy += 1;
    }
    let other = any_seat();
    if busy == MAXIMUM_AGENTS {
        assert!(state.dues[other] == before.dues[other], "time is never given back: a thread at rest that leaves changes nobody's time");
        return;
    }
    let parent = usize::from(tree.agents[target].parent);
    let together = |board: &Board| weight(&board.agents[busy]) + if parent == busy { 0 } else { weight(&board.agents[parent]) };
    assert!(next.phase != RunPhase::Running || together(next) < together(tree), "a resolve leaves less to do for those it is about");
    assert!(other == busy || other == parent || weight(&next.agents[other]) <= weight(&tree.agents[other]), "a resolve gives nobody else more to do");
    kani::cover!(next.phase == RunPhase::Running && parent != busy);
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn a_seat_that_is_left_gives_no_time_back() {
    gives_no_time_back(TreeEvent::Release { agent: kani::any() });
}

#[kani::proof]
#[kani::solver(kissat)]
#[kani::unwind(13)]
fn nothing_else_gives_time_back() {
    let (agent, ticket): (u8, u32) = (kani::any(), kani::any());
    gives_no_time_back(match kani::any::<u8>() {
        0 => TreeEvent::Ask { by: agent, ticket },
        1 => TreeEvent::Stop,
        2 => TreeEvent::Interrupt { why: any_pause() },
        _ => TreeEvent::Reopen { parent: kani::any(), role: kani::any(), own: kani::any(), local: kani::any(), kept: kani::any() },
    });
}
