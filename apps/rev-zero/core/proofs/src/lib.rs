//! Proofs, not tests: each harness covers every state and event of its types.
//!
//! The protocol is included by path, so what is proved is the shipped source and
//! there is no second copy to fall out of date. Each machine is proved by
//! induction: the invariant holds at the start, and one step from *any* state that
//! satisfies it leads to another that does. That covers runs of every length.
//!
//! Three proofs name MiniSat, which answers them in less than half the time of Kani's usual solver.

#![cfg(kani)]
#![allow(dead_code)]

#[path = "../../src/cubes.rs"]
mod cubes;
#[path = "../../src/measure.rs"]
mod measure;
mod measure_proofs;
#[path = "../../src/protocol.rs"]
mod protocol;
#[path = "../../src/reuse.rs"]
mod reuse;

use protocol::*;

// ---------------------------------------------------------------- builds ----

fn any_schedule() -> BuildSchedule {
    BuildSchedule {
        wanted: kani::any(),
        building: kani::any(),
        finished: kani::any(),
        shown: kani::any(),
    }
}

fn any_build_event() -> BuildEvent {
    if kani::any() {
        BuildEvent::Changed
    } else {
        BuildEvent::Finished { revision: kani::any(), succeeded: kani::any() }
    }
}

/// Nothing on screen is newer than what finished, nothing builds backwards, and an
/// idle engine means the newest revision was attempted.
fn schedule_holds(s: &BuildSchedule) -> bool {
    s.shown <= s.finished
        && s.finished <= s.wanted
        && match s.building {
            Some(revision) => s.finished < revision && revision <= s.wanted,
            None => s.finished == s.wanted,
        }
}

#[kani::proof]
fn schedule_starts_settled() {
    assert!(schedule_holds(&build_schedule_initial()));
}

#[kani::proof]
fn schedule_invariant_is_inductive() {
    let state = any_schedule();
    // 2^64 edits are out of reach; the counter saturates rather than wraps.
    kani::assume(schedule_holds(&state) && state.wanted < u64::MAX);
    let step = build_schedule_step(state, any_build_event());
    assert!(schedule_holds(&step.next));
}

#[kani::proof]
fn screen_never_goes_back() {
    let state = any_schedule();
    kani::assume(schedule_holds(&state) && state.wanted < u64::MAX);
    let step = build_schedule_step(state, any_build_event());
    assert!(step.next.shown >= state.shown);
    assert!(step.show == (step.next.shown != state.shown));
}

#[kani::proof]
fn one_build_at_a_time_and_always_the_newest() {
    let state = any_schedule();
    kani::assume(schedule_holds(&state) && state.wanted < u64::MAX);
    let event = any_build_event();
    let step = build_schedule_step(state, event);
    if let Some(revision) = step.start {
        assert!(revision == step.next.wanted && step.next.building == Some(revision));
        let ended = matches!(event, BuildEvent::Finished { revision, .. } if state.building == Some(revision));
        assert!(state.building.is_none() || ended);
    }
}

/// With no further edits, two finished builds always settle the screen.
#[kani::proof]
fn edits_settle_in_two_builds() {
    let mut state = any_schedule();
    kani::assume(schedule_holds(&state) && state.wanted < u64::MAX);
    for _ in 0..2 {
        if let Some(revision) = state.building {
            state = build_schedule_step(state, BuildEvent::Finished { revision, succeeded: true }).next;
        }
    }
    assert!(state.building.is_none() && state.finished == state.wanted);
}

// --------------------------------------------------------------- sign-in ----

fn any_session() -> SessionState {
    SessionState { epoch: kani::any(), signed_in: kani::any(), refreshing: kani::any() }
}

fn any_outcome() -> RefreshOutcome {
    match kani::any::<u8>() % 3 {
        0 => RefreshOutcome::Renewed,
        1 => RefreshOutcome::Refused,
        _ => RefreshOutcome::Unreachable,
    }
}

fn any_session_event() -> SessionEvent {
    match kani::any::<u8>() % 4 {
        0 => SessionEvent::SignedIn,
        1 => SessionEvent::SignedOut,
        2 => SessionEvent::TokenNeeded,
        _ => SessionEvent::RefreshEnded { epoch: kani::any(), outcome: any_outcome() },
    }
}

#[kani::proof]
fn only_a_signed_in_session_refreshes() {
    let state = any_session();
    kani::assume(state.signed_in || !state.refreshing);
    let step = session_step(state, any_session_event());
    assert!(step.next.signed_in || !step.next.refreshing);
}

/// The same refresh token is never in flight twice.
#[kani::proof]
fn refresh_token_is_never_sent_twice() {
    let state = any_session();
    let step = session_step(state, any_session_event());
    if let SessionEffect::Refresh { epoch } = step.effect {
        assert!(state.signed_in && !state.refreshing && step.next.refreshing && epoch == state.epoch);
    }
}

/// A late answer cannot sign anyone back in, whichever sign-in it came from.
#[kani::proof]
fn signing_out_is_final() {
    let state = any_session();
    let out = session_step(state, SessionEvent::SignedOut).next;
    let late = SessionEvent::RefreshEnded { epoch: kani::any(), outcome: any_outcome() };
    let step = session_step(out, late);
    assert!(!step.next.signed_in && step.effect == SessionEffect::None);
}

/// An answer to an earlier sign-in's refresh never touches the current one.
#[kani::proof]
fn earlier_sign_in_cannot_disturb_this_one() {
    let state = any_session();
    let epoch: u64 = kani::any();
    kani::assume(epoch != state.epoch);
    let step = session_step(state, SessionEvent::RefreshEnded { epoch, outcome: any_outcome() });
    assert!(step.next == state && step.effect == SessionEffect::None);
}

/// A code is spent only when it answers this attempt and nothing went wrong, and a stranger's
/// answer is never shown as the page's own.
#[kani::proof]
fn only_our_own_answer_signs_in() {
    let (is_ours, has_code, has_error) = (kani::any(), kani::any(), kani::any());
    let answer = sign_in_answer(is_ours, has_code, has_error);
    assert!((answer == SignInAnswer::Exchange) == (is_ours && has_code && !has_error));
    assert!((answer == SignInAnswer::Foreign) == !is_ours);
}

