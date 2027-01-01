//! Which model a thread asks: there is one truth, it changes only when the person asks, their newest instruction wins in
//! whatever order things arrive, a refused attempt ends in a question to them, a thread changes only its own, and an
//! answer is marked with the model that made it.

use crate::protocol::*;

fn any_project() -> ProjectModels {
    kani::any()
}

fn any_thread() -> ThreadModel {
    kani::any()
}

/// A record whose numbers are as the rules leave them.
fn fit_pair() -> (ProjectModels, ThreadModel) {
    let (project, thread) = (any_project(), any_thread());
    kani::assume(models_fit(project, thread));
    (project, thread)
}

/// An agent's attempt that stands on a counted message and asks for a model that there is.
fn is_in_order(project: ProjectModels, ask: SwitchAsk) -> bool {
    let allowed = match (ask.by, ask.scope) {
        (Switcher::Person | Switcher::Coordinator, _) => true,
        (Switcher::Thread, SwitchScope::One { is_own }) => is_own,
        _ => false,
    };
    let asked = ask.by == Switcher::Person || (ask.said != 0 && ask.said <= project.said);
    allowed && asked && (ask.model.is_none_or(|model| model == AUTO) || ask.is_offered)
}

/// A model changes only on the person's ask. Whenever a record is different after a step, the step was the person's own
/// or stood on a message of theirs that was counted. Nothing else ever changes one: not a request that is sent, answered,
/// failed or dropped, and not the counting of a message.
#[kani::proof]
fn a_model_changes_only_when_the_person_asks() {
    let ((project, thread), ask): ((ProjectModels, ThreadModel), SwitchAsk) = (fit_pair(), kani::any());
    let step = switch_step(project, thread, ask);
    let counted = ProjectModels { said: step.project.said, ..project };
    if step.project != counted || step.thread != thread {
        assert!(matches!(step.meets, SwitchMeets::Switched | SwitchMeets::Waits));
        assert!(is_in_order(project, ask));
        assert!(ask.by != Switcher::Worker);
    }
    // Only the person's own hand is counted here. An agent's call gets no number of its own.
    assert!(step.project.said == project.said || ask.by == Switcher::Person);
    if model_in_force(step.project, step.thread) != model_in_force(project, thread) {
        assert!(matches!(step.meets, SwitchMeets::Switched | SwitchMeets::Waits) && is_in_order(project, ask));
    }
    // A request that is sent, answered, failed or dropped changes no choice, and neither does a message.
    let flown = flight_step(project, thread, kani::any());
    assert!(flown.thread.chosen == thread.chosen && flown.thread.since == thread.since);
    assert!(model_in_force(project, flown.thread) == model_in_force(project, thread));
    assert!(model_in_force(said_next(project), thread) == model_in_force(project, thread));
}

/// Who has a record and who may ask (`model_record`), held against the rule: a thread changes only its own model, and a
/// worker none. The coordinator and the person change any, the project's, and all.
#[kani::proof]
fn a_thread_switches_only_itself() {
    let (project, thread, ask): (ProjectModels, ThreadModel, SwitchAsk) = (any_project(), any_thread(), kani::any());
    let step = switch_step(project, thread, ask);
    let record = model_record(ask.by);
    let is_own = ask.scope == SwitchScope::One { is_own: true };
    if !(if is_own { record.switches_own } else { record.switches_others }) {
        assert!(step.meets == SwitchMeets::Stays { why: Unswitched::NotYours });
        assert!(step.project == project && step.thread == thread);
    } else {
        assert!(step.meets != SwitchMeets::Stays { why: Unswitched::NotYours });
    }
    // A thread never changes what the project says, whatever it asks.
    assert!(ask.by != Switcher::Thread || step.project == project);
    // An agent without a message of the person's changes nothing.
    if ask.by == Switcher::Coordinator && (ask.said == 0 || ask.said > project.said) {
        assert!(step.meets == SwitchMeets::Stays { why: Unswitched::NotAsked });
    }
    // A worker has no record, and "only this" reaches it through its starter: it asks what its starter asks.
    assert!(!model_record(Switcher::Worker).has_record && model_record(Switcher::Worker).is_covered);
}

