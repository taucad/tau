use crate::protocol::*;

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