// --------------------------------------------------- spoken conversation ----

fn any_talk() -> TalkState {
    let phase = match kani::any::<u8>() % 3 {
        0 => TalkPhase::Off,
        1 => TalkPhase::Opening,
        _ => TalkPhase::Live,
    };
    TalkState { phase, epoch: kani::any(), working: kani::any(), waiting: kani::any() }
}

fn any_talk_event() -> TalkEvent {
    match kani::any::<u8>() % 6 {
        0 => TalkEvent::Pressed,
        1 => TalkEvent::Opened { epoch: kani::any() },
        2 => TalkEvent::Lost { epoch: kani::any() },
        3 => TalkEvent::Left,
        4 => TalkEvent::Asked { epoch: kani::any() },
        _ => TalkEvent::WorkEnded,
    }
}

/// A request waits only for work that is still running.
fn talk_holds(s: &TalkState) -> bool {
    s.working || !s.waiting
}

#[kani::proof]
fn talk_starts_off_and_its_invariant_is_inductive() {
    assert!(talk_holds(&talk_initial()) && talk_initial().phase == TalkPhase::Off);
    let state = any_talk();
    kani::assume(talk_holds(&state));
    assert!(talk_holds(&talk_step(state, any_talk_event()).next));
}

/// The microphone goes on only when a conversation the person started becomes live, and every way
/// out of a conversation switches it off.
#[kani::proof]
fn microphone_is_on_only_in_a_live_conversation() {
    let state = any_talk();
    let event = any_talk_event();
    let step = talk_step(state, event);
    let became_live = state.phase != TalkPhase::Live && step.next.phase == TalkPhase::Live;
    assert!((step.effect == TalkEffect::Listen) == became_live);
    if became_live {
        assert!(state.phase == TalkPhase::Opening && event == TalkEvent::Opened { epoch: state.epoch });
    }
    let went_off = state.phase != TalkPhase::Off && step.next.phase == TalkPhase::Off;
    assert!((step.effect == TalkEffect::Close) == went_off);
}

/// Only the person starts a conversation, and pressing again or leaving always ends it.
#[kani::proof]
fn the_person_decides_when_to_talk() {
    let state = any_talk();
    let event = any_talk_event();
    let step = talk_step(state, event);
    if state.phase == TalkPhase::Off && step.next.phase != TalkPhase::Off {
        assert!(event == TalkEvent::Pressed);
    }
    if state.phase != TalkPhase::Off && matches!(event, TalkEvent::Pressed | TalkEvent::Left) {
        assert!(step.next.phase == TalkPhase::Off);
    }
}

/// A late answer from an earlier conversation changes nothing.
#[kani::proof]
fn an_earlier_conversation_cannot_disturb_this_one() {
    let state = any_talk();
    let epoch: u64 = kani::any();
    kani::assume(epoch != state.epoch);
    for event in [TalkEvent::Opened { epoch }, TalkEvent::Lost { epoch }, TalkEvent::Asked { epoch }] {
        let step = talk_step(state, event);
        assert!(step.next == state && step.effect == TalkEffect::None);
    }
}

/// The assistant gets one spoken request at a time, and a new one only once the last has ended.
#[kani::proof]
fn one_spoken_request_at_a_time() {
    let state = any_talk();
    kani::assume(talk_holds(&state));
    let event = any_talk_event();
    let step = talk_step(state, event);
    if step.effect == TalkEffect::Work {
        assert!(step.next.working && !step.next.waiting);
        assert!(!state.working || event == TalkEvent::WorkEnded);
    }
}

/// Whatever is asked in a live conversation is worked on, at once or right after what it corrects,
/// also when the person hangs up in between. Work that nothing replaced is reported.
#[kani::proof]
fn a_spoken_request_is_never_lost() {
    let state = any_talk();
    kani::assume(talk_holds(&state) && state.phase == TalkPhase::Live);
    let asked = talk_step(state, TalkEvent::Asked { epoch: state.epoch });
    assert!(asked.next.working && (asked.effect == TalkEffect::Work || asked.next.waiting));
    let after = if kani::any() { talk_step(asked.next, TalkEvent::Left).next } else { asked.next };
    let ended = talk_step(after, TalkEvent::WorkEnded);
    if after.waiting {
        assert!(ended.effect == TalkEffect::Work);
    } else {
        assert!(!ended.next.working && (ended.effect == TalkEffect::Report) == (after.phase == TalkPhase::Live));
    }
}

// ------------------------------------------------------------ agent turns ----

fn any_verdict() -> Verdict {
    match kani::any::<u8>() % 4 {
        0 => Verdict::Unchecked,
        1 => Verdict::Sound,
        2 => Verdict::Doubtful,
        _ => Verdict::Broken,
    }
}

fn any_turn() -> TurnState {
    TurnState {
        steps: kani::any(),
        failures: kani::any(),
        repairs: kani::any(),
        verdict: any_verdict(),
        told: kani::any(),
    }
}

/// Every way the loop can move on: an answer from the model, or the end of a check.
fn any_turn_move(state: TurnState) -> TurnStep {
    if kani::any() {
        turn_step(state, kani::any(), kani::any())
    } else {
        turn_checked(state, any_verdict(), kani::any())
    }
}

/// Every turn ends: the step count rises each time and tools stop at the limit.
#[kani::proof]
fn turns_are_bounded() {
    let state = any_turn();
    let step = turn_step(state, kani::any(), kani::any());
    if step.decision == TurnDecision::RunTools {
        assert!(step.next.steps > state.steps && step.next.steps < MAXIMUM_TURN_STEPS);
        assert!(state.failures < MAXIMUM_FAILURES_IN_A_ROW);
    }
}

/// Findings go back a limited number of times, and never past the step limit.
#[kani::proof]
fn repairs_are_bounded() {
    let state = any_turn();
    let step = any_turn_move(state);
    assert!(step.next.repairs >= state.repairs);
    if step.decision == TurnDecision::Repair {
        assert!(step.next.repairs > state.repairs && step.next.repairs <= MAXIMUM_REPAIRS);
        assert!(step.next.steps < MAXIMUM_TURN_STEPS && step.next.told);
    }
}

