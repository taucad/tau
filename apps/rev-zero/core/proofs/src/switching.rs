//! Which model a thread asks: it changes only when the person asks, their newest instruction wins in whatever order
//! things arrive, a thread changes only its own, and an answer is marked with the model that made it.

use crate::protocol::*;

fn any_project() -> ProjectModels {
    kani::any()
}

fn any_thread() -> ThreadModel {
    kani::any()
}

/// Whether the attempt passes everything that does not depend on the order of things.
fn is_in_order(ask: SwitchAsk) -> bool {
    let allowed = match (ask.by, ask.scope) {
        (Switcher::Person | Switcher::Coordinator, _) => true,
        (Switcher::Thread, SwitchScope::One { is_own }) => is_own,
        _ => false,
    };
    allowed && (ask.by == Switcher::Person || ask.has_quote) && (ask.model == AUTO || ask.is_offered)
}

/// A model changes only on the person's ask. Whenever the model in force for a thread, the one for new threads or the
/// one for all is different after a step, the step was the person's own or stood on words of theirs. Nothing else ever
/// changes it: not a request that is sent, answered or dropped.
#[kani::proof]
fn a_model_changes_only_when_the_person_asks() {
    let (project, thread, ask): (ProjectModels, ThreadModel, SwitchAsk) = (any_project(), any_thread(), kani::any());
    let step = switch_step(project, thread, ask);
    let changed = step.project != project || step.thread != thread;
    assert!(changed == (step.meets == SwitchMeets::Switched) || !changed);
    if changed {
        assert!(step.meets == SwitchMeets::Switched);
        assert!(ask.by == Switcher::Person || ask.has_quote);
        assert!(ask.model == AUTO || ask.is_offered);
        assert!(ask.by != Switcher::Worker);
    }
    if model_in_force(step.project, step.thread) != model_in_force(project, thread) {
        assert!(step.meets == SwitchMeets::Switched && (ask.by == Switcher::Person || ask.has_quote));
    }
    // A request that is sent, answered or dropped changes no choice.
    let flown = flight_step(project, thread, kani::any());
    assert!(flown.thread.chosen == thread.chosen && flown.thread.since == thread.since);
    assert!(model_in_force(project, flown.thread) == model_in_force(project, thread));
}

/// A thread changes only its own model, and a worker none. The coordinator and the person change any, the one for new
/// threads, and all.
#[kani::proof]
fn a_thread_switches_only_itself() {
    let (project, thread, ask): (ProjectModels, ThreadModel, SwitchAsk) = (any_project(), any_thread(), kani::any());
    let step = switch_step(project, thread, ask);
    if ask.by == Switcher::Worker || (ask.by == Switcher::Thread && ask.scope != SwitchScope::One { is_own: true }) {
        assert!(step.meets == SwitchMeets::Stays { why: Unswitched::NotYours });
        assert!(step.project == project && step.thread == thread);
    }
    // A thread never changes what the project says, whatever it asks.
    assert!(ask.by != Switcher::Thread || step.project == project);
    // An agent without words of the person's changes nothing, and is told to suggest it instead.
    if matches!(ask.by, Switcher::Coordinator) && !ask.has_quote {
        assert!(step.meets == SwitchMeets::Stays { why: Unswitched::NotAsked });
    }
}

/// A switch that is taken does what it says, from the next request on: the model in force for the thread, for new
/// threads or for all is the one asked for.
#[kani::proof]
fn a_switch_does_what_it_says() {
    let (project, thread, ask): (ProjectModels, ThreadModel, SwitchAsk) = (any_project(), any_thread(), kani::any());
    let step = switch_step(project, thread, ask);
    if step.meets == SwitchMeets::Switched {
        match ask.scope {
            SwitchScope::One { .. } => {
                assert!(model_in_force(step.project, step.thread) == ask.model && step.project == project);
            }
            SwitchScope::New => {
                assert!(step.project.usual == ask.model && step.thread == thread);
                assert!(model_in_force(step.project, step.thread) == model_in_force(project, thread));
            }
            SwitchScope::All => {
                // Every thread whose own choice is older follows, and a new thread too.
                let other = any_thread();
                assert!(other.since >= ask.said || model_in_force(step.project, other) == ask.model);
                assert!(ask.model == AUTO || start_pick(step.project, kani::any(), 0).chosen == ask.model || step.project.usual_since > ask.said);
            }
        }
        // The request under way is not touched: the change counts from the next one.
        assert!(step.thread.flight == thread.flight);
    }
    // An older instruction never wins over a newer one.
    if matches!(ask.scope, SwitchScope::One { .. }) && ask.said < thread.since.max(project.only_since) {
        assert!(step.meets == SwitchMeets::Stays { why: Unswitched::Older } || !is_in_order(ask));
    }
}

