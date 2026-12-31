//! When a program's servo pulls in a trial, with how much, and where its wave sends it (ELC-I18).
//!
//! The numbers of a supply are small whole ones here, as in `circuit_study.rs`, whose `Exact` for them this uses: they add and
//! multiply without rounding as the fractions do that the app uses, and the functions are the same for both. That a servo
//! held to such a part of its torque keeps its least volts in every motion is `servo_keeps_its_volts` in
//! `specs/physics/Electronics.lean`.
use crate::driven_rules::*;
use crate::protocol::circuit::Stands;

fn within(most: i8) -> i32 {
    let number: i8 = kani::any();
    kani::assume((-most..=most).contains(&number));
    i32::from(number)
}

fn supply_within(most: i8) -> Supply<i32> {
    let number = || within(most);
    Supply { open: number(), ohms: number(), least: number(), idle: number(), stall: number() }
}

fn any_supply() -> Supply<i32> {
    supply_within(15)
}

fn any_stands() -> Stands {
    match kani::any::<u8>() % 3 {
        0 => Stands::Passed,
        1 => Stands::Failed,
        _ => Stands::NotKnown,
    }
}

fn any_known() -> Known {
    Known {
        is_there: kani::any(),
        is_held: kani::any(),
        is_clear: kani::any(),
        senders: kani::any(),
        is_wave: kani::any(),
        levels: [any_stands(), any_stands()],
        is_followed: kani::any(),
    }
}

/// Whether the supply is left with the servo's least volts while the servo takes its idle current and `top` of `under` parts
/// of the rest: `open - ohms * (idle + top / under * (stall - idle)) >= least`, times `under`.
fn keeps_its_volts(s: &Supply<i32>, top: i32, under: i32) -> bool {
    (s.open - s.least) * under >= s.ohms * (s.idle * under + top * (s.stall - s.idle))
}

/// A servo never gets more of its torque than the current that its supply can carry at its least volts, and never more than
/// all of it. It gets none where that current is not more than its idle one, so none where the open volts are below the least.
#[kani::proof]
fn a_supply_is_never_asked_for_more_than_it_carries() {
    let supply = any_supply();
    match carried(&supply) {
        Some(Share { top, under }) => {
            assert!(under > 0 && 0 < top && top <= under);
            assert!(keeps_its_volts(&supply, top, under));
            assert!(supply.open >= supply.least);
        }
        // Its numbers are none of a supply and a servo, or no part of the torque is left it, however small.
        None => {
            let is_one = supply.ohms >= 0 && supply.idle >= 0 && supply.stall >= supply.idle;
            let (top, under): (u8, u8) = (kani::any(), kani::any());
            kani::assume(0 < top && top <= under);
            assert!(!is_one || !keeps_its_volts(&supply, i32::from(top), i32::from(under)));
        }
    }
    kani::cover!(matches!(carried(&supply), Some(Share { top, under }) if top < under));
    kani::cover!(matches!(carried(&supply), Some(Share { top, under }) if top == under) && supply.ohms > 0);
    kani::cover!(carried(&supply).is_none() && supply.open > supply.least && supply.idle > 0 && supply.stall > supply.idle);
}

/// And it is not kept from more than that: a greater part would leave it with less than its least volts.
#[kani::proof]
fn a_supply_is_asked_for_all_that_it_carries() {
    let supply = supply_within(7);
    let Some(share) = carried(&supply) else { return };
    let (top, under) = (within(31), within(31));
    kani::assume(0 <= top && 0 < under && top <= under);
    let is_more = top * share.under > share.top * under;
    assert!(!is_more || !keeps_its_volts(&supply, top, under));
    kani::cover!(is_more);
}

/// A servo pulls in a trial only when all of this holds: its joint can turn, something holds both ends of its supply, nothing
/// is in doubt of that, one pin of a program sends it a wave that it follows, and both tests of its signal's levels have
/// passed. Then it pulls with what its supply carries.
#[kani::proof]
fn a_servo_pulls_only_when_all_is_well() {
    let known = any_known();
    let supply = kani::any::<bool>().then(any_supply);
    let is_well = known.is_there
        && known.is_held == [true; 2]
        && known.is_clear
        && known.senders == 1
        && known.is_wave
        && known.levels == [Stands::Passed; 2]
        && known.is_followed;
    let share = supply.as_ref().and_then(carried);
    match pulls(&known, supply.as_ref()) {
        Ok(own) => assert!(is_well && Some(own) == share),
        Err(_) => assert!(!is_well || share.is_none()),
    }
    kani::cover!(is_well && share.is_some());
}