/// A check is always followed by something else, so checking cannot loop.
#[kani::proof]
fn a_check_never_asks_for_another() {
    let step = turn_checked(any_turn(), any_verdict(), kani::any());
    assert!(step.decision != TurnDecision::Check && step.next.verdict != Verdict::Unchecked);
}

/// The turn never ends quietly on a model that was not measured, that is broken, or that
/// differs from what was meant without the assistant having been told.
#[kani::proof]
fn a_quiet_finish_is_a_checked_model() {
    let step = any_turn_move(any_turn());
    if step.decision == TurnDecision::Finish {
        assert!(step.next.verdict == Verdict::Sound || (step.next.verdict == Verdict::Doubtful && step.next.told));
    }
}

/// Any change to the model, by a tool that worked or one that failed, needs a new check.
#[kani::proof]
fn every_change_is_checked() {
    let changed = turn_tool_result(any_turn(), kani::any(), true);
    let step = turn_step(changed, false, false);
    assert!(step.decision == TurnDecision::Check);
}

/// Without a change, a tool result cannot hide what the last check found.
#[kani::proof]
fn looking_does_not_clear_a_finding() {
    let state = any_turn();
    let next = turn_tool_result(state, kani::any(), false);
    assert!(next.verdict == state.verdict && next.told == state.told);
}

#[kani::proof]
fn stop_always_wins() {
    assert!(turn_step(any_turn(), kani::any(), true).decision == TurnDecision::Stopped);
    assert!(turn_checked(any_turn(), any_verdict(), true).decision == TurnDecision::Stopped);
}

#[kani::proof]
fn stale_edits_never_land() {
    let (base, current): (u64, u64) = (kani::any(), kani::any());
    kani::assume(current > base);
    assert!(!edit_is_current(base, current));
}

/// A name the assistant may write stays inside the project's folder and never names a file the
/// app keeps there. Longer names add only more of the same letters.
#[kani::proof]
#[kani::unwind(13)]
fn written_files_stay_in_the_project() {
    let bytes: [u8; 12] = kani::any();
    let length = any_below(13);
    let path = &bytes[..length];
    kani::assume(names_model_file(path));
    assert!(path[0] != b'/');
    let mut dots = 0;
    for i in 0..length {
        dots += usize::from(path[i] == b'.');
        assert!(path[i] != b'\\' && path[i] != 0);
        // No folder is empty, and none is `.` or `..`, which would lead out.
        assert!(path[i] != b'/' || i + 1 < length && path[i + 1] != b'/' && path[i + 1] != b'.');
    }
    assert!(dots == 1);
    let model = path.ends_with(b".scad") || path.ends_with(b".field") || path.ends_with(b".ts");
    assert!(model || path.ends_with(b".usda"));
}

// ------------------------------------------------------ choosing a model ----

fn any_demand() -> Demand {
    match kani::any::<u8>() % 3 {
        0 => Demand::Quick,
        1 => Demand::Standard,
        _ => Demand::Demanding,
    }
}

const OFFERS: usize = 5;

fn any_offers() -> [ModelOffer; OFFERS] {
    core::array::from_fn(|_| ModelOffer { suits: any_demand(), can_answer: kani::any() })
}

/// The model asked can answer, one is found whenever there is one, a weaker one than the work
/// needs is asked only when nothing as strong can answer, and the order of preference holds.
#[kani::proof]
#[kani::unwind(7)]
fn the_model_asked_can_answer() {
    let (offers, wanted) = (any_offers(), any_demand());
    let picked = pick_model(&offers, wanted);
    assert_eq!(picked.is_some(), offers.iter().any(|o| o.can_answer));
    if let Some(at) = picked {
        assert!(offers[at].can_answer);
        for (place, other) in offers.iter().enumerate().filter(|(_, o)| o.can_answer) {
            assert!(offers[at].suits >= wanted || other.suits < wanted);
            assert!(offers[at].suits == wanted || other.suits != wanted);
            assert!(other.suits != offers[at].suits || at <= place);
        }
    }
}

/// When every model asked fails and is then taken off the list, asking ends: no model is asked twice.
#[kani::proof]
#[kani::unwind(7)]
fn asking_other_models_ends() {
    let (mut offers, wanted) = (any_offers(), any_demand());
    for _ in 0..OFFERS {
        let Some(at) = pick_model(&offers, wanted) else { return };
        assert!(offers[at].can_answer);
        offers[at].can_answer = false;
    }
    assert!(pick_model(&offers, wanted).is_none());
}

/// More likely to be demanding never gives a weaker model, and more likely to be quick never a stronger one.
#[kani::proof]
fn demand_follows_the_likelihoods() {
    let (quick, demanding): (u32, u32) = (kani::any(), kani::any());
    let (less, more): (u32, u32) = (kani::any(), kani::any());
    kani::assume(less <= quick && more >= demanding);
    assert!(demand(less, more) >= demand(quick, demanding));
}

// -------------------------------------------------------------- the room ----

fn any_placement() -> RoomPlacement {
    let phase = match kani::any::<u8>() % 4 {
        0 => RoomPhase::Hanging,
        1 => RoomPhase::Floating,
        2 => RoomPhase::Standing,
        _ => RoomPhase::Held,
    };
    RoomPlacement { phase, seen: kani::any(), looks: kani::any() }
}

fn any_room_event() -> RoomEvent {
    match kani::any::<u8>() % 5 {
        0 => RoomEvent::Look { height: kani::any(), is_whole: kani::any() },
        1 => RoomEvent::SetDown { on_surface: kani::any() },
        2 => RoomEvent::Grasped,
        3 => RoomEvent::Released,
        _ => RoomEvent::PlaceAgain,
    }
}

/// A run of looks at a model at rest is always about a difference worth moving for, and never as long as it takes to
/// move, because then it has moved.
fn placement_holds(s: &RoomPlacement) -> bool {
    match s.phase {
        RoomPhase::Hanging | RoomPhase::Floating => s.looks < ROOM_LOOKS_PATCH,
        RoomPhase::Standing => {
            s.looks < ROOM_LOOKS_REST && (s.looks == 0 || (ROOM_REST..=ROOM_REACH).contains(&s.seen.unsigned_abs()))
        }
        RoomPhase::Held => s.looks < ROOM_LOOKS_HELD,
    }
}

