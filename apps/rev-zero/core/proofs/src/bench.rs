//! When a board on the desk may move (`protocol/bench.rs`), run together with the link's own rule (`core/link/src/app.rs`).
//!
//! Every harness starts from any desk, any state of the link and any event, so what holds after one step holds after every run
//! of them. [`go`] does what `electronics/bench.rs` does with each answer. That the two are the same is read, not proved.

use crate::bench::app::{self, Say, agrees};
use crate::bench::frame::{Mode, Told};
use crate::protocol::bench::*;
use crate::protocol::circuit::{Stands, may_move};

fn any_stands() -> Stands {
    match kani::any::<u8>() % 3 {
        0 => Stands::Passed,
        1 => Stands::Failed,
        _ => Stands::NotKnown,
    }
}

type Read = Option<Checked>;

fn any_meant() -> Option<Stands> {
    if kani::any() { Some(any_stands()) } else { None }
}

fn is_fine(as_meant: Option<Stands>) -> bool {
    as_meant.is_none() || as_meant == Some(Stands::Passed)
}

fn any_read() -> Read {
    if kani::any() {
        Some(Checked { wired: kani::any(), safety: core::array::from_fn(|_| any_stands()), as_meant: any_meant() })
    } else {
        None
    }
}

fn any_desk() -> Desk {
    Desk {
        wired: kani::any(),
        confirmed: kani::any(),
        safety: core::array::from_fn(|_| any_stands()),
        as_meant: any_meant(),
        has_lapsed: kani::any(),
    }
}

fn any_happens() -> Happens {
    match kani::any::<u8>() % 7 {
        0 => Happens::Edited(any_read()),
        1 => Happens::Confirmed(kani::any()),
        2 => Happens::Tapped(any_read()),
        3 => Happens::Heard,
        4 => Happens::Slid,
        5 => Happens::Stopped,
        _ => Happens::Left,
    }
}

/// What the link says, as `electronics/bench.rs` asks for it.
fn as_linked(link: &app::State) -> Linked {
    linked(
        link.is_allowed,
        link.told.map(|told| (told.kind, told.holds)),
        link.open.map(|open| (open.kind, open.sum)),
    )
}

/// One event with both rules: the link does what the desk asks of it, and a tick goes to it after that.
fn go(desk: Desk, link: app::State, happens: Happens, open: Option<app::Open>, tick: (u32, u32, Told)) -> (Desk, app::State, [Say; 2]) {
    let (next, ask) = step(desk, as_linked(&link), happens);
    let event = match ask {
        Ask::Nothing => None,
        Ask::Open => Some(app::Event::Open(open)),
        Ask::Allow => Some(app::Event::Allow),
        Ask::TakeBack => Some(app::Event::TakeBack),
    };
    let first = match event {
        Some(event) => app::step(link, event),
        None => app::Step { next: link, say: Say::Nothing },
    };
    if happens != Happens::Heard {
        return (next, first.next, [first.say, Say::Nothing]);
    }
    let had = first.next.is_allowed;
    let heard = app::step(first.next, app::Event::Heard { session: tick.0, tick: tick.1, told: tick.2 });
    (after(next, had, heard.next.is_allowed), heard.next, [first.say, heard.say])
}

fn moves(says: &[Say; 2]) -> bool {
    says.iter().any(|say| matches!(say, Say::Arm { .. } | Say::Beat { .. }))
}

fn all_passed(read: &Read) -> bool {
    match read {
        Some(read) => read.safety.iter().all(|one| *one == Stands::Passed) && is_fine(read.as_meant),
        None => false,
    }
}

/// What asks a board to move, or to go on, goes only while every condition holds: the word, the four rules of safety, the
/// wiring as meant, the kind, the program that the board has named, and the confirmed list.
#[kani::proof]
fn asks_to_move_only_when_it_may() {
    let (desk, link, happens) = (any_desk(), kani::any::<app::State>(), any_happens());
    let (desk, link, says) = go(desk, link, happens, kani::any(), kani::any());
    if moves(&says) {
        assert!(happens == Happens::Heard);
        assert!(may_move(&bench(&desk, &as_linked(&link))));
        // Said once more without the functions that decide it.
        assert!(link.is_allowed && desk.safety.iter().all(|one| *one == Stands::Passed));
        assert!(is_fine(desk.as_meant));
        assert!(desk.wired.is_some() && desk.wired == desk.confirmed);
        let (Some(told), Some(open)) = (link.told, link.open) else { unreachable!() };
        assert!(told.kind == open.kind && told.holds == Some(open.sum));
    }
    kani::cover!(matches!(says[1], Say::Arm { .. }));
    kani::cover!(matches!(says[1], Say::Beat { .. }));
}

