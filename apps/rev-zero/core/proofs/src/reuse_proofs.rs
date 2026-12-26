use crate::reuse;

const FILES: usize = 3;
const STATES: usize = 4;
/// Questions one run may ask. More than there are files, so it asks about one twice.
const STEPS: usize = 4;

/// Any deterministic program: what it asks next, and what it does with the answer, depend on all
/// it was told so far. An answer of `None` is a file that does not exist.
struct AnyProgram {
    asks: [usize; STATES],
    then: [[u8; 3]; STATES],
}

fn any_program() -> AnyProgram {
    let program = AnyProgram { asks: kani::any(), then: kani::any() };
    kani::assume(program.asks.iter().all(|file| *file < FILES));
    kani::assume(program.then.iter().flatten().all(|next| usize::from(*next) < STATES));
    program
}

fn any_files() -> [Option<bool>; FILES] {
    kani::any()
}

/// Run it, writing down every question. The answer is the state it ends in.
fn run(program: &AnyProgram, files: &[Option<bool>; FILES], asked: &mut Vec<(usize, Option<bool>)>) -> u8 {
    let mut state = 0u8;
    for _ in 0..STEPS {
        let file = program.asks[usize::from(state)];
        let answer = files[file];
        reuse::note(asked, file, answer);
        state = program.then[usize::from(state)][answer.map_or(0, |content| 1 + usize::from(content))];
    }
    state
}

/// A plan that is used again is the plan that running the program would give, whichever files
/// changed, appeared or went.
#[kani::proof]
#[kani::solver(minisat)]
#[kani::unwind(6)]
fn a_reused_plan_is_the_plan_it_replaces() {
    let program = any_program();
    let mut asked = Vec::with_capacity(STEPS);
    let before = run(&program, &any_files(), &mut asked);
    let now = any_files();
    kani::assume(reuse::unchanged(&asked, |file| now[*file]));
    let mut again = Vec::with_capacity(STEPS);
    assert!(run(&program, &now, &mut again) == before);
}

/// A change to a file the plan never asked for does not run it again.
#[kani::proof]
#[kani::solver(minisat)]
#[kani::unwind(6)]
fn an_unread_file_changes_nothing() {
    let program = any_program();
    let mut files = any_files();
    let mut asked = Vec::with_capacity(STEPS);
    run(&program, &files, &mut asked);
    let changed: usize = kani::any();
    kani::assume(changed < FILES && !asked.iter().any(|(file, _)| *file == changed));
    files[changed] = kani::any();
    assert!(reuse::unchanged(&asked, |file| files[*file]));
}