#[kani::proof]
fn placement_invariant_is_inductive() {
    assert!(placement_holds(&room_initial()));
    let state = any_placement();
    kani::assume(placement_holds(&state));
    assert!(placement_holds(&room_step(state, any_room_event()).next));
}

/// Nothing but a run of agreeing looks at a whole plane moves a model at rest, and then by no more than its reach.
#[kani::proof]
fn a_model_at_rest_lies_still() {
    let state = any_placement();
    kani::assume(placement_holds(&state) && state.phase == RoomPhase::Standing);
    let event = any_room_event();
    match room_step(state, event).effect {
        RoomEffect::None => {}
        RoomEffect::Shift { by } => {
            assert!(event == RoomEvent::Look { height: Some(by), is_whole: true });
            assert!(state.looks + 1 == ROOM_LOOKS_REST && by.abs_diff(state.seen) <= 3);
            assert!((ROOM_REST..=ROOM_REACH).contains(&by.unsigned_abs()));
        }
        RoomEffect::Stand | RoomEffect::Float => unreachable!(),
    }
}

/// After it moved, the same surface does not move it again: what is left of the difference is nothing.
#[kani::proof]
fn a_settled_model_stays_settled() {
    let state = any_placement();
    let moved = room_step(state, RoomEvent::Look { height: kani::any(), is_whole: kani::any() });
    kani::assume(matches!(moved.effect, RoomEffect::Shift { .. } | RoomEffect::Stand));
    let left: i32 = kani::any();
    kani::assume(left.unsigned_abs() < ROOM_REST);
    let again = room_step(moved.next, RoomEvent::Look { height: Some(left), is_whole: kani::any() });
    assert!(again.effect == RoomEffect::None && again.next == moved.next);
}

/// Once down, only the person takes it up again.
#[kani::proof]
fn only_the_person_takes_the_model_up() {
    let state = any_placement();
    kani::assume(matches!(state.phase, RoomPhase::Standing | RoomPhase::Held));
    let event = any_room_event();
    let next = room_step(state, event).next;
    assert!(matches!(next.phase, RoomPhase::Standing | RoomPhase::Held) || event == RoomEvent::PlaceAgain);
}

/// A steady surface is always found, in under a second of looks.
#[kani::proof]
#[kani::unwind(10)]
fn a_steady_surface_is_found() {
    let mut state = any_placement();
    kani::assume(placement_holds(&state) && matches!(state.phase, RoomPhase::Hanging | RoomPhase::Floating));
    let (height, is_whole) = (kani::any(), kani::any());
    for _ in 0..ROOM_LOOKS_PATCH {
        if matches!(state.phase, RoomPhase::Hanging | RoomPhase::Floating) {
            state = room_step(state, RoomEvent::Look { height: Some(height), is_whole }).next;
        }
    }
    assert!(state.phase == RoomPhase::Standing);
}

// ---------------------------------------------------------------- memory ----

#[kani::proof]
fn caches_leave_half_the_memory_free() {
    let available: u64 = kani::any();
    let plan = memory_plan(available);
    // Neither term can overflow: both are at most a quarter of a u64.
    assert!(plan.engine_cache_bytes + plan.gpu_bytes <= available / 2);
}

// --------------------------------------------------------------- storage ----

#[path = "../../src/codec.rs"]
mod codec;

/// Every group but the last takes at least two operands and at most four. So each level of a
/// long boolean is at most about half the one below it, and the folding ends.
#[kani::proof]
fn boolean_groups_have_two_to_four_operands() {
    let (size, last): (u32, u8) = (kani::any(), kani::any());
    if !joins_group(size, last) {
        assert!(size >= 2);
    }
    if joins_group(size, last) {
        assert!(size < 4);
    }
}

fn any_save_event() -> SaveEvent {
    match kani::any::<u8>() % 3 {
        0 => SaveEvent::Built { shapes: kani::any() },
        1 => SaveEvent::Quiet,
        _ => SaveEvent::ShapeFailed,
    }
}

/// A build reaches the disk only after every shape it names, and never after one failed.
/// `outstanding` follows the shapes independently of the machine; `failed` is whether one was
/// lost since the last build.
#[kani::proof]
fn a_saved_build_has_all_its_shapes() {
    let state = SaveState { shapes: kani::any(), build: kani::any() };
    let (mut outstanding, mut failed): (u32, bool) = (kani::any(), kani::any());
    let holds = |s: &SaveState, outstanding: u32, failed: bool| s.shapes == outstanding && !(failed && s.build);
    kani::assume(holds(&state, outstanding, failed));
    let event = any_save_event();
    let (next, effect) = save_step(state, event);
    if effect == SaveEffect::WriteBuild {
        assert!(outstanding == 0 && !failed);
    }
    match event {
        SaveEvent::Built { shapes } => (outstanding, failed) = (shapes, false),
        SaveEvent::ShapeFailed => failed = true,
        SaveEvent::Quiet => {}
    }
    if effect == SaveEffect::WriteShape {
        outstanding -= 1;
    }
    assert!(holds(&next, outstanding, failed));
}

/// Quiet moments finish the work: each one either writes something and leaves less to do, or
/// there was nothing left.
#[kani::proof]
fn saving_ends() {
    let state = SaveState { shapes: kani::any(), build: kani::any() };
    let left = |s: &SaveState| u64::from(s.shapes) + u64::from(s.build);
    let (next, effect) = save_step(state, SaveEvent::Quiet);
    if effect == SaveEffect::None {
        assert!(left(&state) == 0 && next == state);
    } else {
        assert!(left(&next) == left(&state) - 1);
    }
}

/// What is kept never passes the budget, whatever the sizes, by induction over the files.
#[kani::proof]
fn stored_geometry_fits_its_budget() {
    let (total, size, budget): (u64, u64, u64) = (kani::any(), kani::any(), kani::any());
    kani::assume(total <= budget);
    let next = keep_stored(total, size, budget).unwrap_or(total);
    assert!(next <= budget);
}

