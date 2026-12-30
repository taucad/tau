//! No token is lost, none is counted twice, and nobody is charged for another's.

use crate::protocol::*;

/// A sum has every kind of both, in either order, and never gets smaller. For any numbers.
#[kani::proof]
fn a_sum_never_shrinks() {
    let (one, other): (TokenUse, TokenUse) = kani::any();
    let both = tokens_added(one, other);
    assert!(both == tokens_added(other, one) && both == tokens_added(both, TokenUse::default()));
    assert!(both.input >= one.input && both.output >= one.output && both.written >= one.written && both.read >= one.read);
    assert!(tokens_total(one) >= one.input && tokens_total(one) >= one.output && tokens_total(one) >= one.written && tokens_total(one) >= one.read);
}

/// A line adds exactly the numbers that Tau knows. It is told apart as unknown when it was charged and one is missing, and
/// only then. A correction adds nothing.
#[kani::proof]
fn a_line_adds_what_is_known() {
    let (is_correction, is_settled, counts): (bool, bool, [Option<u64>; 4]) = kani::any();
    let (adds, is_unknown) = line_adds(is_correction, is_settled, counts);
    if is_correction {
        assert!(adds == TokenUse::default() && !is_unknown);
        return;
    }
    let [input, output, written, read] = counts;
    assert!(adds.input == input.unwrap_or(0) && adds.output == output.unwrap_or(0));
    assert!(adds.written == written.unwrap_or(0) && adds.read == read.unwrap_or(0));
    assert!(is_unknown == (is_settled && counts.contains(&None)));
}

/// Three agents are enough: a longer way through helpers repeats the same step, and `whose` ends after one step for each.
const AGENTS: usize = 3;

/// Use goes to the main conversation or to a session that is there, and never to a helper. It ends also when the file has
/// helpers in a circle.
#[kani::proof]
#[kani::unwind(6)]
fn use_goes_to_one_that_leads() {
    let numbers: [u32; AGENTS] = kani::any();
    let workers: [Worker; AGENTS] = kani::any();
    for place in 0..AGENTS {
        // The caller makes the list, with each at its own place.
        kani::assume(workers[place].place == place);
    }
    let known = |number: u32| (0..AGENTS).find(|place| numbers[*place] == number).map(|place| workers[place]);
    let agent: u32 = kani::any();
    match whose(agent, AGENTS, known) {
        Whose::Session(place) => assert!(place < AGENTS && !workers[place].is_helper),
        Whose::Main => assert!(agent == 0 || known(agent).is_some_and(|worker| worker.is_helper)),
        Whose::Gone => assert!(agent != 0),
    }
    // One that leads has its own use, and a helper that of the one that started it.
    if let (true, Some(worker)) = (agent != 0, known(agent)) {
        if !worker.is_helper {
            assert!(whose(agent, AGENTS, known) == Whose::Session(worker.place));
        } else if worker.starter == 0 {
            assert!(whose(agent, AGENTS, known) == Whose::Main);
        }
    }
    kani::cover!(matches!(whose(agent, AGENTS, known), Whose::Session(place) if known(agent).is_some_and(|worker| worker.place != place)));
}

/// Each session has a row or is counted among the others, once and never both, and nobody is left out while there is room.
/// For up to eight sessions and room for any number: `add` notes each by a bit of its own, and longer lists repeat the
/// same step.
#[kani::proof]
#[kani::unwind(10)]
fn everyone_is_in_the_list_once() {
    let (count, most): (usize, usize) = kani::any();
    kani::assume(count <= 8);
    let (shown, rest) = rows_and_rest(count, most, 0_u16, |rest, place| {
        assert!(place < count && rest & (1 << place) == 0);
        rest | 1 << place
    });
    assert!(shown <= most && (shown == count || shown == most));
    for place in 0..count {
        assert!((rest & (1 << place) != 0) == (place >= shown));
    }
}
