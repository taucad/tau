use crate::protocol::*;

fn any_run() -> StudyRun {
    StudyRun {
        now: kani::any(),
        is_asked: kani::any(),
        is_built: kani::any(),
        is_touched: kani::any(),
        running: kani::any(),
        is_stopping: kani::any(),
        result: kani::any(),
    }
}

fn any_event() -> StudyEvent {
    match kani::any::<u8>() {
        0 => StudyEvent::Asked,
        1 => StudyEvent::Dropped,
        2 => StudyEvent::Changed { name: kani::any() },
        3 => StudyEvent::Built { name: kani::any() },
        4 => StudyEvent::Touched { is_down: kani::any() },
        _ => StudyEvent::Finished { name: kani::any(), is_whole: kani::any() },
    }
}

/// Only a run can be stopping. One that nobody wants is, and one that is not answers the study as it is now, which is on
/// screen. Nothing is worked out that is there already. And what is wanted and may run does.
fn run_holds(s: &StudyRun) -> bool {
    let is_wanted = s.is_asked && s.is_built;
    (!s.is_stopping || s.running.is_some())
        && (s.running.is_none() || s.is_stopping || (s.running == Some(s.now) && is_wanted))
        && !(s.is_asked && study_result_stands(*s))
        && (!is_wanted || s.is_touched || s.running.is_some())
}

#[kani::proof]
fn a_study_starts_at_rest() {
    let state = study_run_initial(kani::any());
    assert!(run_holds(&state) && state.running.is_none() && !study_result_stands(state));
}

#[kani::proof]
fn a_study_run_invariant_is_inductive() {
    let state = any_run();
    kani::assume(run_holds(&state));
    assert!(run_holds(&study_run_step(state, any_event()).next));
}

/// A result that is said to stand came from a whole run of exactly what is asked now. A run that was cut short, or that
/// belongs to a model that has changed since, leaves the one that is held alone.
#[kani::proof]
fn an_old_answer_never_stands_for_a_new_model() {
    let state = any_run();
    kani::assume(run_holds(&state));
    let event = any_event();
    let step = study_run_step(state, event);
    if step.next.result != state.result || step.show {
        assert!(step.show && step.next.result == Some(state.now) && state.running == Some(state.now));
        assert!(event == StudyEvent::Finished { name: state.now, is_whole: true });
    }
    if let StudyEvent::Changed { name } = event {
        assert!(study_result_stands(step.next) == (state.result == Some(name)));
    }
}

/// Nothing runs unless somebody asked for it, the model is on screen and no finger is, and never two at once.
#[kani::proof]
fn a_study_runs_only_when_asked_and_after_the_model() {
    let state = any_run();
    kani::assume(run_holds(&state));
    let event = any_event();
    let step = study_run_step(state, event);
    if let Some(name) = step.start {
        assert!(name == step.next.now && step.next.is_asked && step.next.is_built && !step.next.is_touched);
        assert!(!study_result_stands(state) || step.next.now != state.now);
        let has_ended = matches!(event, StudyEvent::Finished { name, .. } if state.running == Some(name));
        assert!(state.running.is_none() || has_ended);
    }
    // One that is told to stop runs, and is told once.
    assert!(!step.stop || (step.next.running == state.running && state.running.is_some() && !state.is_stopping));
}

/// A colour, a name or another part gives the study the name it had. That stops nothing and starts nothing.
#[kani::proof]
fn a_change_the_study_does_not_read_changes_nothing() {
    let state = any_run();
    kani::assume(run_holds(&state));
    let step = study_run_step(state, StudyEvent::Changed { name: state.now });
    assert!(step.next == state && step.start.is_none() && !step.stop && !step.show);
}

/// A failure is not tried again by itself, so a study that cannot be solved does not run for ever. With the model on
/// screen and no finger down, two ends are all it takes to come to rest.
#[kani::proof]
fn a_study_comes_to_rest_in_two_runs() {
    let mut state = any_run();
    kani::assume(run_holds(&state) && !state.is_touched);
    for _ in 0..2 {
        if let Some(name) = state.running {
            state = study_run_step(state, StudyEvent::Finished { name, is_whole: kani::any() }).next;
        }
    }
    assert!(state.running.is_none() && !(state.is_asked && state.is_built));
}

// What has to run again. Two loads stand for any number, because each is looked at by itself.

const LOADS: usize = 2;

fn any_asked() -> StudyAsked<u8> {
    let loads: [u8; LOADS] = kani::any();
    StudyAsked {
        engine: kani::any(),
        shape: kani::any(),
        grid: kani::any(),
        held: kani::any(),
        ratio: kani::any(),
        size: kani::any(),
        divides: kani::any(),
        imposed: kani::any(),
        loads: loads.to_vec(),
        mix: kani::any(),
        limits: kani::any(),
        rest: kani::any(),
    }
}