#[kani::proof]
fn stored_geometry_is_a_small_share_of_the_disk() {
    let (free, ours): (u64, u64) = (kani::any(), kani::any());
    let budget = storage_budget(free, ours);
    assert!(budget <= 1 << 30);
    assert!(u128::from(budget) * 10 <= u128::from(free) + u128::from(ours));
}

/// Any bytes at all can be read as a list, a text or an option without a panic, and a length
/// never asks for more memory than the bytes that are there.
#[kani::proof]
#[kani::unwind(3)]
fn damaged_files_are_refused_safely() {
    let bytes: [u8; 20] = kani::any();
    let length: usize = kani::any();
    kani::assume(length <= bytes.len());
    let mut reader = codec::Reader(&bytes[..length]);
    let least: usize = kani::any();
    kani::assume(least > 0);
    if let Some(count) = reader.count(least) {
        assert!(count <= reader.0.len());
    }
    let _ = reader.option(codec::Reader::u32);
    let _ = reader.array::<32>();
    if let Some(taken) = reader.bytes() {
        assert!(taken.len() <= length);
    }
}

// ----------------------------------------------------------------- reuse ----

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

// --------------------------------------------------------------- surfaces ----

fn any_below(limit: usize) -> usize {
    let value = kani::any();
    kani::assume(value < limit);
    value
}

/// Two cubes side by side draw the same lines on the face they share, the opposite way round, so
/// the surface has no hole between any two cubes of any grid.
#[kani::proof]
#[kani::solver(minisat)]
#[kani::unwind(9)]
fn neighbouring_cubes_agree() {
    let (axis, near, far): (usize, u8, u8) = (any_below(3), kani::any(), kani::any());
    let corner = any_below(8);
    let bit = 1 << axis;
    // The far cube starts where the near one ends: its low side is the near one's high side.
    for c in 0..8 {
        kani::assume(c & bit == 0 || near >> c & 1 == far >> (c ^ bit) & 1);
    }
    let (here, there) = (cubes::lines(near, axis, 1), cubes::lines(far, axis, 0));
    let moved = |index: usize| {
        let edge = cubes::edge(index);
        assert!(edge.axis != axis && edge.corner & bit != 0);
        cubes::index(cubes::Edge { corner: edge.corner ^ bit, ..edge })
    };
    let count = |lines: &[Option<(usize, usize)>; 2]| lines.iter().flatten().count();
    assert!(count(&here) == count(&there));
    for (from, to) in here.into_iter().flatten() {
        assert!(there.contains(&Some((moved(to), moved(from)))));
    }
    // The numbering of edges goes both ways.
    let edge = cubes::Edge { axis, corner: corner & !bit };
    assert!(cubes::edge(cubes::index(edge)) == edge);
}

/// On each face, a line starts at every edge where the solid is entered, ends at every edge where
/// it is left, and there are no others.
#[kani::proof]
#[kani::unwind(9)]
fn lines_join_every_crossing() {
    let (inside, axis, side): (u8, usize, usize) = (kani::any(), any_below(3), any_below(2));
    let corners = cubes::face(axis, side);
    let i = any_below(4);
    let (a, b) = (corners[i], corners[(i + 1) % 4]);
    let (enters, leaves) = (inside >> a & 1 < inside >> b & 1, inside >> a & 1 > inside >> b & 1);
    let edge = cubes::index(cubes::Edge { axis: (a ^ b).trailing_zeros() as usize, corner: a & b });
    let lines = cubes::lines(inside, axis, side);
    assert!(lines.iter().flatten().filter(|(from, _)| *from == edge).count() == usize::from(enters));
    assert!(lines.iter().flatten().filter(|(_, to)| *to == edge).count() == usize::from(leaves));
}

/// Each edge is on two faces, and they go along it in opposite directions. With the rule above,
/// every crossed edge has one line in and one line out, so the lines of a cube close into rings.
#[kani::proof]
#[kani::unwind(7)]
fn faces_meet_in_opposite_directions() {
    let cubes::Edge { axis, corner } = cubes::edge(any_below(12));
    let (low, high) = (corner, corner | 1 << axis);
    let (mut up, mut down) = (0, 0);
    for face in 0..6 {
        let corners = cubes::face(face / 2, face % 2);
        for i in 0..4 {
            let along = (corners[i], corners[(i + 1) % 4]);
            up += u8::from(along == (low, high));
            down += u8::from(along == (high, low));
        }
    }
    assert!(low != high && up == 1 && down == 1);
}

// ---------------------------------------------------- installing a model ----

fn any_install() -> InstallState {
    let phase = match kani::any::<u8>() % 7 {
        0 => InstallPhase::Absent,
        1 => InstallPhase::Fetching,
        2 => InstallPhase::Checking,
        3 => InstallPhase::Paused,
        4 => InstallPhase::Ready,
        5 => InstallPhase::Damaged,
        _ => InstallPhase::Removing,
    };
    let hold = match kani::any::<u8>() % 5 {
        0 => Hold::None,
        1 => Hold::Asked,
        2 => Hold::Space,
        3 => Hold::MobileData,
        _ => Hold::Failed,
    };
    InstallState {
        phase,
        hold,
        files: kani::any(),
        kept: kani::any(),
        epoch: kani::any(),
        failures: kani::any(),
        mobile_data: kani::any(),
    }
}

fn any_failure() -> FetchFailure {
    match kani::any::<u8>() % 3 {
        0 => FetchFailure::Connection,
        1 => FetchFailure::Space,
        _ => FetchFailure::Refused,
    }
}

fn any_install_event() -> InstallEvent {
    match kani::any::<u8>() % 10 {
        0 => InstallEvent::Start { files: kani::any(), room: kani::any(), wifi: kani::any() },
        1 => InstallEvent::Resume { room: kani::any(), wifi: kani::any() },
        2 => InstallEvent::AllowMobileData { room: kani::any() },
        3 => InstallEvent::Pause,
        4 => InstallEvent::Arrived { epoch: kani::any() },
        5 => InstallEvent::Checked { epoch: kani::any(), matches: kani::any() },
        6 => InstallEvent::Failed { epoch: kani::any(), failure: any_failure() },
        7 => InstallEvent::Spoiled,
        8 => InstallEvent::Remove,
        _ => InstallEvent::Removed,
    }
}

