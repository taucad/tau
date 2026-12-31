//! The checklist of a part: how each of its tests stands, when the part is complete, what runs, and when the assistant may stop.
//!
//! A test has a name for what it reads of the model as it is now: the shape, how other parts lie to it, the material, the
//! loads, the limit, and the code that works it out. A result is kept under the name that it was worked out from. So how a
//! test stands is worked out each time from the names, and nothing is ever marked as out of date. `specs/verify/Checklist.lean`
//! proves for any model and any history that such a result is the true one, that a change leaves alone what does not read it,
//! and that nothing is worked out twice.
//!
//! `N` is a name: 16 bytes in the app, a small number in the proofs.

use super::{LimitSide, StudyMet, Verdict, within};

/// How a test stands for the model as it is now. That one is running is no state: until it is done, this holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TestState {
    /// It keeps its limit, with how far off the answer can be counted in.
    Passed,
    Failed,
    /// It was worked out, and nobody can say: the limit lies within the error, or the error is not known, or the question has
    /// no answer. Running it again would say the same.
    Unclear,
    /// There is a result, of a model that read differently.
    Outdated { was: StudyMet },
    NotRun,
    /// The app has no way to test this yet.
    Beyond,
    /// The person said that it is not needed.
    SetAside,
}

/// What is known of a test beside its results.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TestKnown<N> {
    /// The name of what it reads now. `None` when the app cannot test this.
    pub now: Option<N>,
    /// Only a person's tap sets this ([`may_set_aside`]).
    pub is_set_aside: bool,
}

/// `kept` holds the results of this test, the newest first. Results of other tests are not in it.
pub fn test_state<N: PartialEq>(known: &TestKnown<N>, kept: &[(N, StudyMet)]) -> TestState {
    if known.is_set_aside {
        return TestState::SetAside;
    }
    let Some(now) = &known.now else { return TestState::Beyond };
    let mut place = 0;
    while place < kept.len() {
        if kept[place].0 == *now {
            return match kept[place].1 {
                StudyMet::Yes => TestState::Passed,
                StudyMet::No => TestState::Failed,
                StudyMet::TooClose => TestState::Unclear,
            };
        }
        place += 1;
    }
    match kept.first() {
        Some((_, was)) => TestState::Outdated { was: *was },
        None => TestState::NotRun,
    }
}

/// Results that are kept of one test. Each is of another state of the model, so an undo finds the one it had.
pub const MOST_KEPT: usize = 32;

/// Whether an older result, at this place in the list, stays when a new one is put in front.
pub fn result_stays<N: PartialEq>(older: &N, place: usize, new: &N) -> bool {
    older != new && place < MOST_KEPT - 1
}

/// Whoever asks for a test to be left out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TestAsker {
    Person,
    Assistant,
}

/// The easiest way to pass is to drop the test, so the one who has to pass cannot.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_set_aside(who: TestAsker) -> bool {
    who == TestAsker::Person
}

/// The tests of a part, or of several parts together, counted.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct TestCount {
    pub passed: u32,
    pub failed: u32,
    pub unclear: u32,
    pub outdated: u32,
    pub not_run: u32,
    pub beyond: u32,
    pub set_aside: u32,
    /// Parts that nothing at all was tested or asked of. A sum would hide them otherwise.
    pub bare: u32,
}

/// What may be said of a part, or of the whole.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum PartStanding {
    /// Every test that it needs passes, and none was left out.
    Complete,
    /// Every test that ran passes and none is open, but some were set aside or are beyond the app. Those are named with it.
    PassedSoFar,
    /// At least one test fails.
    Failing,
    /// None fails, and at least one is not clear, out of date or not run. Also when there is nothing to go by.
    Open,
}

