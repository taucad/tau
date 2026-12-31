use crate::protocol::*;

fn any_met() -> StudyMet {
    match kani::any::<u8>() {
        0 => StudyMet::Yes,
        1 => StudyMet::No,
        _ => StudyMet::TooClose,
    }
}

fn any_said() -> SaidState {
    match kani::any::<u8>() {
        0 => SaidState::Passed,
        1 => SaidState::Failed,
        2 => SaidState::Unclear,
        3 => SaidState::Outdated { was: any_met() },
        4 => SaidState::NotRun,
        5 => SaidState::Beyond,
        6 => SaidState::Answered,
        _ => SaidState::SetAside,
    }
}

/// Each state reads back from its words as itself. So no two states share their words, and a test that failed can never be
/// read as one that passed.
#[kani::proof]
#[kani::unwind(12)]
fn a_state_reads_back_as_itself() {
    let said = any_said();
    let (state, was) = said_words(said);
    assert!(said_from_words(state, was) == Some(said));
}

/// A file speaks of a result exactly when there is one that the state is about, and says of it what the record says. For up to
/// three results.
#[kani::proof]
#[kani::unwind(5)]
fn a_file_says_what_the_record_says() {
    let known: TestKnown<u8> = TestKnown { now: kani::any(), is_set_aside: kani::any() };
    let all = [(kani::any::<u8>(), any_met()), (kani::any(), any_met()), (kani::any(), any_met())];
    let many: usize = kani::any();
    kani::assume(many <= all.len());
    let state = test_state(&known, &all[..many]);
    let said = said_of(state);
    assert!(!speaks_of_result(said) || many > 0);
    assert!(speaks_of_result(said) == (many > 0 && !known.is_set_aside && known.now.is_some()));
    assert!((said == SaidState::Passed) == (state == TestState::Passed));
    assert!((said == SaidState::Failed) == (state == TestState::Failed));
}

/// A shared study says that it passed only when it had a limit and kept it, and says that it has a result, whatever came out.
/// Its state is what a list of tests says of the same result, but for a study without a limit.
#[kani::proof]
#[kani::unwind(3)]
fn a_shared_study_passes_only_a_limit_it_kept() {
    let (has_limits, met): (bool, StudyMet) = (kani::any(), any_met());
    let said = study_said(has_limits, met);
    assert!(speaks_of_result(said));
    assert!((said == SaidState::Passed) == (has_limits && met == StudyMet::Yes));
    assert!((said == SaidState::Failed) == (has_limits && met == StudyMet::No));
    let known = TestKnown { now: Some(1u8), is_set_aside: false };
    assert!(!has_limits || said == said_of(test_state(&known, &[(1, met)])));
}

/// What a sign is written as reads back as that sign, whatever follows it, and takes just its own bytes. The rest of the name
/// is read the same way, so by induction on its length every id comes back from its name, and no two ids share one.
#[kani::proof]
#[kani::unwind(5)]
fn an_id_comes_back_from_its_name() {
    let (byte, is_first): (u8, bool) = (kani::any(), kani::any());
    let sign = prim_sign(byte, is_first);
    assert!((1..=3).contains(&sign.many));
    // The bytes after it are any.
    let mut name: [u8; 6] = kani::any();
    let mut place = 0;
    while place < sign.many {
        name[place] = sign.bytes[place];
        place += 1;
    }
    let end: usize = kani::any();
    kani::assume(end >= sign.many && end <= name.len());
    assert!(id_sign(&name[..end], is_first) == Some((byte, sign.many)));
}

/// USD takes every name that is made: letters, digits and lines, and no digit in front.
#[kani::proof]
fn a_name_is_one_that_usd_takes() {
    let (byte, is_first, place): (u8, bool, usize) = (kani::any(), kani::any(), kani::any());
    let sign = prim_sign(byte, is_first);
    kani::assume(place < sign.many);
    let own = sign.bytes[place];
    assert!(own.is_ascii_alphanumeric() || own == b'_');
    assert!(!(is_first && place == 0 && own.is_ascii_digit()));
}

/// A name that is read is the one that its id is written as, so one test cannot stand in a file under two names. Reading
/// never stops the program, whatever the bytes.
#[kani::proof]
fn a_name_is_read_only_as_it_is_written() {
    let name: [u8; 4] = kani::any();
    let (end, is_first): (usize, bool) = (kani::any(), kani::any());
    kani::assume(end <= name.len());
    if let Some((byte, many)) = id_sign(&name[..end], is_first) {
        let sign = prim_sign(byte, is_first);
        assert!(many == sign.many && many > 0 && many <= end);
        let place: usize = kani::any();
        kani::assume(place < many);
        assert!(name[place] == sign.bytes[place]);
    }
}
