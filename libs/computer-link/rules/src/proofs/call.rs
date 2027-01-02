//! Proofs of `../call.rs` (LC-I4). Both sides together, with a relay between them that holds back and repeats what was
//! sent, and with a crash of either side at any time. Each proof is one step from any state that `holds` allows, so it
//! covers a run of any length. One call and one device are followed: any call, and any device, the named one or another.

use crate::call::{Call, Do, Event, Held, Move, Moved, Outcome, Row, Running, Say, Step, device_step, step};
use crate::ids::{Device, Time};

#[derive(Clone, Copy, kani::Arbitrary)]
struct World {
    /// The computer's log as its process sees it.
    log: Call,
    /// The part of it that is on disk.
    disk: Call,
    held: Held,
    /// How often the effect happened at this device.
    effects: u8,
}

fn valid(call: &Call) -> bool {
    match call.outcome {
        Some(Outcome::Away) => !call.is_claimed,
        Some(_) => call.is_claimed,
        None => true,
    }
}

fn holds(world: &World) -> bool {
    let World {
        log,
        disk,
        held,
        effects,
    } = world;
    let is_named = held.me == held.device;
    // The disk holds the beginning of the log: the call, the claim, the outcome.
    let is_beginning = disk.device == log.device
        && disk.deadline == log.deadline
        && disk.clock <= log.clock
        && (!disk.is_claimed || log.is_claimed)
        && (disk.outcome.is_none() || (disk.outcome == log.outcome && disk.is_claimed == log.is_claimed));
    let follows_log = held.device == log.device
        && (!held.is_granted || disk.is_claimed)
        && (!held.is_closed || disk.outcome.is_some());
    let device = (!held.has_claimed || is_named)
        && (!held.is_started || (is_named && held.is_granted))
        && (held.running == Running::No || (held.is_started && held.has_run.is_none()))
        && (held.has_run.is_none() || held.is_started);
    let ran = match (held.running, held.has_run) {
        (Running::BeforeEffect, _) => *effects == 0,
        (Running::AfterEffect, _) | (_, Some(true)) => *effects == 1,
        _ => *effects <= 1,
    };
    valid(log)
        && valid(disk)
        && is_beginning
        && follows_log
        && device
        && ran
        && (*effects == 0 || held.is_started)
        // The named device is the only one whose claim and result count.
        && (!is_named || !log.is_claimed || held.has_claimed)
        && (!is_named || log.outcome != Some(Outcome::Done) || held.has_run == Some(true))
}

#[derive(Clone, Copy, PartialEq, kani::Arbitrary)]
enum Happening {
    /// The device moves by itself.
    Device(Move),
    /// Something reaches the computer that was sent at some time, or time passes.
    Computer(Time, Event),
    /// The next row of the log reaches the disk. In the model: `Flush`.
    Flush,
    /// In the model: `ComputerCrash`.
    ComputerCrash,
}

/// Whether the relay can bring this about. It cannot make a record.
fn can_be(world: &World, happening: &Happening) -> bool {
    let World { disk, held, .. } = world;
    match *happening {
        Happening::Device(Move::TakeRow(Row::Claim)) => disk.is_claimed,
        Happening::Device(Move::TakeRow(Row::Outcome(outcome))) => disk.outcome == Some(outcome),
        // What another device sends is not known here, so it may be anything.
        Happening::Computer(_, Event::Claim(from)) => from != held.me || held.has_claimed,
        Happening::Computer(_, Event::Result { from, has_run }) => from != held.me || held.has_run == Some(has_run),
        _ => true,
    }
}

fn check(computer: fn(Call, Time, Event) -> Step, device: fn(Held, Move) -> Moved) {
    let world: World = kani::any();
    kani::assume(holds(&world));
    let happening: Happening = kani::any();
    kani::assume(can_be(&world, &happening));

    let mut next = world;
    match happening {
        Happening::Device(event) => {
            let Moved { next: held, act } = device(world.held, event);
            next.held = held;
            if act == Do::Run {
                // The claim is on the computer's disk, and the device's "started" is on its own.
                assert!(world.disk.is_claimed && world.held.is_started);
                assert!(world.held.me == world.log.device);
                next.effects += 1;
            }
            assert!(act != Do::SendResult { has_run: true } || world.effects == 1);
        }
        Happening::Computer(now, event) => {
            let Step { next: log, say } = computer(world.log, now, event);
            next.log = log;
            check_computer(&world, now, event, &log, say);
        }
        Happening::Flush => {
            if world.log.is_claimed && !world.disk.is_claimed {
                next.disk.is_claimed = true;
            } else {
                next.disk.outcome = world.log.outcome;
            }
        }
        Happening::ComputerCrash => next.log = world.disk,
    }
    assert!(holds(&next));

    // At most one effect, and only at the named device. "Away" is said only of a call that has not run.
    assert!(next.effects <= 1);
    assert!(next.effects == 0 || next.held.me == next.log.device);
    assert!(next.log.outcome != Some(Outcome::Away) || next.effects == 0);
    // An outcome on disk stays, so this is so in every later state.
    assert!(world.disk.outcome.is_none() || next.disk.outcome == world.disk.outcome);
    assert!(!world.disk.is_claimed || next.disk.is_claimed);

    let is_named = world.held.me == world.log.device;
    kani::cover!(next.effects > world.effects, "it runs");
    kani::cover!(
        next.effects > world.effects && world.disk.outcome.is_some(),
        "it runs after it was closed"
    );
    kani::cover!(
        next.log.outcome == Some(Outcome::Away) && world.log.outcome.is_none() && is_named,
        "away"
    );
    kani::cover!(
        next.log.outcome == Some(Outcome::Unknown) && world.log.outcome.is_none() && is_named,
        "unknown"
    );
    kani::cover!(
        next.log.outcome == Some(Outcome::Done) && world.log.outcome.is_none() && is_named,
        "done"
    );
    kani::cover!(
        happening == Happening::ComputerCrash && world.log != world.disk,
        "rows are lost"
    );
    kani::cover!(
        !is_named && matches!(happening, Happening::Device(Move::Start)),
        "another device wants to start"
    );
}

