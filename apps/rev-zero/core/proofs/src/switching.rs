//! Which model a thread asks: there is one truth, it changes only when the person asks, their newest instruction wins in
//! whatever order things arrive, what they pick is what is asked next, after a refusal their next word counts, a thread
//! changes only its own, and an answer is marked with the model that made it.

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
        (Switcher::Thread { is_own }, SwitchScope::One) => is_own,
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

/// A thread changes only its own model, a worker none, and neither what the project says. The coordinator and the person
/// change any thread's, the project's, and all. An agent without a counted message of the person's changes nothing.
#[kani::proof]
fn a_thread_switches_only_itself() {
    let (project, thread, ask): (ProjectModels, ThreadModel, SwitchAsk) = (any_project(), any_thread(), kani::any());
    let step = switch_step(project, thread, ask);
    let may = match ask.by {
        Switcher::Person | Switcher::Coordinator => true,
        Switcher::Thread { is_own } => is_own && ask.scope == SwitchScope::One,
        Switcher::Worker => false,
    };
    assert!((step.meets == SwitchMeets::Stays { why: Unswitched::NotYours }) == !may);
    if !may {
        assert!(step.project == project && step.thread == thread);
    }
    if matches!(ask.by, Switcher::Thread { .. } | Switcher::Worker) {
        assert!(step.project == project);
    }
    if may && ask.by != Switcher::Person && (ask.said == 0 || ask.said > project.said) {
        assert!(step.meets == SwitchMeets::Stays { why: Unswitched::NotAsked });
        assert!(step.project == project && step.thread == thread);
    }
}

/// What is picked is what is asked next. In the project's own conversation, which has no choice of its own, a model that
/// the person picks, or "the app picks", is in force for it at once, under "only this" too. In a thread it is in force for the thread. Another thread that is named is the only one that
/// changes, whatever else was said; otherwise a word for the project, for new threads or for all counts.
#[kani::proof]
fn what_is_picked_is_asked_next() {
    let (project, thread) = fit_pair();
    let (is_main, names_other, word, model): (bool, bool, Option<SwitchScope>, Option<u32>) = kani::any();
    let leaves_it = model.is_none_or(|model| model == AUTO);
    let scope = scope_meant(project, is_main, names_other, word, leaves_it);
    if names_other {
        assert!(scope == SwitchScope::One);
    } else if matches!(word, Some(SwitchScope::Project | SwitchScope::Started | SwitchScope::All)) {
        assert!(Some(scope) == word);
    } else {
        // Without a word a thread is meant by itself, and never by the project's own conversation.
        assert!((scope == SwitchScope::One) == !is_main);
    }
    kani::assume(project.said < u64::MAX && !names_other && word.is_none());
    let main = if is_main { thread_model_initial() } else { thread };
    let picked = switch_step(project, main, SwitchAsk { by: Switcher::Person, scope, model, said: 0, is_offered: true });
    assert!(picked.meets == SwitchMeets::Switched || (!is_main && picked.meets == SwitchMeets::Waits));
    if is_main {
        assert!(model_in_force(picked.project, picked.thread) == model.unwrap_or(AUTO));
        assert!(picked.thread == main);
        // A limit stays a limit, on the model that was picked, unless the choice is left to the app.
        assert!((picked.project.only != AUTO) == (project.only != AUTO && !leaves_it));
    } else {
        assert!(model_in_force(picked.project, picked.thread) == model.unwrap_or(AUTO));
    }
    kani::cover!(is_main && scope == SwitchScope::All);
    kani::cover!(is_main && scope == SwitchScope::Project && project.only != AUTO);
}