/// A switch that is taken does what it says, from the next request on. For one thread: its model, or the project's when
/// it gave its own choice up. For the project: every thread that has no choice of its own, and no limit hides it. For
/// all: every thread, over its own choice. The request under way is not touched.
#[kani::proof]
fn a_switch_does_what_it_says() {
    let ((project, thread), ask): ((ProjectModels, ThreadModel), SwitchAsk) = (fit_pair(), kani::any());
    // Fewer than 2^64 instructions were given: the next one has a number of its own.
    kani::assume(project.said < u64::MAX);
    let step = switch_step(project, thread, ask);
    assert!(models_fit(step.project, step.thread));
    assert!(step.thread.flight == thread.flight);
    let other = any_thread();
    kani::assume(models_fit(project, other));
    if step.meets == SwitchMeets::Switched {
        match ask.scope {
            SwitchScope::One { .. } => {
                assert!(model_in_force(step.project, step.thread) == ask.model.unwrap_or(project.usual));
                assert!(step.project == ProjectModels { said: step.project.said, ..project });
            }
            SwitchScope::Project => {
                let model = ask.model.unwrap_or(AUTO);
                assert!(step.project.usual == model && step.thread == thread && step.project.only == AUTO);
                assert!(other.chosen.is_some() || model_in_force(step.project, other) == model);
                // A choice of its own is left alone.
                assert!(other.chosen.is_none() || model_in_force(step.project, other) == other.chosen.unwrap_or(AUTO));
            }
            SwitchScope::All => match ask.model {
                Some(model) if model != AUTO => {
                    // Every thread follows, but one whose own choice the person made later still.
                    assert!(step.project.usual == model && step.project.only == model);
                    assert!(model_in_force(step.project, other) == model || other.since >= step.project.only_since);
                    assert!(ask.by != Switcher::Person || model_in_force(step.project, other) == model);
                    assert!(model_in_force(step.project, start_pick(step.project, kani::any(), 0)) == model);
                }
                // "Any model again": each thread has its own choice back, or follows the project.
                _ => assert!(model_in_force(step.project, other) == other.chosen.unwrap_or(step.project.usual)),
            },
        }
    }
    // Written down under a newer "only this": the limit holds, and the choice is there for when it is lifted.
    if step.meets == SwitchMeets::Waits && ask.scope == SwitchScope::All {
        // "Only this" that arrives after the word that lifted it: the project's model, and no limit.
        assert!(step.project.usual == ask.model.unwrap_or(AUTO) && step.project.only == project.only && project.only_since >= ask.said);
    }
    if step.meets == SwitchMeets::Waits && ask.scope != SwitchScope::All {
        assert!(matches!(ask.scope, SwitchScope::One { .. }) && step.thread.chosen == ask.model);
        assert!(model_in_force(step.project, step.thread) == project.only && project.only_since > ask.said);
        let lifted = switch_step(step.project, step.thread, SwitchAsk { by: Switcher::Person, scope: SwitchScope::All, model: None, said: 0, is_offered: true });
        assert!(model_in_force(lifted.project, lifted.thread) == ask.model.unwrap_or(lifted.project.usual));
    }
}

/// The person's own hand always counts, whatever the records say: also records from a file with numbers that no rule
/// would write, also when the count is at its top. Their choice for one thread is in force for it at once unless they
/// have said "only this" (then it waits, and the menu says so); their choice for the project and for all is in force.
#[kani::proof]
fn the_persons_own_hand_always_counts() {
    let (project, thread, scope, model, said): (ProjectModels, ThreadModel, SwitchScope, Option<u32>, u64) = kani::any();
    let ask = SwitchAsk { by: Switcher::Person, scope, model, said, is_offered: true };
    let step = switch_step(project, thread, ask);
    assert!(matches!(step.meets, SwitchMeets::Switched | SwitchMeets::Waits));
    match scope {
        SwitchScope::One { .. } => assert!(step.thread.chosen == model),
        SwitchScope::Project => assert!(step.project.usual == model.unwrap_or(AUTO) && step.project.only == AUTO),
        SwitchScope::All => assert!(step.project.only == model.unwrap_or(AUTO)),
    }
    // With records that were put right, and room to count, a choice for one thread is in force unless a limit holds.
    let mended = project_models_mended(project, kani::any());
    let own = thread_model_mended(mended, thread);
    assert!(models_fit(mended, own));
    if mended.said < u64::MAX {
        let step = switch_step(mended, own, ask);
        if matches!(scope, SwitchScope::One { .. }) {
            assert!(step.meets == SwitchMeets::Switched && model_in_force(step.project, step.thread) == model.unwrap_or(mended.usual));
        }
        assert!(step.meets == SwitchMeets::Switched);
    }
    // The number that an agent or a file gives with the person's hand is not looked at.
    let again = switch_step(project, thread, SwitchAsk { said: kani::any(), ..ask });
    assert!(again.project == switch_step(project, thread, ask).project && again.thread == switch_step(project, thread, ask).thread);
}