/// The computer grants only to the named device and only before the deadline, and closes a call as is right.
fn check_computer(world: &World, now: Time, event: Event, log: &Call, say: Say) {
    let before = &world.log;
    if let Say::Add(Row::Claim) = say {
        assert!(event == Event::Claim(before.device));
        assert!(now < before.deadline && before.clock < before.deadline);
        assert!(before.outcome.is_none() && !before.is_claimed && log.is_claimed);
    } else {
        assert!(log.is_claimed == before.is_claimed);
    }
    if let Say::Add(Row::Outcome(outcome)) = say {
        assert!(before.outcome.is_none() && log.outcome == Some(outcome));
        assert!((outcome == Outcome::Away) == !before.is_claimed);
        assert!((outcome == Outcome::Done) == matches!(event, Event::Result { has_run: true, .. }));
    } else {
        assert!(log.outcome == before.outcome);
    }
    // At the deadline every open call is closed (LC-I5).
    if event == Event::Tick && now >= before.deadline {
        assert!(log.outcome.is_some());
    }
}

#[kani::proof]
fn a_new_call_has_not_run() {
    let (me, device): (Device, Device) = kani::any();
    let log = Call::ask(device, kani::any(), kani::any());
    assert!(holds(&World {
        log,
        disk: log,
        held: Held::take(me, device),
        effects: 0
    }));
    kani::cover!(me == device);
}

#[kani::proof]
fn a_call_runs_at_most_once_and_away_is_true() {
    check(step, device_step);
}

/// Any device that holds the row runs it. In the model: `Addressed`.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_any_device_runs() {
    check(step, |state, event| {
        let moved = device_step(
            Held {
                me: state.device,
                ..state
            },
            event,
        );
        Moved {
            next: Held {
                me: state.me,
                ..moved.next
            },
            ..moved
        }
    });
}

/// The device starts without seeing its claim in the log.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_runs_without_a_claim() {
    check(step, |state, event| match event {
        Move::Start => {
            let moved = device_step(
                Held {
                    is_granted: true,
                    ..state
                },
                event,
            );
            Moved {
                next: Held {
                    is_granted: state.is_granted,
                    ..moved.next
                },
                ..moved
            }
        }
        _ => device_step(state, event),
    });
}

/// "Started" is not on disk, so the call runs again after a restart. In the model: `StartedMark`.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_no_started_mark() {
    check(step, |state, event| match event {
        Move::Start => device_step(
            Held {
                is_started: false,
                ..state
            },
            event,
        ),
        _ => device_step(state, event),
    });
}

/// "Done" is written before the effect. In the model: `DoneAfter`.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_done_before_the_effect() {
    check(step, |state, event| match event {
        Move::Finish if state.running == Running::BeforeEffect => device_step(
            Held {
                running: Running::AfterEffect,
                ..state
            },
            event,
        ),
        _ => device_step(state, event),
    });
}

/// At the deadline the log says "away", also of a call that was claimed. In the model: `Deadline = "away"`.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_away_after_a_claim() {
    check(
        |state, now, event| match event {
            Event::Tick => {
                let step = step(
                    Call {
                        is_claimed: false,
                        ..state
                    },
                    now,
                    event,
                );
                Step {
                    next: Call {
                        is_claimed: state.is_claimed,
                        ..step.next
                    },
                    ..step
                }
            }
            _ => step(state, now, event),
        },
        device_step,
    );
}

/// A claim is granted after the deadline.
#[kani::proof]
#[kani::should_panic]
fn a_mistake_a_late_claim_is_granted() {
    check(
        |state, now, event| match event {
            Event::Claim(from) if from == state.device && !state.is_claimed => Step {
                next: Call {
                    is_claimed: true,
                    ..state
                },
                say: Say::Add(Row::Claim),
            },
            _ => step(state, now, event),
        },
        device_step,
    );
}