/// Any engine at all: its answer depends on the case it is given, in whatever way. What a study comes to depends on the
/// answers, on the sizes and on the limits.
struct AnyEngine {
    asks: StudyCase<u8>,
    says: u8,
    otherwise: u8,
}

impl AnyEngine {
    fn answer(&self, case: &StudyCase<u8>) -> u8 {
        if *case == self.asks { self.says } else { self.otherwise }
    }
}

fn any_case(of: &StudyAsked<u8>) -> StudyCase<u8> {
    let pull = if kani::any() { StudyPull::Imposed(kani::any()) } else { StudyPull::Load(kani::any()) };
    StudyCase { prepared: study_prepared(of), pull }
}

/// When nothing has to run, every number is what running it all again would give, and the limits are the same too.
#[kani::proof]
#[kani::solver(minisat)]
#[kani::unwind(5)]
fn a_result_that_stands_is_the_one_that_would_come_out() {
    let (before, now) = (any_asked(), any_asked());
    let found = study_work(&now, Some(&before), |_| kani::any(), |_| false);
    let engine = AnyEngine { asks: any_case(&now), says: kani::any(), otherwise: kani::any() };
    if found <= StudyWork::Judge {
        let (mut old, mut new) = (study_pulls(&before), study_pulls(&now));
        for _ in 0..=LOADS {
            let (old, new) = (old.next().map(|case| engine.answer(&case)), new.next().map(|case| engine.answer(&case)));
            assert!(old == new);
        }
        assert!(before.size == now.size && before.mix == now.mix && before.engine == now.engine);
        assert!((found == StudyWork::Nothing) == (before.limits == now.limits));
    }
}

/// The first rows of "Computing as Little as Possible": what each change costs when all that was worked out is still
/// there. A name, a colour or another part costs nothing, and a limit costs a comparison.
#[kani::proof]
#[kani::solver(minisat)]
#[kani::unwind(5)]
fn a_colour_costs_nothing_and_a_limit_a_comparison() {
    let before = any_asked();
    let mut now = before.clone();
    now.rest = kani::any();
    assert!(study_work(&now, Some(&before), |_| false, |_| false) == StudyWork::Nothing);
    now.limits = kani::any();
    assert!(study_work(&now, Some(&before), |_| false, |_| false) <= StudyWork::Judge);
}

/// The size of a load, another mix, another stiffness that divides out, and a load that is left out cost an addition.
#[kani::proof]
#[kani::solver(minisat)]
#[kani::unwind(5)]
fn another_size_costs_an_addition() {
    let before = any_asked();
    let mut now = before.clone();
    now.mix = kani::any();
    if before.divides {
        now.size = kani::any();
    }
    if kani::any() {
        now.loads.swap(0, 1);
    }
    if kani::any() {
        now.loads.pop();
    }
    let kept = |case: &StudyCase<u8>| study_pulls(&before).any(|had| had == *case);
    assert!(study_work(&now, Some(&before), |_| false, kept) <= StudyWork::Add);
}

/// A load in a new place takes a solve and no new grid. Another shape, grid, way of holding it or ratio takes all of it,
/// and so does another size that does not divide out.
#[kani::proof]
#[kani::solver(minisat)]
#[kani::unwind(5)]
fn a_large_change_is_never_passed_over() {
    let before = any_asked();
    let kept = |case: &StudyCase<u8>| study_pulls(&before).any(|had| had == *case);
    let had = study_prepared(&before);
    let ready = |prepared: &StudyPrepared<u8>| *prepared == had;

    let mut moved = before.clone();
    moved.loads[0] = kani::any();
    let is_new = !before.loads.contains(&moved.loads[0]);
    assert!((study_work(&moved, Some(&before), ready, kept) == StudyWork::Solve) == is_new);

    let mut now = before.clone();
    match kani::any::<u8>() {
        0 => now.shape = kani::any(),
        1 => now.grid = kani::any(),
        2 => now.held = kani::any(),
        3 => now.ratio = kani::any(),
        4 => now.engine = kani::any(),
        _ if !before.divides => now.size = kani::any(),
        _ => {}
    }
    let (is_changed, is_all) = (now != before, study_work(&now, Some(&before), ready, kept) == StudyWork::Prepare);
    assert!(is_changed == is_all);
}

/// An answer is used again only if it is as good as what is wanted now, and thrown away never: a worse one is a start.
#[kani::proof]
fn a_rough_answer_does_not_pass_for_a_good_one() {
    let (kept, good) = (kani::any::<Option<u32>>(), kani::any());
    match study_need(kept, good) {
        StudyNeed::Reuse => assert!(kept.is_some_and(|off| off <= good)),
        StudyNeed::Improve => assert!(kept.is_some_and(|off| off > good)),
        StudyNeed::Solve => assert!(kept.is_none()),
    }
}