/// The newest instruction wins, in whatever order two calls of agents arrive that stand on different messages: for one
/// thread, for the project, for all, in any mix. The records are the same both ways round. So are they for one message
/// that says something for one thread and something else for the project or for all. Two instructions with the same
/// number for the same thing, or one message that sets the project's model and "only this" to different models, would be
/// one message that says two things: there the first call that arrives stands.
#[kani::proof]
fn the_newest_instruction_wins_in_any_order() {
    let ((project, thread), (one, other)): ((ProjectModels, ThreadModel), (SwitchAsk, SwitchAsk)) = (fit_pair(), kani::any());
    kani::assume(one.by != Switcher::Person && other.by != Switcher::Person);
    let is_one = |ask: SwitchAsk| matches!(ask.scope, SwitchScope::One { .. });
    kani::assume(one.said != other.said || is_one(one) != is_one(other));
    let first = switch_step(project, thread, one);
    let first = switch_step(first.project, first.thread, other);
    let second = switch_step(project, thread, other);
    let second = switch_step(second.project, second.thread, one);
    assert!(first.project == second.project && first.thread == second.thread);
    // And of two for one thread that are both in order, the one with the higher number is the thread's choice.
    let newer = if one.said > other.said { one } else { other };
    if is_one(one) && is_one(other) && is_in_order(project, newer) && newer.said > thread.since {
        assert!(first.thread.chosen == newer.model && first.thread.since == newer.said);
    }
    kani::cover!(first.project != project && first.thread != thread);
}

/// The same attempt a second time changes nothing, whoever makes it, unless it is the person's hand, which is a new
/// instruction each time and still leaves every model as the first made it.
#[kani::proof]
fn a_switch_run_again_changes_nothing() {
    let ((project, thread), ask): ((ProjectModels, ThreadModel), SwitchAsk) = (fit_pair(), kani::any());
    let once = switch_step(project, thread, ask);
    let twice = switch_step(once.project, once.thread, ask);
    if ask.by != Switcher::Person {
        assert!(twice.project == once.project && twice.thread == once.thread);
        assert!(once.meets != SwitchMeets::Switched || matches!(twice.meets, SwitchMeets::Already));
    }
    assert!(model_in_force(twice.project, twice.thread) == model_in_force(once.project, once.thread) || once.project.said == u64::MAX);
    kani::cover!(once.meets == SwitchMeets::Switched && ask.by == Switcher::Coordinator);
}

/// A new thread starts with what the person said. Under "only this" it asks that model. Where they chose a model for the
/// project it asks that one, whatever its starter wishes without words of theirs. Only where they left the choice to the
/// app does the starter's wish count. What they asked for this very thread counts before all of it when it is their
/// newest word, and in either order with an "only this" of the same message.
#[kani::proof]
fn a_new_thread_starts_with_what_the_person_said() {
    let ((project, _), named, asked): ((ProjectModels, ThreadModel), u32, u64) = (fit_pair(), kani::any(), kani::any());
    let thread = start_pick(project, named, asked);
    assert!(thread.flight.is_none() && models_fit(project, thread));
    let model = model_in_force(project, thread);
    let for_this = named != AUTO && asked != 0 && asked <= project.said && asked >= project.only_since;
    if for_this {
        assert!(model == named && thread.since == asked);
    } else if project.only != AUTO {
        assert!(model == project.only && thread.chosen.is_none());
    } else if project.usual != AUTO {
        assert!(model == project.usual && thread.chosen.is_none());
    } else {
        assert!(model == named);
    }
    // One message: "only X, but Y for the layout", where the layout is a thread that is started now. The call for all
    // and the start arrive in either order, and the thread asks Y both times.
    let (only, said): (u32, u64) = kani::any();
    kani::assume(named != AUTO && only != AUTO && said != 0 && said <= project.said && said > project.only_since);
    let all = SwitchAsk { by: Switcher::Coordinator, scope: SwitchScope::All, model: Some(only), said, is_offered: true };
    let early = start_pick(project, named, said);
    let after = switch_step(project, early, all);
    assert!(model_in_force(after.project, after.thread) == named);
    let before = switch_step(project, thread_model_initial(), all);
    assert!(before.meets == SwitchMeets::Switched);
    let late = start_pick(before.project, named, said);
    assert!(model_in_force(before.project, late) == named && late == early);
    // A later word for all threads still reaches it.
    let later = switch_step(after.project, late, SwitchAsk { by: Switcher::Person, scope: SwitchScope::All, model: Some(only), said: 0, is_offered: true });
    assert!(project.said == u64::MAX || model_in_force(later.project, late) == only);
}