/// Counts one part.
pub fn count_part(tests: &[TestState]) -> TestCount {
    let mut count = TestCount { bare: u32::from(tests.is_empty()), ..TestCount::default() };
    let mut place = 0;
    while place < tests.len() {
        let of = match tests[place] {
            TestState::Passed => &mut count.passed,
            TestState::Failed => &mut count.failed,
            TestState::Unclear => &mut count.unclear,
            TestState::Outdated { .. } => &mut count.outdated,
            TestState::NotRun => &mut count.not_run,
            TestState::Beyond => &mut count.beyond,
            TestState::SetAside => &mut count.set_aside,
        };
        *of = of.saturating_add(1);
        place += 1;
    }
    count
}

/// Several parts together, or the parts and the tests of the whole.
#[cfg_attr(not(kani), uniffi::export)]
pub fn count_together(one: TestCount, other: TestCount) -> TestCount {
    // Every field is named, so that a new one cannot be forgotten here.
    let TestCount { passed, failed, unclear, outdated, not_run, beyond, set_aside, bare } = other;
    TestCount {
        passed: one.passed.saturating_add(passed),
        failed: one.failed.saturating_add(failed),
        unclear: one.unclear.saturating_add(unclear),
        outdated: one.outdated.saturating_add(outdated),
        not_run: one.not_run.saturating_add(not_run),
        beyond: one.beyond.saturating_add(beyond),
        set_aside: one.set_aside.saturating_add(set_aside),
        bare: one.bare.saturating_add(bare),
    }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn standing(count: TestCount) -> PartStanding {
    let TestCount { passed, failed, unclear, outdated, not_run, beyond, set_aside, bare } = count;
    if failed > 0 {
        PartStanding::Failing
    } else if unclear > 0 || outdated > 0 || not_run > 0 || bare > 0 || passed == 0 {
        PartStanding::Open
    } else if beyond > 0 || set_aside > 0 {
        PartStanding::PassedSoFar
    } else {
        PartStanding::Complete
    }
}

/// What a test costs. The queue goes by what it measured and not by the kind of the test.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TestCost {
    Quick,
    /// It costs battery and heat, so somebody has to ask for it.
    Heavy,
}

/// Whether a test is to run now. One with an answer for the model as it is never does, whoever asks.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_due(state: TestState, cost: TestCost, is_asked: bool) -> bool {
    let is_open = match state {
        TestState::Outdated { .. } | TestState::NotRun => true,
        TestState::Passed | TestState::Failed | TestState::Unclear | TestState::Beyond | TestState::SetAside => false,
    };
    is_open && (is_asked || cost == TestCost::Quick)
}

/// Times that the assistant is sent back to a model whose tests do not pass, in one turn.
pub const MOST_SENT_BACK: u32 = 3;

/// What happens when the assistant wants to end its turn.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TurnTests {
    /// Quick tests are due or run. They are waited for, because they take a moment.
    Wait,
    /// It is told how the tests stand and goes on.
    SendBack,
    End,
    /// The turn ends, and what does not pass is said in it.
    EndOpen,
}

/// `changed` says whether this turn changed the model: what somebody else left open is not this turn's work. `quick` counts the
/// quick tests that are due or run, and `sent_back` how often it was told already.
#[cfg_attr(not(kani), uniffi::export)]
pub fn turn_tests(changed: bool, count: TestCount, quick: u32, sent_back: u32) -> TurnTests {
    if !changed {
        return TurnTests::End;
    }
    if quick > 0 {
        return TurnTests::Wait;
    }
    match standing(count) {
        PartStanding::Complete | PartStanding::PassedSoFar => TurnTests::End,
        _ if sent_back < MOST_SENT_BACK => TurnTests::SendBack,
        _ => TurnTests::EndOpen,
    }
}

/// Whether a part is the work of this turn: a test of it reads something else now than when the turn began, or was not asked
/// then. `tests` holds what each test read then, `None` when there was no such test, and what it reads now. A part that nobody
/// touched stands as it stood, and another thread may be at work on it.
pub fn is_touched<N: PartialEq>(tests: &[(Option<N>, N)]) -> bool {
    let mut place = 0;
    while place < tests.len() {
        if tests[place].0.as_ref() != Some(&tests[place].1) {
            return true;
        }
        place += 1;
    }
    false
}