/// The word begins with a tap and with nothing else, and only when the rules that were worked out for that tap all passed.
#[kani::proof]
fn word_begins_with_a_tap_that_may() {
    let (desk, link, happens) = (any_desk(), kani::any::<app::State>(), any_happens());
    let (next, after, _) = go(desk, link, happens, kani::any(), kani::any());
    if after.is_allowed && !link.is_allowed {
        let Happens::Tapped(read) = happens else { unreachable!() };
        assert!(all_passed(&read));
        assert!(agrees(&link) && link.session != 0);
        assert!(read.map(|read| read.wired) == desk.confirmed && desk.confirmed.is_some());
        assert!(read.is_some_and(|read| next.safety == read.safety && next.as_meant == read.as_meant));
    }
    kani::cover!(after.is_allowed && !link.is_allowed);
}

/// A tap reads no answer that was kept: whatever stood there, the same tap ends the same.
#[kani::proof]
fn tap_reads_nothing_kept() {
    let (one, link, read) = (any_desk(), kani::any::<Linked>(), any_read());
    let other = Desk { safety: core::array::from_fn(|_| any_stands()), as_meant: any_meant(), wired: kani::any(), ..one };
    assert!(step(one, link, Happens::Tapped(read)) == step(other, link, Happens::Tapped(read)));
}

/// After a tap with a rule that is broken or cannot be said, or with wires that are not as meant, the word does not stand, also when it did before.
#[kani::proof]
fn not_known_is_not_a_pass() {
    let (desk, link, read) = (any_desk(), kani::any::<app::State>(), any_read());
    kani::assume(!all_passed(&read));
    let (_, next, _) = go(desk, link, Happens::Tapped(read), kani::any(), kani::any());
    assert!(!next.is_allowed);
    kani::cover!(read.is_some_and(|read| !read.safety.contains(&Stands::Failed) && is_fine(read.as_meant)));
}

/// Wires that are not as the nets say stop a board although all four rules of safety pass, as with a servo's signal in the 5 V.
/// Where no net says what is meant they do not.
#[kani::proof]
fn wired_as_meant_or_nothing_moves() {
    let (desk, link, read) = (any_desk(), kani::any::<app::State>(), any_read());
    let (has_nets, says_both, is_unlike) = (kani::any(), kani::any(), kani::any());
    let stands = as_meant(has_nets, says_both, is_unlike);
    assert!(is_fine(stands) == (!has_nets || (says_both && !is_unlike)));
    kani::assume(read.is_some_and(|read| read.safety == [Stands::Passed; 4] && read.as_meant == stands));
    let (_, next, _) = go(desk, link, Happens::Tapped(read), kani::any(), kani::any());
    assert!(!next.is_allowed || !has_nets || (says_both && !is_unlike));
    kani::cover!(next.is_allowed && !has_nets);
    kani::cover!(next.is_allowed && has_nets);
}

/// Without the sum of the program from the board itself no tap gives the word.
#[kani::proof]
fn board_has_named_the_program() {
    let (desk, link, read) = (any_desk(), kani::any::<app::State>(), any_read());
    let holds = link.told.and_then(|told| told.holds);
    kani::assume(holds.is_none() || holds != link.open.map(|open| open.sum));
    let (_, next, _) = go(desk, link, Happens::Tapped(read), kani::any(), kani::any());
    assert!(!next.is_allowed);
}

/// Any edit ends the word, and the board is told so. A list that was confirmed before counts only for the same wiring.
#[kani::proof]
fn edit_ends_the_word() {
    let (desk, link, read) = (any_desk(), kani::any::<app::State>(), any_read());
    let (next, after, says) = go(desk, link, Happens::Edited(read), kani::any(), kani::any());
    assert!(!after.is_allowed);
    assert!(!link.is_allowed || link.session == 0 || after.session == 0 || says[0] == Say::Stop);
    if let Some(Checked { wired, .. }) = read {
        assert!(next.confirmed.is_none() || (next.confirmed == Some(wired) && desk.confirmed == Some(wired)));
    }
}

/// The slider moves nothing but the slider: while the board may move, the word stands on.
#[kani::proof]
fn slider_does_not_end_the_word() {
    let (desk, link) = (any_desk(), kani::any::<app::State>());
    kani::assume(may_move(&bench(&desk, &as_linked(&link))));
    let (next, after, says) = go(desk, link, Happens::Slid, kani::any(), kani::any());
    assert!(next == desk && after == link && says == [Say::Nothing; 2]);
    kani::cover!();
}