/// A refusal never ends in silence. Whenever an agent that the person can write to is refused, the person is asked, and
/// the choice they tap is their own instruction: it is taken, whatever was refused before, as long as the model is one
/// that there is. A worker has no conversation to ask in, and nothing it asks changes a model.
#[kani::proof]
fn a_refused_switch_is_asked_and_the_tap_counts() {
    let ((project, thread), ask): ((ProjectModels, ThreadModel), SwitchAsk) = (fit_pair(), kani::any());
    kani::assume(project.said < u64::MAX);
    let step = switch_step(project, thread, ask);
    let is_refused = matches!(step.meets, SwitchMeets::Stays { .. });
    assert!(switch_asks(ask.by, step.meets) == (is_refused && matches!(ask.by, Switcher::Coordinator | Switcher::Thread)));
    if switch_asks(ask.by, step.meets) {
        assert!(step.project == project && step.thread == thread);
        let tap = switch_step(step.project, step.thread, SwitchAsk { by: Switcher::Person, is_offered: true, ..ask });
        assert!(tap.meets == SwitchMeets::Switched);
        match ask.scope {
            SwitchScope::One { .. } => assert!(model_in_force(tap.project, tap.thread) == ask.model.unwrap_or(project.usual)),
            SwitchScope::Project => assert!(tap.project.usual == ask.model.unwrap_or(AUTO)),
            SwitchScope::All => assert!(tap.project.only == ask.model.unwrap_or(AUTO)),
        }
    }
    // What is taken is said in the thread whose model changed, and where the person asked. What is not taken says nothing.
    let (before, after, here): (u32, u32, bool) = kani::any();
    assert!(says_model(before, after, here, step.meets) == (step.meets == SwitchMeets::Switched && (before != after || here)));
    kani::cover!(switch_asks(ask.by, step.meets) && step.meets == SwitchMeets::Stays { why: Unswitched::Older });
}

/// Which message an agent stands on. With a number it is that message and no other, and only if it holds the words.
/// Without one it is the oldest that holds them, so a later message that repeats them gives no newer number. Words count
/// as a quote only when they are the whole message or at least three words of it.
#[kani::proof]
#[kani::unwind(5)]
fn a_quote_names_one_message() {
    let written: [SaidOnce; 3] = kani::any();
    let named: Option<u64> = kani::any();
    let found = quote_found(&written, named);
    match found {
        Some(number) => {
            assert!(number != 0 && written.iter().any(|one| one.number == number && one.holds));
            assert!(named.is_none_or(|named| named == number));
            // No older message holds the words too.
            assert!(named.is_some() || !written.iter().any(|one| one.holds && one.number != 0 && one.number < number));
        }
        None => assert!(!written.iter().any(|one| one.holds && one.number != 0 && named.is_none_or(|named| named == one.number))),
    }
    let (quoted, all, is_there): (u32, u32, bool) = kani::any();
    let counts = quote_counts(quoted, all, is_there);
    assert!(!counts || (is_there && quoted > 0 && (quoted >= 3 || quoted == all)));
    // "ok" out of a longer message carries nothing.
    assert!(!(quoted < 3 && quoted != all && counts));
    kani::cover!(found.is_some() && named.is_none());
}