/// What [`turn_tests`] means for the check that ends a turn (`turns.rs`), which counts how often the assistant is sent back.
/// `None` while quick tests are to be waited for. `waited` says that they were: they are waited for once, so that one that
/// never answers counts as open and holds nobody up.
pub fn tests_verdict(changed: bool, count: TestCount, quick: u32, waited: bool) -> Option<Verdict> {
    match turn_tests(changed, count, if waited { 0 } else { quick }, 0) {
        TurnTests::Wait => None,
        TurnTests::End => Some(Verdict::Sound),
        // Whether it is sent back once more is the turn's to say.
        TurnTests::SendBack | TurnTests::EndOpen => Some(Verdict::Broken),
    }
}

/// The shape and the tests are looked at in one check, and the worse of the two counts.
#[cfg_attr(not(kani), uniffi::export)]
pub fn worse_verdict(shape: Verdict, tests: Verdict) -> Verdict {
    match (shape, tests) {
        (Verdict::Broken, _) | (_, Verdict::Broken) => Verdict::Broken,
        (Verdict::Unchecked, _) | (_, Verdict::Unchecked) => Verdict::Unchecked,
        (Verdict::Doubtful, _) | (_, Verdict::Doubtful) => Verdict::Doubtful,
        (Verdict::Sound, Verdict::Sound) => Verdict::Sound,
    }
}

/// How a test that a part had when the turn began asks less of it now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TestEased {
    /// It is not there any more, though its part is.
    Gone,
    /// The app could test it, and cannot any more.
    Untestable,
    /// One of its limits is gone, or lets more pass.
    Looser,
    /// Its limits are as strict, but it asks something else, such as a smaller load. Nobody can say in general if that is less.
    Other,
}

/// `part_stays` says whether a part that it was about is still there: the tests of a part that was taken out go with it.
/// `could` says whether the app could test it when the turn began, and `can` whether it can now, `None` when it is gone.
/// `is_looser` says that [`limit_eased`] holds for one of its limits, and `is_other` that the question itself was edited.
pub fn test_eased(part_stays: bool, could: bool, can: Option<bool>, is_looser: bool, is_other: bool) -> Option<TestEased> {
    match can {
        None if part_stays => Some(TestEased::Gone),
        None => None,
        Some(false) if could => Some(TestEased::Untestable),
        Some(_) if is_looser => Some(TestEased::Looser),
        Some(_) if is_other => Some(TestEased::Other),
        Some(_) => None,
    }
}

/// Whether a limit lets something pass now that it did not let pass before. `now` is `None` when there is no such limit. One
/// that is no number counts as eased, because nothing can be said of it.
pub fn limit_eased(then: (LimitSide, f64), now: Option<(LimitSide, f64)>) -> bool {
    let Some((side, value)) = now else { return true };
    let is_as_strict = match side {
        LimitSide::Above => value >= then.1,
        LimitSide::Below => value <= then.1,
    };
    side != then.0 || !is_as_strict
}

/// What tests that ask less mean for the check that ends a turn. The person may have wanted it, and only the assistant can say,
/// so it is told once and may stand by it. What was eased is said to the person either way.
pub fn eased_verdict(changed: bool, eased: usize) -> Verdict {
    if changed && eased > 0 { Verdict::Doubtful } else { Verdict::Sound }
}

/// Whether the model is looked at again before the turn ends, because tests have run. What the last check found may be put
/// right by that, without a change of the model. When nothing was found or changed, there is nothing to look at again.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tests_reopen(verdict: Verdict) -> bool {
    verdict != Verdict::Sound
}

/// Longest that quick tests are waited for, in seconds. After a change the assistant goes on either way, and a test that was
/// not done is told as such. At the end of a turn one that takes longer counts as open.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tests_wait(is_end: bool) -> u32 {
    if is_end { 20 } else { 3 }
}