/// Whatever the assistant asks, no word begins by it, no list is confirmed and no condition counts as met that was not. A value
/// goes only while the person's word stands and all that it needs does, and changes nothing else. "Stop" is never refused.
#[kani::proof]
fn assistant_never_lets_a_board_move() {
    let (desk, link, asks) = (any_desk(), kani::any::<app::State>(), kani::any());
    let answer = assistant(&desk, &as_linked(&link), asks);
    assert!(asks != AssistantAsks::Stop || answer == Some(Happens::Stopped));
    let Some(happens) = answer else {
        assert!(!may_move(&bench(&desk, &as_linked(&link))));
        return;
    };
    let (next, after, says) = go(desk, link, happens, kani::any(), kani::any());
    assert!((next.wired, next.confirmed, next.safety, next.as_meant) == (desk.wired, desk.confirmed, desk.safety, desk.as_meant));
    assert!(!after.is_allowed || link.is_allowed);
    assert!(!moves(&says));
    if asks == AssistantAsks::Value {
        // Said once more without the function that decides it.
        assert!(link.is_allowed && desk.wired.is_some() && desk.wired == desk.confirmed);
        assert!(desk.safety.iter().all(|one| *one == Stands::Passed) && is_fine(desk.as_meant));
        assert!(next == desk && after == link && says == [Say::Nothing; 2]);
    } else {
        assert!(!after.is_allowed);
    }
    kani::cover!(happens == Happens::Slid);
}

/// "Stop", and the app leaving the screen, end the word whatever else holds, and the board is told so.
#[kani::proof]
fn stop_stops() {
    let (desk, link) = (any_desk(), kani::any::<app::State>());
    let happens = if kani::any() { Happens::Stopped } else { Happens::Left };
    let (_, after, says) = go(desk, link, happens, kani::any(), kani::any());
    assert!(!after.is_allowed && !moves(&says));
    // The last number of a session ends the link, and a board that hears nothing stops by itself.
    assert!(!link.is_allowed || link.session == 0 || after.session == 0 || says[0] == Say::Stop);
    kani::cover!(says[0] == Say::Stop);
}

/// Where the word stands and something that it needs does not, whatever comes next ends it.
#[kani::proof]
fn word_goes_with_what_it_needs() {
    let (desk, link, happens) = (any_desk(), kani::any::<app::State>(), any_happens());
    kani::assume(link.is_allowed && !may_move(&bench(&desk, &as_linked(&link))));
    // A tap brings its own answers, and a list that is confirmed may be what was missing.
    kani::assume(!matches!(happens, Happens::Tapped(_) | Happens::Confirmed(_)));
    let (_, after, _) = go(desk, link, happens, kani::any(), kani::any());
    assert!(!after.is_allowed);
}

/// Only the list on the screen can be confirmed.
#[kani::proof]
fn confirms_what_is_shown() {
    let (desk, link, shown) = (any_desk(), kani::any::<Linked>(), kani::any::<Wired>());
    let (next, _) = step(desk, link, Happens::Confirmed(shown));
    let is = |desk: &Desk| bench(desk, &link).is_confirmed;
    assert!(is(&next) == (is(&desk) || desk.wired == Some(shown)));
}

/// The switch is offered exactly when a tap with the same answers gives the word, and says what is missing otherwise.
#[kani::proof]
fn switch_is_offered_when_a_tap_counts() {
    let (desk, link) = (any_desk(), kani::any::<app::State>());
    kani::assume(!link.is_allowed && link.session != 0);
    // As the glue keeps it: no rule is known of what is not read.
    kani::assume(desk.wired.is_some() || (desk.safety == [Stands::NotKnown; 4] && desk.as_meant == Some(Stands::NotKnown)));
    let read = desk.wired.map(|wired| Checked { wired, safety: desk.safety, as_meant: desk.as_meant });
    let (_, after, _) = go(desk, link, Happens::Tapped(read), kani::any(), kani::any());
    let needs = needs(&desk, &as_linked(&link), link.told.is_some());
    assert!(after.is_allowed == needs.is_none());
    kani::cover!(needs.is_none());
}

/// The word ends by itself with a tick or with the link, and by nothing that a person did. It is said until the next word.
#[kani::proof]
fn lapse_is_told() {
    let (desk, had, has) = (any_desk(), kani::any(), kani::any());
    let next = after(desk, had, has);
    assert!(!(had && !has) || next.has_lapsed);
    assert!(!has || !next.has_lapsed);
    assert!(had || has || next.has_lapsed == desk.has_lapsed);
    assert!(Desk { has_lapsed: desk.has_lapsed, ..next } == desk);
}

fn any_sight() -> Sight {
    kani::any()
}