fn under_way(s: &InstallState) -> bool {
    matches!(s.phase, InstallPhase::Fetching | InstallPhase::Checking)
}

/// The files kept are files of the model, and it is ready exactly when all are. Only a pause has a
/// reason, too many failures end in one, and a model that is not there leaves nothing behind.
fn install_holds(s: &InstallState) -> bool {
    let absent = s.phase == InstallPhase::Absent;
    s.kept <= s.files
        && s.files <= MAXIMUM_MODEL_FILES
        && (absent || s.files >= 1)
        && (s.phase == InstallPhase::Ready) == (s.files >= 1 && s.kept == s.files)
        && (s.hold != Hold::None) == (s.phase == InstallPhase::Paused)
        && (!under_way(s) || s.failures < MAXIMUM_FETCH_FAILURES)
        && (!absent || s.kept == 0 && s.failures == 0 && !s.mobile_data)
}

/// Any state the machine can be in, any event, and the step they make.
fn any_install_step() -> (InstallState, InstallEvent, InstallStep) {
    let (state, event) = (any_install(), any_install_event());
    kani::assume(install_holds(&state));
    (state, event, install_step(state, event))
}

#[kani::proof]
fn install_starts_absent() {
    assert!(install_holds(&install_initial()));
}

#[kani::proof]
fn install_invariant_is_inductive() {
    let (_, _, step) = any_install_step();
    assert!(install_holds(&step.state));
}

/// A file that did not match is never counted, and neither is the answer of an earlier check.
#[kani::proof]
fn only_a_matching_check_keeps_a_file() {
    let (state, event, step) = any_install_step();
    if step.state.kept > state.kept {
        assert!(step.state.kept == state.kept + 1 && state.phase == InstallPhase::Checking);
        assert!(event == InstallEvent::Checked { epoch: state.epoch, matches: true });
    }
}

#[kani::proof]
fn ready_only_after_every_file() {
    let (state, event, step) = any_install_step();
    let becomes_ready = state.phase != InstallPhase::Ready && step.state.phase == InstallPhase::Ready;
    if becomes_ready {
        assert!(state.phase == InstallPhase::Checking && state.kept + 1 == state.files);
        assert!(event == InstallEvent::Checked { epoch: state.epoch, matches: true });
    }
    assert!(becomes_ready == (step.effect == InstallEffect::Finish));
}

#[kani::proof]
fn old_answers_change_nothing() {
    let (state, event, step) = any_install_step();
    if let InstallEvent::Arrived { epoch } | InstallEvent::Checked { epoch, .. } | InstallEvent::Failed { epoch, .. } = event {
        if epoch != state.epoch {
            assert!(step.state == state && step.effect == InstallEffect::None);
        }
    }
}

/// Whatever starts carries the number of the state it leads to and is about a file of the model.
/// A transfer has a new number, and so has every way out of one but its own answer, which ends it.
/// So two are never listened to at once.
#[kani::proof]
fn one_transfer_at_a_time() {
    let (state, event, step) = any_install_step();
    let next = step.state;
    match step.effect {
        InstallEffect::Fetch { file, epoch, .. } => {
            assert!(next.phase == InstallPhase::Fetching && epoch == next.epoch && epoch != state.epoch);
            assert!(file == next.kept && file < next.files);
        }
        InstallEffect::Check { file, epoch } => {
            assert!(next.phase == InstallPhase::Checking && epoch == next.epoch);
            assert!(file == next.kept && file < next.files);
        }
        // Nothing starts silently, and nothing that was under way is left running.
        _ => assert!(!under_way(&next) || next == state),
    }
    if under_way(&state) && next.phase != state.phase {
        let answered = match event {
            InstallEvent::Arrived { epoch } => state.phase == InstallPhase::Fetching && epoch == state.epoch,
            InstallEvent::Checked { epoch, .. } => state.phase == InstallPhase::Checking && epoch == state.epoch,
            InstallEvent::Failed { epoch, .. } => state.phase == InstallPhase::Fetching && epoch == state.epoch,
            _ => false,
        };
        assert!(answered || next.epoch != state.epoch);
        // Out of a transfer or a check without an answer means it was told to stop.
        assert!(answered || matches!(step.effect, InstallEffect::Stop | InstallEffect::Delete));
    }
}

#[kani::proof]
fn a_pause_holds() {
    let (state, event, step) = any_install_step();
    if state.phase == InstallPhase::Paused && state.hold == Hold::Asked {
        let person = matches!(event, InstallEvent::Resume { .. } | InstallEvent::Remove);
        assert!(person || step.state == state && step.effect == InstallEffect::None);
    }
}

#[kani::proof]
fn mobile_data_only_when_allowed() {
    let (state, event, step) = any_install_step();
    if let InstallEffect::Fetch { mobile_data, .. } = step.effect {
        assert!(mobile_data == step.state.mobile_data);
    }
    if step.state.mobile_data && !state.mobile_data {
        assert!(matches!(event, InstallEvent::AllowMobileData { .. }));
    }
    if state.mobile_data && !step.state.mobile_data {
        assert!(event == InstallEvent::Removed);
    }
    // Without Wi-Fi and without leave, nothing the person starts goes out.
    if let InstallEvent::Start { wifi: false, .. } | InstallEvent::Resume { wifi: false, .. } = event {
        assert!(state.mobile_data || step.effect == InstallEffect::None);
    }
}

#[kani::proof]
fn no_fetch_without_room() {
    let (_, event, step) = any_install_step();
    if let InstallEvent::Start { room, .. } | InstallEvent::Resume { room, .. } | InstallEvent::AllowMobileData { room } = event {
        assert!(room || !matches!(step.effect, InstallEffect::Fetch { .. }));
    }
}

/// With the limit in the invariant: three failures in a row always pause.
#[kani::proof]
fn failures_end_in_a_pause() {
    let (state, event, step) = any_install_step();
    let failed = match event {
        InstallEvent::Checked { epoch, matches: false } => state.phase == InstallPhase::Checking && epoch == state.epoch,
        InstallEvent::Failed { epoch, .. } => state.phase == InstallPhase::Fetching && epoch == state.epoch,
        _ => false,
    };
    if failed {
        let counted = step.state.phase == InstallPhase::Fetching && step.state.failures == state.failures + 1;
        assert!(counted || step.state.phase == InstallPhase::Paused);
    }
}