/// The reason that is named is true, and what a wire that is out breaks first is named first.
#[kani::proof]
fn the_reason_that_is_named_is_true() {
    let known = any_known();
    let supply = kani::any::<bool>().then(any_supply);
    let Err(slack) = pulls(&known, supply.as_ref()) else { return };
    let is_fed = known.is_held == [true; 2];
    assert!(match slack {
        Slack::NoJoint => !known.is_there,
        Slack::NoSupply => !known.is_held[0],
        Slack::NoReturn => !known.is_held[1] && known.is_held[0],
        Slack::Unclear => is_fed && (!known.is_clear || supply.is_none()),
        Slack::Weak => is_fed && known.is_clear && supply.as_ref().is_some_and(|supply| carried(supply).is_none()),
        Slack::NoSignal => is_fed && known.senders == 0,
        Slack::Several => is_fed && known.senders > 1,
        Slack::NoWave => known.senders == 1 && !known.is_wave,
        Slack::High => known.senders == 1 && known.is_wave && known.levels[0] != Stands::Passed,
        Slack::Low => known.senders == 1 && known.is_wave && known.levels[1] != Stands::Passed,
        Slack::Strange => known.senders == 1 && known.is_wave && !known.is_followed,
    });
    kani::cover!(slack == Slack::NoSupply);
    kani::cover!(slack == Slack::NoReturn);
    kani::cover!(slack == Slack::NoSignal);
    kani::cover!(slack == Slack::Weak);
    kani::cover!(slack == Slack::Strange);
}

/// A program is followed when each wave that it can send is one: `Servo.Hears`.
#[kani::proof]
fn each_wave_of_a_program_is_followed() {
    let (period, width, takes): (u32, [i64; 2], [i64; 2]) = (kani::any(), kani::any(), kani::any());
    let one: i64 = kani::any();
    kani::assume(width[0] <= one && one <= width[1]);
    let hears = |width: i64| takes[0] <= i64::from(period) && i64::from(period) <= takes[1] && 0 < width && width < i64::from(period);
    let is_followed = follows(period, width, takes);
    assert!(!is_followed || hears(one));
    assert!(is_followed == (hears(width[0]) && hears(width[1])));
    kani::cover!(is_followed && width[0] < one && one < width[1]);
}

/// Any number of microseconds that a table can count.
fn counts() -> i64 {
    let number: i32 = kani::any();
    i64::from(number)
}

/// A width goes to a place between the two ends, a longer one never to a nearer place, and each end to its own.
#[kani::proof]
fn a_width_sends_a_servo_between_its_ends() {
    let pulse = [counts(), counts()];
    let (one, other) = (counts(), counts());
    let [near, far] = [aimed(one, pulse), aimed(other, pulse)];
    assert!(near.under > 0 && 0 <= near.top && near.top <= near.under);
    assert!(near.under == far.under && (one > other || near.top <= far.top));
    if pulse[0] < pulse[1] {
        assert!(aimed(pulse[0], pulse).top == 0);
        assert!(aimed(pulse[1], pulse).top == near.under);
        assert!(one < pulse[0] || one > pulse[1] || (near.top == one - pulse[0] && near.under == pulse[1] - pulse[0]));
    }
    kani::cover!(0 < near.top && near.top < near.under);
}

/// A supply is said to have held a servo back only where a better one would let it push with more, and always where its drive
/// pushes with all that this one carries. A push that is no number counts as that.
#[kani::proof]
fn a_supply_that_holds_back_is_named() {
    let (push, most, stall): (f64, f64, f64) = (kani::any(), kani::any(), kani::any());
    let is_held = is_held_back(push, most, stall);
    assert!(!is_held || most < stall);
    assert!(!(most < stall && (push >= most || push <= -most)) || is_held);
    assert!(!(push < most && push > -most) || !is_held);
    kani::cover!(is_held);
    kani::cover!(!is_held && most < stall);
}

/// The solver and the programs share one clock: a stretch takes the same from the frame and from the wait for the tick, it
/// never goes past either, and it ends one of the two. So each frame ends, and no tick is left out or comes twice.
#[kani::proof]
fn a_stretch_ends_at_the_frame_or_at_the_tick() {
    let (left, until): (u32, u32) = (kani::any(), kani::any());
    let [by, rest, wait] = stretch(left, until);
    assert!(by <= left && rest == left - by);
    assert!(by <= until && wait == until - by);
    assert!(rest == 0 || wait == 0);
    assert!(left == 0 || until == 0 || by > 0);
    kani::cover!(rest > 0);
    kani::cover!(wait > 0);
}