/// The sign says "moves" exactly when the word stands and the board says that it is armed, and never that all is well with a
/// board that was not heard, is another kind or holds another program.
#[kani::proof]
fn sign_says_what_is() {
    let sight = any_sight();
    let is_on = matches!(sight.radio, BenchRadio::On | BenchRadio::Unknown);
    let sign = sign(&sight);
    assert!((sign == BenchSign::Moves) == (is_on && sight.linked.is_allowed && sight.board == Some(BoardIs::Armed)));
    let is_linked = matches!(
        sign,
        BenchSign::NoProgram | BenchSign::OtherKind | BenchSign::ProgramRefused | BenchSign::Sending | BenchSign::Linked
            | BenchSign::Starting | BenchSign::Moves | BenchSign::Stopping | BenchSign::StoppedByItself
    );
    assert!(is_linked == (is_on && sight.board.is_some()));
    if sign == BenchSign::Linked {
        assert!(sight.has_program && sight.linked.is_same_kind && sight.linked.is_same_program);
        assert!(sight.board == Some(BoardIs::Idle) && !sight.has_lapsed);
    }
    if is_on && sight.board.is_some() && !sight.linked.is_allowed && sight.board != Some(BoardIs::Armed) {
        assert!((sign == BenchSign::StoppedByItself) == (sight.board == Some(BoardIs::Safe) || sight.has_lapsed));
    }
}

/// "Stop" stands on the screen whenever a board may move, and whenever it says that it does.
#[kani::proof]
fn stop_is_there() {
    let (link, mode) = (kani::any::<app::State>(), kani::any::<Option<Mode>>());
    let board = mode.map(|mode| match mode {
        Mode::Idle => BoardIs::Idle,
        Mode::Armed => BoardIs::Armed,
        Mode::Safe => BoardIs::Safe,
    });
    let shows = shows_stop(link.is_allowed, board);
    assert!(!link.is_allowed || shows);
    assert!(mode != Some(Mode::Armed) || shows);
}

#[kani::proof]
fn older_side_is_named() {
    let (board, own): (u8, u8) = (kani::any(), kani::any());
    kani::assume(board != own);
    assert!((older(board, own) == Other::OlderBoard) == (board < own));
}

// ---- Putting Rev0 on a board

/// "Installed" is said only of a board that spoke with the key of a file that was handed over, and such a board is believed
/// however late it is, and whatever the system said of the copy. The key of a file that was copied goes to no second board.
#[kani::proof]
fn installed_is_a_board_that_spoke() {
    let (now, happens) = (kani::any::<Install>(), kani::any::<Installs>());
    // The invariant: a wait is for a key that is out.
    let waits = |install: &Install| matches!(install.step, BenchInstallStep::Waiting | BenchInstallStep::DidNotStart);
    let holds = |install: &Install| (install.is_key_out || !waits(install)) && install.waited < STARTS_WITHIN;
    kani::assume(holds(&now));
    let next = install(now, happens);
    assert!(holds(&next));
    if next.step == BenchInstallStep::Installed && now.step != BenchInstallStep::Installed {
        assert!(happens == Installs::Spoke && now.is_key_out);
    }
    if now.is_key_out && happens == Installs::Spoke {
        assert!(next.step == BenchInstallStep::Installed && !next.is_key_out);
    }
    if waits(&now) && matches!(happens, Installs::Begin { .. }) {
        assert!(!next.is_key_out);
    }
    // The drive is chosen only after the wire is out and the button is held.
    if next.step == BenchInstallStep::Choose && now.step != BenchInstallStep::Choose {
        assert!(now.step == BenchInstallStep::HoldAndPlug && happens == Installs::Next);
    }
    kani::cover!(next.step == BenchInstallStep::Installed && now.step == BenchInstallStep::DidNotStart);
}

/// The wait ends after half a minute, and not before.
#[kani::proof]
#[kani::unwind(32)]
fn wait_ends() {
    let mut now = Install { step: BenchInstallStep::Waiting, waited: 0, is_key_out: true };
    let mut at = 0;
    while at < STARTS_WITHIN {
        assert!(now.step == BenchInstallStep::Waiting);
        now = install(now, Installs::Second);
        at += 1;
    }
    assert!(now.step == BenchInstallStep::DidNotStart);
}

/// The new key is first and the others follow as they were, with no more than there is room for. For up to three keys, and for
/// lists that are full: the lengths are those two, the bytes any.
#[kani::proof]
#[kani::unwind(4)]
fn keys_are_kept() {
    let kept: [u8; KEY * KEYS] = kani::any();
    let key: [u8; KEY] = kani::any();
    let count = if kani::any() { KEYS } else { kani::any_where(|count: &usize| *count <= 3) };
    let all = with_key(&kept[..count * KEY], &key);
    let whole = if count < KEYS { count + 1 } else { KEYS };
    assert!(all.len() == whole * KEY);
    let at: usize = kani::any_where(|at: &usize| *at < all.len());
    assert!(all[at] == if at < KEY { key[at] } else { kept[at - KEY] });
}