/// A record from a file is put right, whatever it says: afterwards no instruction is newer than the count, an older
/// project's messages are counted, and nothing is under way. Counting a message and every switch keep it so.
#[kani::proof]
fn a_record_from_a_file_is_put_right() {
    let (project, thread, messages): (ProjectModels, ThreadModel, u64) = kani::any();
    let mended = project_models_mended(project, messages);
    let own = thread_model_mended(mended, thread);
    assert!(models_fit(mended, own) && mended.said >= messages && own.flight.is_none());
    assert!(own.chosen == thread.chosen && (mended.only == project.only || mended.only == AUTO) && (mended.usual == project.usual || mended.usual == mended.only));
    // A record that fits is left as it is.
    if models_fit(project, thread) && project.said >= messages {
        assert!(mended == project && own == ThreadModel { flight: None, ..thread });
    }
    let step = switch_step(mended, own, kani::any());
    assert!(models_fit(step.project, step.thread));
    assert!(models_fit(said_next(mended), own));
    assert!(models_fit(project_models_initial(), thread_model_initial()));
}

/// An answer is marked with the model that its request was sent to, whatever was switched while it was under way, and a
/// failure is that model's. By induction: a switch leaves the request under way as it is. A thread that asks the model
/// on the device asks that one, whatever was chosen.
#[kani::proof]
fn an_answer_is_marked_with_the_model_that_made_it() {
    let (project, thread, picked, is_local): (ProjectModels, ThreadModel, u32, bool) = (any_project(), any_thread(), kani::any(), kani::any());
    let sent = flight_step(project, thread, FlightEvent::Sent { picked, is_local });
    let model = model_asked(project, thread, picked, is_local);
    assert!(sent.asks == Some(model) && sent.thread.flight == Some(model) && sent.made_by.is_none() && sent.failed.is_none());
    // A chosen model is asked, and the app picks only where the choice was left to it or the device answers.
    assert!(model == picked || (model == model_in_force(project, thread) && !app_may_pick(project, thread) && !is_local));
    assert!(!is_local || model == picked);
    // Any switch meanwhile, by anybody, for anything.
    let step = switch_step(project, sent.thread, kani::any());
    assert!(step.thread.flight == Some(model));
    let answered = flight_step(step.project, step.thread, FlightEvent::Answered);
    assert!(answered.made_by == Some(model) && answered.thread.flight.is_none() && answered.failed.is_none());
    // The card of a failure names the model that was asked, not the one chosen since.
    let failed = flight_step(step.project, step.thread, FlightEvent::Failed);
    assert!(failed.failed == Some(model) && failed.made_by.is_none() && failed.thread.flight.is_none());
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
    let (project, thread, picked, is_local, ask): (ProjectModels, ThreadModel, u32, bool, SwitchAsk) = (any_project(), any_thread(), kani::any(), kani::any(), kani::any());
    let sent = flight_step(project, thread, FlightEvent::Sent { picked, is_local });
    let step = switch_step(project, sent.thread, ask);
    let answered = flight_step(step.project, step.thread, FlightEvent::Answered);
    let next = model_asked(step.project, answered.thread, picked, is_local);
    if thought_is_own(answered.made_by, next) {
        assert!(sent.asks == Some(next));
    }
}

/// The app takes another model by itself only where the person left the choice to it. A model that they chose is asked
/// until they say otherwise, also when it fails, and the button on its card changes what would be asked: one thread, or
/// all where "only this" holds.
#[kani::proof]
fn a_chosen_model_is_never_changed_behind_the_persons_back() {
    let (project, thread, picked): (ProjectModels, ThreadModel, u32) = (any_project(), any_thread(), kani::any());
    let chosen = model_in_force(project, thread);
    assert!(app_may_pick(project, thread) == (chosen == AUTO));
    assert!(chosen == AUTO || model_asked(project, thread, picked, false) == chosen);
    assert!((remedy_scope(project, thread) == SwitchScope::All) == is_limited(project, thread));
    assert!(match model_from(project, thread) {
        ModelFrom::Only => chosen == project.only && project.only != AUTO,
        ModelFrom::Own => thread.chosen == Some(chosen),
        ModelFrom::Project => chosen == project.usual,
    });
    // After the person's tap on that button, with room to count, the other model is the one that is asked.
    let other: u32 = kani::any();
    kani::assume(other != AUTO && project.said < u64::MAX && models_fit(project, thread));
    let tap = switch_step(project, thread, SwitchAsk { by: Switcher::Person, scope: remedy_scope(project, thread), model: Some(other), said: 0, is_offered: true });
    assert!(model_in_force(tap.project, tap.thread) == other);
}