/// How a test that the app asks by itself stands. When its answer is not clear, the app could not tell, and no change of the
/// model is asked for by that. So it counts as beyond the app: it is never passed, and nobody is sent back for it.
#[cfg_attr(not(kani), uniffi::export)]
pub fn own_state(state: TestState) -> TestState {
    if state == TestState::Unclear { TestState::Beyond } else { state }
}

/// A number of an answer beside the limit that it has to keep.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TestAgainst {
    /// Between which two the true number is. `None` when nobody knows, and then nothing is claimed.
    pub reach: Option<(f64, f64)>,
    pub side: LimitSide,
    pub limit: f64,
}

/// Whether an answer keeps all of its limits. `None` stands for a limit on something that the answer does not say. Limits are
/// put beside kept numbers each time, so another limit needs no new run.
pub fn judged(against: &[Option<TestAgainst>]) -> StudyMet {
    let mut all = StudyMet::Yes;
    let mut place = 0;
    while place < against.len() {
        let met = match against[place] {
            // Ends in the wrong order, or that are no numbers, say nothing.
            Some(TestAgainst { reach: Some((least, most)), side, limit }) if least <= most => within(least, most, side, limit),
            _ => StudyMet::TooClose,
        };
        all = match (all, met) {
            (StudyMet::No, _) | (_, StudyMet::No) => StudyMet::No,
            (StudyMet::TooClose, _) | (_, StudyMet::TooClose) => StudyMet::TooClose,
            _ => StudyMet::Yes,
        };
        place += 1;
    }
    all
}

/// Whether a part is in one piece. `pieces` counts its closed surfaces that enclose something, and `apart` the groups of them
/// whose boxes meet. Those in one group may be joined or only near, which boxes cannot say.
pub fn in_one_piece(pieces: usize, apart: usize) -> StudyMet {
    match (pieces, apart) {
        (0, _) => StudyMet::TooClose,
        (_, 2..) => StudyMet::No,
        (1, _) => StudyMet::Yes,
        _ => StudyMet::TooClose,
    }
}

/// How far two parts may be in each other and still count as touching, in hundredths of a millimetre. Round parts in round holes
/// graze each other by the flatness of their facets.
pub const GRAZE: i64 = 5;

/// A box around something, in whole hundredths of a millimetre ([`in_steps`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TestBox {
    pub low: [i64; 3],
    pub high: [i64; 3],
}

/// Whether two parts in these boxes can take the same space. If not, there is nothing to compare.
pub fn may_clash(one: &TestBox, other: &TestBox) -> bool {
    let mut axis = 0;
    while axis < 3 {
        let low = if one.low[axis] > other.low[axis] { one.low[axis] } else { other.low[axis] };
        let high = if one.high[axis] < other.high[axis] { one.high[axis] } else { other.high[axis] };
        if high.saturating_sub(low) <= GRAZE {
            return false;
        }
        axis += 1;
    }
    true
}

/// Whether two parts that share a space in this box are in each other, which two real parts cannot be. `thick` is how thick that
/// space is on average, in steps too: twice its volume over its surface. A shaft in a hole of its own size shares a thin film.
pub fn does_clash(shared: &TestBox, thick: i64) -> bool {
    thick > GRAZE && may_clash(shared, shared)
}

/// Where the border between two steps lies. On halves of a step there are many sizes that people choose, such as 0.125, and the
/// noise of a place would put those now into one step and now into the other.
const BORDER: f64 = 0.316_227_766;

/// A number as whole steps, so that the noise in the last digits of a place does not make another name. `per` is how many steps
/// there are in one. What is no number, or too large to be a place, is a step of its own.
pub fn in_steps(value: f64, per: f64) -> i64 {
    let steps = value * per;
    if steps >= -9e12 && steps <= 9e12 { (steps + BORDER).floor() as i64 } else { i64::MIN }
}