#[kani::proof]
fn remove_is_final() {
    let (state, event, step) = any_install_step();
    if state.phase == InstallPhase::Removing {
        if event == InstallEvent::Removed {
            assert!(step.state.phase == InstallPhase::Absent && step.effect == InstallEffect::None);
        } else {
            assert!(step.state == state && step.effect == InstallEffect::None);
        }
    } else if event == InstallEvent::Remove && state.phase != InstallPhase::Absent {
        assert!(step.state.phase == InstallPhase::Removing && step.effect == InstallEffect::Delete);
    }
}

#[kani::proof]
fn running_matches_the_phase() {
    let state = any_install();
    kani::assume(install_holds(&state));
    let InstallState { kept: file, epoch, mobile_data, .. } = state;
    let expected = match state.phase {
        InstallPhase::Fetching => InstallEffect::Fetch { file, epoch, mobile_data, fresh: false },
        InstallPhase::Checking => InstallEffect::Check { file, epoch },
        InstallPhase::Removing => InstallEffect::Delete,
        _ => InstallEffect::None,
    };
    assert!(install_running(state) == expected);
}

#[kani::proof]
fn room_never_overflows() {
    let (free, remaining): (u64, u64) = (kani::any(), kani::any());
    let wanted = u128::from(remaining) + u128::from(STORAGE_RESERVE);
    assert!(has_room(free, remaining) == (u128::from(free) >= wanted));
    assert!(!has_room(free, remaining) || free >= remaining);
}

// ---------------------------------------------------------- model memory ----

fn any_model_memory() -> ModelMemory {
    let holder = match kani::any::<u8>() % 3 {
        0 => Holder::Nobody,
        1 => Holder::Decider,
        _ => Holder::Language,
    };
    ModelMemory { holder, loaded: kani::any(), answering: kani::any(), warned: kani::any() }
}

fn any_memory_event() -> MemoryEvent {
    match kani::any::<u8>() % 9 {
        0 => MemoryEvent::DecisionAsked,
        1 => MemoryEvent::LanguageAsked,
        2 => MemoryEvent::Measured { fits: kani::any() },
        3 => MemoryEvent::LoadFailed,
        4 => MemoryEvent::AnswerEnded,
        5 => MemoryEvent::Warning,
        6 => MemoryEvent::Background,
        7 => MemoryEvent::Rested,
        _ => MemoryEvent::Deleted,
    }
}

/// Only a language model loads or answers, a warning belongs to an answer, and the memory is not
/// held for a model that is neither there nor awaited.
fn memory_holds(s: &ModelMemory) -> bool {
    let language = s.holder == Holder::Language;
    (!s.loaded || language) && (!s.answering || language) && (!s.warned || s.answering) && (!language || s.loaded || s.answering)
}

fn any_memory_step() -> (ModelMemory, MemoryEvent, MemoryStep) {
    let (state, event) = (any_model_memory(), any_memory_event());
    kani::assume(memory_holds(&state));
    (state, event, model_memory_step(state, event))
}

#[kani::proof]
fn memory_starts_empty() {
    assert!(memory_holds(&model_memory_initial()));
}

#[kani::proof]
fn memory_invariant_is_inductive() {
    let (_, _, step) = any_memory_step();
    assert!(memory_holds(&step.state));
}

#[kani::proof]
fn no_decision_beside_a_language_model() {
    let (state, event, step) = any_memory_step();
    if step.effect == MemoryEffect::Decide {
        assert!(state.holder != Holder::Language && step.state.holder == Holder::Decider);
    }
    if event == MemoryEvent::DecisionAsked && state.holder == Holder::Language {
        assert!(step.state == state && step.effect == MemoryEffect::Refuse);
    }
}

/// The decider is gone before anything is measured, and nothing loads that was not measured.
#[kani::proof]
fn a_model_loads_only_when_it_fits() {
    let (state, event, step) = any_memory_step();
    let loads = step.effect == MemoryEffect::Load;
    if loads {
        assert!(event == MemoryEvent::Measured { fits: true } && !state.loaded);
    }
    assert!(loads == (step.state.loaded && !state.loaded));
    if state.holder != Holder::Language && step.state.holder == Holder::Language {
        assert!(step.effect == MemoryEffect::Free);
    }
}

#[kani::proof]
fn the_background_holds_nothing() {
    let (state, _, _) = any_memory_step();
    let step = model_memory_step(state, MemoryEvent::Background);
    assert!(step.state == model_memory_initial());
    // What was held is given back, not forgotten.
    let held = state.holder != Holder::Nobody;
    assert!(held == matches!(step.effect, MemoryEffect::Unload | MemoryEffect::Stop));
}

/// The first warning is remembered until the answer ends, whatever happens in between, and the
/// second one stops it.
#[kani::proof]
fn a_second_warning_stops_the_answer() {
    let (state, _, step) = any_memory_step();
    if state.answering {
        let first = model_memory_step(state, MemoryEvent::Warning);
        if state.warned {
            assert!(first.state == model_memory_initial() && first.effect == MemoryEffect::Stop);
            assert!(step.state.warned || !step.state.answering);
        } else {
            assert!(first.state.answering && first.state.warned && first.effect == MemoryEffect::Free);
        }
    }
}

#[kani::proof]
fn fits_never_overflows() {
    let (available, need): (u64, u64) = (kani::any(), kani::any());
    let beside = |extra: u64| u128::from(available) >= u128::from(need) + u128::from(extra);
    assert!(model_fits(available, need) == beside(MODEL_HEADROOM));
    assert!(model_could_fit(available, need) == beside(APP_FLOOR));
    assert!(!model_fits(available, need) || available > need);
}

// ------------------------------------------------------------ the window ----

fn any_need() -> ContextNeed {
    ContextNeed {
        fixed: kani::any(),
        request: kani::any(),
        last: kani::any(),
        history: kani::any(),
        screen: kani::any(),
        values: kani::any(),
        reply: kani::any(),
    }
}