/// A switch that is taken does what it says, from the next request on. For one thread: its model. For the
/// project: the coordinator's, and no thread that there is. For new threads: what the next one starts with, and nobody that
/// there is. Neither is hidden by a limit. For all: every thread, over its own choice. The request under way is not touched.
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
            SwitchScope::One => {
                assert!(model_in_force(step.project, step.thread) == ask.model.unwrap_or(AUTO));
                assert!(step.project == ProjectModels { said: step.project.said, ..project });
            }
            SwitchScope::Project => {
                let model = ask.model.unwrap_or(AUTO);
                assert!(step.project.usual == model && step.thread == thread && step.project.only == AUTO);
                assert!(model_in_force(step.project, thread_model_initial()) == model);
                assert!(step.project.started == project.started && step.project.started_since == project.started_since);
                // A thread asks its own.
                assert!(other.chosen.is_none() || Some(model_in_force(step.project, other)) == other.chosen);
            }
            SwitchScope::Started => {
                assert!(step.project.started == ask.model && step.thread == thread && step.project.only == AUTO);
                assert!(step.project.usual == project.usual && step.project.usual_since == project.usual_since);
                assert!(start_model(step.project) == ask.model.unwrap_or(project.usual));
                assert!(other.chosen.is_none() || Some(model_in_force(step.project, other)) == other.chosen);
            }
            SwitchScope::All => match ask.model {
                Some(model) if model != AUTO => {
                    // Every thread follows, but one whose own choice the person made later still.
                    assert!(step.project.usual == model && step.project.only == model);
                    assert!(model_in_force(step.project, other) == model || other.since >= step.project.only_since);
                    assert!(ask.by != Switcher::Person || model_in_force(step.project, other) == model);
                    assert!(model_in_force(step.project, start_pick(step.project, kani::any(), 0, kani::any())) == model);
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
    if step.meets == SwitchMeets::Waits && ask.scope == SwitchScope::Started {
        assert!(step.project.started == ask.model && start_model(step.project) == project.only && project.only_since >= ask.said);
        let lifted = switch_step(step.project, step.thread, SwitchAsk { by: Switcher::Person, scope: SwitchScope::All, model: None, said: 0, is_offered: true });
        assert!(start_model(lifted.project) == ask.model.unwrap_or(lifted.project.usual));
    }
    if step.meets == SwitchMeets::Waits && matches!(ask.scope, SwitchScope::One | SwitchScope::Project) {
        assert!(matches!(ask.scope, SwitchScope::One) && step.thread.chosen == Some(ask.model.unwrap_or(AUTO)));
        assert!(model_in_force(step.project, step.thread) == project.only && project.only_since > ask.said);
        let lifted = switch_step(step.project, step.thread, SwitchAsk { by: Switcher::Person, scope: SwitchScope::All, model: None, said: 0, is_offered: true });
        assert!(model_in_force(lifted.project, lifted.thread) == ask.model.unwrap_or(AUTO));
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
        SwitchScope::One => assert!(step.thread.chosen == Some(model.unwrap_or(AUTO))),
        SwitchScope::Started => assert!(step.project.started == model && step.project.only == AUTO),
        SwitchScope::Project => assert!(step.project.usual == model.unwrap_or(AUTO) && step.project.only == AUTO),
        SwitchScope::All => assert!(step.project.only == model.unwrap_or(AUTO)),
    }
    // With records that were put right, and room to count, a choice for one thread is in force unless a limit holds.
    let mended = project_models_mended(project, kani::any());
    let own = thread_model_mended(mended, thread);
    assert!(models_fit(mended, own));
    if mended.said < u64::MAX {
        let step = switch_step(mended, own, ask);
        if matches!(scope, SwitchScope::One) {
            assert!(step.meets == SwitchMeets::Switched && model_in_force(step.project, step.thread) == model.unwrap_or(AUTO));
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
    let is_one = |ask: SwitchAsk| matches!(ask.scope, SwitchScope::One);
    let is_all = |ask: SwitchAsk| matches!(ask.scope, SwitchScope::All);
    // The coordinator's model and that of new threads are two things.
    let are_two = is_one(one) != is_one(other) || (one.scope != other.scope && !is_all(one) && !is_all(other));
    kani::assume(one.said != other.said || are_two);
    let first = switch_step(project, thread, one);
    let first = switch_step(first.project, first.thread, other);
    let second = switch_step(project, thread, other);
    let second = switch_step(second.project, second.thread, one);
    assert!(first.project == second.project && first.thread == second.thread);
    // And of two for one thread that are both in order, the one with the higher number is the thread's choice.
    let newer = if one.said > other.said { one } else { other };
    if is_one(one) && is_one(other) && is_in_order(project, newer) && newer.said > thread.since {
        assert!(first.thread.chosen == Some(newer.model.unwrap_or(AUTO)) && first.thread.since == newer.said);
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

/// A new thread starts with what the person said. Under "only this" it asks that model. Where they chose one for
/// new threads it asks that, otherwise the coordinator's, whatever its starter wishes without words of theirs. Only where they left the choice to the
/// app does the starter's wish count. What they asked for this very thread counts before all of it when it is their
/// newest word, and in either order with an "only this" of the same message.
#[kani::proof]
fn a_new_thread_starts_with_what_the_person_said() {
    let ((project, _), named, asked): ((ProjectModels, ThreadModel), u32, u64) = (fit_pair(), kani::any(), kani::any());
    // A model that the person cannot use is never started with: the thread is as if none were named.
    assert!(start_pick(project, named, asked, false) == start_pick(project, AUTO, asked, true));
    assert!(start_pick(project, named, asked, false).chosen == Some(start_model(project)));
    let thread = start_pick(project, named, asked, true);
    assert!(thread.flight.is_none() && thread.chosen.is_some() && models_fit(project, thread));
    let model = model_in_force(project, thread);
    let for_this = named != AUTO && asked != 0 && asked <= project.said && asked >= project.only_since;
    if for_this {
        assert!(model == named && thread.since == asked);
    } else if project.only != AUTO {
        assert!(model == project.only && thread.chosen == Some(model));
    } else if project.started.unwrap_or(project.usual) != AUTO {
        assert!(model == project.started.unwrap_or(project.usual) && thread.chosen == Some(model));
    } else {
        assert!(model == named);
    }
    // One message: "only X, but Y for the layout", where the layout is a thread that is started now. The call for all
    // and the start arrive in either order, and the thread asks Y both times.
    let (only, said): (u32, u64) = kani::any();
    kani::assume(named != AUTO && only != AUTO && said != 0 && said <= project.said && said > project.only_since);
    let all = SwitchAsk { by: Switcher::Coordinator, scope: SwitchScope::All, model: Some(only), said, is_offered: true };
    let early = start_pick(project, named, said, true);
    let after = switch_step(project, early, all);
    assert!(model_in_force(after.project, after.thread) == named);
    let before = switch_step(project, thread_model_initial(), all);
    assert!(before.meets == SwitchMeets::Switched);
    let late = start_pick(before.project, named, said, true);
    assert!(model_in_force(before.project, late) == named && late == early);
    // A later word for all threads still reaches it.
    let later = switch_step(after.project, late, SwitchAsk { by: Switcher::Person, scope: SwitchScope::All, model: Some(only), said: 0, is_offered: true });
    assert!(project.said == u64::MAX || model_in_force(later.project, late) == only);
}

/// After a refusal the person's next word counts. The agent asks them in its reply, they write, and that message has a
/// higher number than anything they said before. A call that stands on it is taken, for whatever the refused one was for:
/// "yes" is a quote of it by being the whole message. What is refused again is a model that there is not, and a thread that
/// names another: those no word of the person's in that conversation changes. A refusal changes nothing.
#[kani::proof]
fn after_a_refusal_the_persons_next_word_counts() {
    let ((project, thread), ask): ((ProjectModels, ThreadModel), SwitchAsk) = (fit_pair(), kani::any());
    kani::assume(project.said < u64::MAX);
    let step = switch_step(project, thread, ask);
    if let SwitchMeets::Stays { why } = step.meets {
        assert!(step.project == project && step.thread == thread);
        assert!(ask.by != Switcher::Person || why == Unswitched::NoSuchModel);
        let wrote = said_next(project);
        let (words, is_there): (u32, bool) = (kani::any(), true);
        assert!(words == 0 || quote_counts(words, words, is_there));
        let again = switch_step(wrote, thread, SwitchAsk { said: wrote.said, ..ask });
        match why {
            Unswitched::NotAsked | Unswitched::Older => {
                let there_is = ask.is_offered || ask.model.is_none_or(|model| model == AUTO);
                assert!(again.meets == if there_is { SwitchMeets::Switched } else { SwitchMeets::Stays { why: Unswitched::NoSuchModel } });
                if there_is {
                    match ask.scope {
                        SwitchScope::One => assert!(model_in_force(again.project, again.thread) == ask.model.unwrap_or(AUTO)),
                        SwitchScope::Started => assert!(start_model(again.project) == ask.model.unwrap_or(project.usual)),
                        SwitchScope::Project => assert!(again.project.usual == ask.model.unwrap_or(AUTO)),
                        SwitchScope::All => assert!(again.project.only == ask.model.unwrap_or(AUTO)),
                    }
                }
            }
            Unswitched::NoSuchModel | Unswitched::NotYours => assert!(again.meets == step.meets),
        }
    }
    // What is taken is said in the thread whose model changed, and where the person asked. What is not taken says nothing.
    let (is_other, here): (bool, bool) = kani::any();
    assert!(says_model(is_other, here, ask.scope, step.meets) == (step.meets == SwitchMeets::Switched && (is_other || (here && ask.scope != SwitchScope::Started))));
    kani::cover!(step.meets == SwitchMeets::Stays { why: Unswitched::Older });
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

/// A record from a file is put right, whatever it says: afterwards no instruction is newer than the count, and nothing is
/// under way. Counting a message and every switch keep it so.
#[kani::proof]
fn a_record_from_a_file_is_put_right() {
    let (project, thread, highest): (ProjectModels, ThreadModel, u64) = kani::any();
    let mended = project_models_mended(project, highest);
    let own = thread_model_mended(mended, thread);
    assert!(models_fit(mended, own) && mended.said >= highest && mended.said >= project.said && own.flight.is_none());
    // A thread that followed the project gets what it asked, and keeps it.
    assert!(own.chosen == thread.chosen.or(Some(start_model(mended))) && (mended.only == project.only || mended.only == AUTO) && (mended.usual == project.usual || mended.usual == mended.only));
    // A record that fits is left as it is.
    if models_fit(project, thread) && project.said >= highest && thread.chosen.is_some() {
        assert!(mended == project && own == ThreadModel { flight: None, ..thread });
    }
    let step = switch_step(mended, own, kani::any());
    assert!(models_fit(step.project, step.thread));
    assert!(models_fit(said_next(mended), own));
    assert!(models_fit(project_models_initial(), thread_model_initial()));
}

/// No number is given twice. Four messages are opened with the numbers they have, by any way through an older app. Where
/// nothing was counted they get 1 to 4 in their order. Otherwise those without a number stay without one, and the next
/// message and the next choice by hand have a number that stands nowhere yet.
#[kani::proof]
#[kani::unwind(6)]
fn no_number_is_given_twice() {
    let (project, thread, kept): (ProjectModels, ThreadModel, [u64; 4]) = kani::any();
    let counted = kept.iter().fold(0, |most, &one| most.max(one));
    let highest = counted.max(thread.since).max(project.said).max(project.usual_since).max(project.started_since).max(project.only_since);
    let numbers: [u64; 4] = std::array::from_fn(|place| number_given(place as u64, kept[place], highest));
    let after = numbers.iter().fold(highest, |most, &one| most.max(one));
    let mended = project_models_mended(project, after);
    for place in 0..4 {
        assert!(numbers[place] <= mended.said);
        assert!(kept[place] == 0 || numbers[place] == kept[place]);
        for other in 0..place {
            // Two are alike only if the file had them alike, or if neither has one.
            assert!(numbers[place] != numbers[other] || numbers[place] == kept[place] && numbers[other] == kept[other]);
        }
        assert!(highest != 0 || numbers[place] == place as u64 + 1);
    }
    if mended.said < u64::MAX {
        let next = said_next(mended).said;
        assert!(numbers.iter().all(|&one| one != next) && thread.since != next && next != 0);
        let hand = switch_step(mended, thread_model_mended(mended, thread), SwitchAsk { by: Switcher::Person, scope: kani::any(), model: None, said: 0, is_offered: true });
        assert!(hand.project.said == next);
    }
}

/// An answer is marked with the model that its request was sent to, whatever was switched while it was under way, and a
/// failure is that model's. By induction: a switch leaves the request under way as it is. A thread that asks the model
/// on the device asks that one, whatever was chosen. So an answer that is marked with the model asked next was made by it:
/// `sealing.rs` sends a thought back as a thought only then (`replay_thought`).
#[kani::proof]
fn an_answer_is_marked_with_the_model_that_made_it() {
    let (project, thread, picked, is_local): (ProjectModels, ThreadModel, u32, bool) = (any_project(), any_thread(), kani::any(), kani::any());
    let sent = flight_step(project, thread, FlightEvent::Sent { picked, is_local });
    let model = model_asked(project, thread, picked, is_local);
    assert!(sent.asks == Some(model) && sent.thread.flight == Some(model) && sent.made_by.is_none() && sent.failed.is_none());
    // A chosen model is asked, and the app picks only where the choice was left to it or the device answers.
    let chosen = model_in_force(project, thread);
    assert!(model == if is_local || chosen == AUTO { picked } else { chosen });
    // Any switch meanwhile, by anybody, for anything.
    let step = switch_step(project, sent.thread, kani::any());
    assert!(step.thread.flight == Some(model));
    let answered = flight_step(step.project, step.thread, FlightEvent::Answered);
    assert!(answered.made_by == Some(model) && answered.thread.flight.is_none() && answered.failed.is_none());
    // The card of a failure names the model that was asked, not the one chosen since.
    let (picked, is_local): (u32, bool) = kani::any();
    let failed = flight_step(step.project, step.thread, FlightEvent::Failed { picked, is_local });
    assert!(failed.failed == Some(model) && failed.made_by.is_none() && failed.thread.flight.is_none());
    // An answer to a request that was dropped is marked with nothing, so it is not taken.
    let dropped = flight_step(step.project, step.thread, FlightEvent::Dropped);
    assert!(flight_step(step.project, dropped.thread, FlightEvent::Answered).made_by.is_none());
}

/// A refusal of one model ends the work only where the next request would go to that model again. Where the person has
/// chosen another since, or the app picks another, the agent goes on, and the request that follows asks the other one.
/// Where the same model would be asked again, what it refused for good stays refused.
#[kani::proof]
fn a_refusal_ends_only_what_would_ask_the_same_model() {
    let (project, thread, picked, is_local): (ProjectModels, ThreadModel, u32, bool) = (any_project(), any_thread(), kani::any(), kani::any());
    let sent = flight_step(project, thread, FlightEvent::Sent { picked, is_local });
    let step = switch_step(project, sent.thread, kani::any());
    let (picked, is_local, is_away, has_answered): (u32, bool, bool, bool) = kani::any();
    let failed = flight_step(step.project, step.thread, FlightEvent::Failed { picked, is_local });
    let next = flight_step(step.project, failed.thread, FlightEvent::Sent { picked, is_local });
    assert!(failed.goes_elsewhere == (next.asks != sent.asks));
    for fault in [AnswerFault::ModelOut, AnswerFault::Refused, AnswerFault::NotAllowed] {
        let failure = if next.asks == sent.asks { Failure::Rejected } else { Failure::Transient };
        assert!(fault_meets(fault, is_away, has_answered, failed.goes_elsewhere) == FaultMeets::One { failure });
    }
    kani::cover!(failed.goes_elsewhere && model_in_force(step.project, step.thread) != AUTO);
    kani::cover!(failed.goes_elsewhere && model_in_force(step.project, step.thread) == AUTO);
}

/// The app takes another model by itself only where the person left the choice to it. A model that they chose is asked
/// until they say otherwise, also when it fails. Another model picked on the card of a failure is what would be asked
/// next, for what the thread asks it by: one thread, the project, or all where "only this" holds.
#[kani::proof]
fn a_chosen_model_is_never_changed_behind_the_persons_back() {
    let (project, thread, picked): (ProjectModels, ThreadModel, u32) = (any_project(), any_thread(), kani::any());
    let chosen = model_in_force(project, thread);
    assert!(chosen == AUTO || model_asked(project, thread, picked, false) == chosen);
    let from = model_from(project, thread);
    assert!(match from {
        ModelFrom::Only => chosen == project.only && project.only != AUTO,
        ModelFrom::Own => thread.chosen == Some(chosen),
        ModelFrom::Project => chosen == project.usual && thread.chosen.is_none(),
    });
    let scope = remedy_scope(project, thread);
    assert!((scope == SwitchScope::One) == (from == ModelFrom::Own));
    assert!(scope == SwitchScope::One || (scope == SwitchScope::All) == (project.only != AUTO));
    // After the person's tap on that button, with room to count, the other model is the one that is asked. Every thread
    // beside it keeps its own.
    let (other, beside): (u32, ThreadModel) = (kani::any(), any_thread());
    kani::assume(beside.chosen.is_some());
    kani::assume(other != AUTO && project.said < u64::MAX && models_fit(project, thread) && models_fit(project, beside));
    let tap = switch_step(project, thread, SwitchAsk { by: Switcher::Person, scope, model: Some(other), said: 0, is_offered: true });
    assert!(model_in_force(tap.project, tap.thread) == other);
    let asked = model_in_force(tap.project, beside);
    match scope {
        SwitchScope::One => assert!(asked == model_in_force(project, beside)),
        SwitchScope::Project => assert!(Some(asked) == beside.chosen),
        SwitchScope::Started => assert!(false),
        // The limit stays, on the other model.
        SwitchScope::All => assert!(asked == other && tap.project.only == other),
    }
}

/// A new project asks the app's default of that moment, in its own conversation and in the first thread. Afterwards it is
/// in the project's record, which no default is given to (`the_apps_defaults_reach_no_project_that_there_is`).
#[kani::proof]
fn a_new_project_asks_the_default() {
    let default: u32 = kani::any();
    let project = project_models_seeded(default);
    assert!(models_fit(project, thread_model_initial()) && model_in_force(project, thread_model_initial()) == default);
    let first = start_pick(project, AUTO, 0, kani::any());
    assert!(first.chosen == Some(default) && model_in_force(project, first) == default);
}

/// A thread keeps the model it started with. Whatever is changed, by anybody, for the coordinator, for new threads or for
/// another thread, a thread asks what it asked before. Only three things change it: a word for that very thread, "use only
/// this", and the word that lifts such a limit, which gives it its own back. And the coordinator keeps its own under every
/// word for threads.
#[kani::proof]
fn a_thread_keeps_the_model_it_started_with() {
    let ((project, thread), ask): ((ProjectModels, ThreadModel), SwitchAsk) = (fit_pair(), kani::any());
    let other = any_thread();
    kani::assume(models_fit(project, other) && other.chosen.is_some());
    let main = thread_model_initial();
    let step = switch_step(project, thread, ask);
    if ask.scope != SwitchScope::All && !is_limited(project, other) {
        assert!(model_in_force(step.project, other) == model_in_force(project, other));
    }
    if is_limited(project, other) && !is_limited(step.project, other) {
        assert!(Some(model_in_force(step.project, other)) == other.chosen);
    }
    if matches!(ask.scope, SwitchScope::One | SwitchScope::Started) {
        assert!(model_in_force(step.project, main) == model_in_force(project, main));
    }
    // It never goes back to following anybody.
    assert!(thread.chosen.is_none() || step.thread.chosen.is_some());
    // Born now, and then anything for the coordinator and for new threads: it asks what it was born with.
    let born = start_pick(project, kani::any(), kani::any(), kani::any());
    let asks = model_in_force(project, born);
    let next = switch_step(project, main, ask);
    if matches!(ask.scope, SwitchScope::Project | SwitchScope::Started) {
        assert!(model_in_force(next.project, born) == asks);
    }
    kani::cover!(ask.scope == SwitchScope::Started && step.meets == SwitchMeets::Switched && step.project.only != project.only);
}

/// Every setup, every role in it and everybody who may start it. The work of a project is done by agents that keep their
/// own model: threads, or the workers that the coordinator starts. Everybody else is a helper, or the coordinator alone.
/// There is a choice for new ones exactly in the setups where the coordinator starts such an agent.
#[kani::proof]
#[kani::unwind(6)]
fn every_setup_says_whose_model_an_agent_asks() {
    for (topology, has_own) in [(topology_solo(), false), (topology_flat(), true), (topology_threaded(), true)] {
        assert!(starts_with_own_model(&topology) == has_own);
        let (starter, role) = (usize::from(kani::any::<u8>()), usize::from(kani::any::<u8>()));
        kani::assume(starter < topology.roles.len() && role < topology.roles.len());
        if topology.roles[starter].starts >> role & 1 == 1 {
            // 0 the coordinator, 1 a thread, 2 a worker, 3 a helper.
            assert!(role != 0);
            assert!(keeps_own_model(role == 1, role == 2, starter == 0) == (role != 3));
        }
    }
}