/// The newest instruction wins, in whatever order two of them arrive: the coordinator's switch that stands on an older
/// message and the person's own choice in the menu, an instruction for all threads and one for a single thread. The
/// model in force for the thread, and what the project says, are the same both ways round. Two instructions with the
/// same number for the same thing would be one message that says two things. That cannot be told apart here and the
/// first one taken holds.
#[kani::proof]
fn the_newest_instruction_wins_in_any_order() {
    let (project, thread): (ProjectModels, ThreadModel) = (any_project(), any_thread());
    let (one, other): (SwitchAsk, SwitchAsk) = kani::any();
    let same_thing = matches!((one.scope, other.scope), (SwitchScope::One { .. }, SwitchScope::One { .. }) | (SwitchScope::New, SwitchScope::New) | (SwitchScope::All, SwitchScope::All));
    kani::assume(!(same_thing && one.said == other.said && one.model != other.model));
    let first = switch_step(project, thread, one);
    let first = switch_step(first.project, first.thread, other);
    let second = switch_step(project, thread, other);
    let second = switch_step(second.project, second.thread, one);
    assert!(first.project == second.project);
    assert!(model_in_force(first.project, first.thread) == model_in_force(second.project, second.thread));
    // And when both are in order and for one thread, the one with the higher number is in force.
    let newer = if one.said > other.said { one } else { other };
    let older = if one.said > other.said { other } else { one };
    let both_one = matches!(one.scope, SwitchScope::One { .. }) && matches!(other.scope, SwitchScope::One { .. });
    if both_one && is_in_order(newer) && one.said != other.said && newer.said > thread.since.max(project.only_since) {
        let _ = older;
        assert!(model_in_force(first.project, first.thread) == newer.model);
    }
}

/// A new thread gets a model within what the person allowed: under "use only this" that model, unless the person asked
/// for another one for this very thread since, or said since what new threads get. Otherwise what the agent names, and
/// then what the person said new threads get. Its choice holds until the person says something newer.
#[kani::proof]
fn a_new_thread_starts_within_the_persons_limit() {
    let (project, named, asked): (ProjectModels, u32, u64) = (any_project(), kani::any(), kani::any());
    let thread = start_pick(project, named, asked);
    assert!(thread.flight.is_none());
    assert!(model_in_force(project, thread) == thread.chosen);
    let for_this = named != AUTO && asked > project.only_since;
    match start_limit(project) {
        Some(only) if !for_this => assert!(thread.chosen == only && only != AUTO),
        _ if for_this || named != AUTO => assert!(thread.chosen == named),
        _ => assert!(thread.chosen == project.usual),
    }
    // A later word for all threads still reaches it.
    let later: ProjectModels = kani::any();
    kani::assume(later.only_since > thread.since);
    assert!(model_in_force(later, thread) == later.only);
}

/// An answer is marked with the model that its request was sent to, whatever was switched while it was under way. By
/// induction: a switch leaves the request under way as it is, so the mark of the answer is the model of the send.
#[kani::proof]
fn an_answer_is_marked_with_the_model_that_made_it() {
    let (project, thread, picked): (ProjectModels, ThreadModel, u32) = (any_project(), any_thread(), kani::any());
    let sent = flight_step(project, thread, FlightEvent::Sent { picked });
    let model = model_asked(project, thread, picked);
    assert!(sent.asks == Some(model) && sent.thread.flight == Some(model) && sent.made_by.is_none());
    // A chosen model is asked, and the app picks only where the choice was left to it.
    assert!(model == picked || (model == model_in_force(project, thread) && !app_may_pick(project, thread)));
    // Any switch meanwhile, by anybody, for anything.
    let step = switch_step(project, sent.thread, kani::any());
    assert!(step.thread.flight == Some(model));
    let answered = flight_step(step.project, step.thread, FlightEvent::Answered);
    assert!(answered.made_by == Some(model) && answered.thread.flight.is_none());
    // An answer to a request that was dropped is marked with nothing, so it is not taken.
    let dropped = flight_step(step.project, step.thread, FlightEvent::Dropped);
    assert!(flight_step(step.project, dropped.thread, FlightEvent::Answered).made_by.is_none());
}

/// What one model thought is never sent to another as its own thinking. The thought goes back only when the answer is
/// marked with the very model that is asked now. After a switch it is left out, or stands as plain words for the
/// suppliers that tie it to nothing.
#[kani::proof]
fn no_thought_goes_to_another_model_as_its_own() {
    let (made_by, asked): (Option<u32>, u32) = kani::any();
    let (kind, fits, whole, needed): (ThoughtKind, bool, bool, bool) = kani::any();
    let own = thought_is_own(made_by, asked);
    assert!(!own || made_by == Some(asked));
    if replay_thought(kind, own, fits, whole, needed) == Replayed::Sent {
        assert!(made_by == Some(asked) && asked != AUTO);
    }
    // The mistake this rules out: marking an answer with the model in force when it arrives.
    let (project, thread, picked, ask): (ProjectModels, ThreadModel, u32, SwitchAsk) = (any_project(), any_thread(), kani::any(), kani::any());
    let sent = flight_step(project, thread, FlightEvent::Sent { picked });
    let step = switch_step(project, sent.thread, ask);
    let answered = flight_step(step.project, step.thread, FlightEvent::Answered);
    let next = model_asked(step.project, answered.thread, picked);
    if thought_is_own(answered.made_by, next) {
        assert!(sent.asks == Some(next));
    }
}

/// The app takes another model by itself only where the person left the choice to it. A model that they chose is asked
/// until they say otherwise, also when it fails.
#[kani::proof]
fn a_chosen_model_is_never_changed_behind_the_persons_back() {
    let (project, thread, picked): (ProjectModels, ThreadModel, u32) = (any_project(), any_thread(), kani::any());
    let chosen = model_in_force(project, thread);
    assert!(app_may_pick(project, thread) == (chosen == AUTO));
    assert!(chosen == AUTO || model_asked(project, thread, picked) == chosen);
}