fn any_cut() -> Cut {
    match kani::any::<u8>() % 4 {
        0 => Cut::Whole,
        1 => Cut::NoHistory,
        2 => Cut::ValuesOnly,
        _ => Cut::TooLong,
    }
}

#[kani::proof]
#[kani::unwind(5)]
fn the_plan_fits_the_window() {
    let (window, need): (u32, ContextNeed) = (kani::any(), any_need());
    let cut = context_plan(window, need);
    assert!(cut == Cut::TooLong || context_size(need, cut) <= u64::from(window));
}

#[kani::proof]
#[kani::unwind(5)]
fn the_plan_keeps_what_fits() {
    let (window, need, other): (u32, ContextNeed, Cut) = (kani::any(), any_need(), any_cut());
    // No richer level than the one picked would have fitted.
    if other < context_plan(window, need) {
        assert!(context_size(need, other) > u64::from(window));
    }
}

#[kani::proof]
fn shorter_ends() {
    let cut = any_cut();
    let next = context_shorter(cut);
    assert!(next > cut || cut == Cut::TooLong && next == Cut::TooLong);
    assert!(context_shorter(context_shorter(next)) == Cut::TooLong);
}

/// The size is the exact sum of what the level sends.
#[kani::proof]
fn sizes_never_overflow() {
    let (need, cut) = (any_need(), any_cut());
    let parts = match cut {
        Cut::Whole => [need.fixed, need.request, need.last, need.reply, need.screen, need.history],
        Cut::NoHistory => [need.fixed, need.request, need.last, need.reply, need.screen, 0],
        Cut::ValuesOnly => [need.fixed, need.request, need.last, need.reply, need.values, 0],
        Cut::TooLong => [0; 6],
    };
    let [a, b, c, d, e, f] = parts.map(u128::from);
    assert!(u128::from(context_size(need, cut)) == a + b + c + d + e + f);
    assert!(estimated_tokens(kani::any()) > 0);
}

// ------------------------------------------------ where a request may go ----

#[kani::proof]
fn a_chosen_device_model_never_leaves() {
    let ready = kani::any();
    let answer = route(true, kani::any(), ready);
    assert!(answer != Route::Tau && (answer == Route::Device) == ready);
}

#[kani::proof]
fn auto_always_has_somewhere() {
    let (named, ready) = (kani::any(), kani::any());
    let answer = route(false, named, ready);
    assert!(answer != Route::Nowhere && (answer == Route::Device) == (named && ready));
}

// ------------------------------------------- changing values without a model ----

/// A value set without the assistant is always inside its range, always goes the way that was asked,
/// and is exactly the one the person said, if they said one.
#[kani::proof]
fn a_quick_value_fits_and_goes_the_right_way() {
    let (now, wanted): (i64, i64) = (kani::any(), kani::any());
    let course = match kani::any::<u8>() % 3 {
        0 => Course::Up,
        1 => Course::Down,
        _ => Course::To,
    };
    let span = Span { least: kani::any(), most: kani::any(), step: kani::any() };
    let exact: bool = kani::any();
    if let Some(value) = fit(now, wanted, course, exact, span) {
        assert!(span.least <= value && value <= span.most);
        assert!(value != now);
        assert!(course != Course::Up || value > now);
        assert!(course != Course::Down || value < now);
        assert!(!exact || value == wanted);
        assert!(exact || course != Course::To);
    }
}

/// An unsure reading is never acted on, and being surer never turns a yes into a no.
#[kani::proof]
fn only_a_sure_reading_is_acted_on() {
    let (target, way): (u32, u32) = (kani::any(), kani::any());
    if is_sure(target, way) {
        assert!(target > 500 && way > 500);
        let (more, better): (u32, u32) = (kani::any(), kani::any());
        kani::assume(more >= target && better >= way);
        assert!(is_sure(more, better));
    }
}

fn any_quick_event() -> QuickEvent {
    match kani::any::<u8>() % 3 {
        0 => QuickEvent::Read { understood: kani::any(), base: kani::any(), current: kani::any() },
        1 => QuickEvent::Changed { revision: kani::any() },
        _ => QuickEvent::Built { succeeded: kani::any(), current: kani::any() },
    }
}

fn any_quick_phase() -> QuickPhase {
    match kani::any::<u8>() % 4 {
        0 => QuickPhase::Reading,
        1 => QuickPhase::Building { revision: kani::any() },
        2 => QuickPhase::Answered,
        _ => QuickPhase::Handed,
    }
}

/// Values change only when every word was understood and the person changed nothing meanwhile. They are
/// taken back only when they are still the newest change, so nobody else's change is undone.
#[kani::proof]
fn a_quick_change_is_current_and_takes_back_only_itself() {
    let (phase, event) = (any_quick_phase(), any_quick_event());
    match quick_step(phase, event).effect {
        QuickEffect::Change => {
            assert!(phase == QuickPhase::Reading);
            assert!(matches!(event, QuickEvent::Read { understood: true, base, current } if base == current));
        }
        QuickEffect::TakeBackAndHand => {
            let QuickEvent::Built { succeeded, current } = event else { panic!() };
            assert!(!succeeded && phase == QuickPhase::Building { revision: current });
        }
        _ => {}
    }
}

/// A request ends once, with an answer or with the assistant, and never with both or neither.
#[kani::proof]
fn a_quick_request_ends_exactly_once() {
    let (phase, event) = (any_quick_phase(), any_quick_event());
    let step = quick_step(phase, event);
    let is_over = |phase| matches!(phase, QuickPhase::Answered | QuickPhase::Handed);
    let ends = matches!(step.effect, QuickEffect::Answer | QuickEffect::Hand | QuickEffect::TakeBackAndHand);
    assert!(ends == (!is_over(phase) && is_over(step.next)));
    assert!(!is_over(phase) || step == QuickStep { next: phase, effect: QuickEffect::None });
    // What each phase waits for moves it on.
    match (phase, event) {
        (QuickPhase::Reading, QuickEvent::Read { .. }) => assert!(ends || step.effect == QuickEffect::Change),
        (QuickPhase::Building { .. }, QuickEvent::Built { .. }) => assert!(ends),
        _ => {}
    }
}
