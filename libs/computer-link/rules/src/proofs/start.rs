//! Proofs of `../start.rs`, LC-I37.
//!
//! Bounds: room for 4 names that the program reports and for 3 of ours, in each of the three lists. The names and the
//! counts are any. The check is two loops that look at each pair once, so a longer list is more turns of the same loops.

use crate::start::{Guard, Name, Names, Refusal, TAKEN, Three, only_ours};
use core::sync::atomic::Ordering::Relaxed;

const ROOM: usize = 4;
const OURS: usize = 3;

fn any_names<const N: usize>() -> Names<N> {
    Names {
        names: kani::any(),
        said: kani::any(),
    }
}

fn any_report() -> Three<Option<Names<ROOM>>> {
    let list = || kani::any::<bool>().then(any_names);
    Three {
        tools: list(),
        servers: list(),
        plugins: list(),
    }
}

fn any_ours() -> Three<Names<OURS>> {
    Three {
        tools: any_names(),
        servers: any_names(),
        plugins: any_names(),
    }
}

/// What the charter wants, in words of its own: the list is there, all of it is there, and each name is in ours.
fn is_ours(reported: &Option<Names<ROOM>>, ours: &Names<OURS>) -> bool {
    let Some(reported) = reported else { return false };
    if reported.said > ROOM as u32 || ours.said > OURS as u32 {
        return false;
    }
    let mut all = true;
    for at in 0..ROOM {
        let mut found = false;
        for own in 0..OURS {
            found |= own < ours.said as usize && ours.names[own] == reported.names[at];
        }
        all &= found || at >= reported.said as usize;
    }
    all
}

fn offered_only_with_ours() {
    let (reported, ours) = (any_report(), any_ours());
    let offered = only_ours(&reported, &ours).is_ok();
    kani::cover!(
        offered && reported.tools.is_some_and(|list| list.said == ROOM as u32),
        "offered with a full list"
    );
    if offered {
        assert!(is_ours(&reported.tools, &ours.tools));
        assert!(is_ours(&reported.servers, &ours.servers));
        assert!(is_ours(&reported.plugins, &ours.plugins));
    }
}

/// LC-I37. Any three lists: an offered program reported nothing that is not ours, and no list was missing or cut short.
#[kani::proof]
#[kani::unwind(6)]
fn an_offered_program_has_only_ours() {
    offered_only_with_ours();
}

/// The check refuses nothing else: a program with only our names is offered.
#[kani::proof]
#[kani::unwind(6)]
fn a_program_with_only_ours_is_offered() {
    let (reported, ours) = (any_report(), any_ours());
    kani::assume(is_ours(&reported.tools, &ours.tools));
    kani::assume(is_ours(&reported.servers, &ours.servers));
    kani::assume(is_ours(&reported.plugins, &ours.plugins));
    kani::cover!(
        reported.plugins.is_some_and(|list| list.said == 2),
        "with two plugins of ours"
    );
    assert!(only_ours(&reported, &ours) == Ok(()));
}

/// Adding a name to any list keeps it, in its place, or makes the list count as cut short for good. The count never wraps.
#[kani::proof]
#[kani::unwind(6)]
fn no_name_is_lost_unseen() {
    let before: Names<ROOM> = any_names();
    let name = kani::any();
    let after = before.and(name);
    kani::cover!(before.said == ROOM as u32, "the first name without room");
    kani::cover!(before.said == u32::MAX, "the count is at its end");
    if before.said < ROOM as u32 {
        assert!(after.said == before.said + 1);
        assert!(after.names[before.said as usize] == name);
    } else {
        assert!(after.said > ROOM as u32);
    }
    let other: usize = kani::any();
    kani::assume(other < ROOM && other != before.said as usize);
    assert!(after.names[other] == before.names[other]);
}

/// The shell's whole way: one more name than there is room for refuses, whatever the names are.
#[kani::proof]
#[kani::unwind(7)]
fn a_list_too_long_to_hold_refuses() {
    let mut tools = Names::<ROOM>::empty();
    for _ in 0..=ROOM {
        tools = tools.and(kani::any::<Name>());
    }
    let reported = Three {
        tools: Some(tools),
        servers: Some(Names::empty()),
        plugins: Some(Names::empty()),
    };
    assert!(only_ours(&reported, &any_ours()) == Err(Refusal::CutShort));
}

fn take(guard: Guard) {
    TAKEN.store(guard as u8, Relaxed);
}

/// The plugins are not looked at.
#[kani::proof]
#[kani::unwind(6)]
#[kani::should_panic]
fn a_mistake_plugins_not_looked_at() {
    take(Guard::Plugins);
    offered_only_with_ours();
}

/// Only the names that fitted are looked at.
#[kani::proof]
#[kani::unwind(6)]
#[kani::should_panic]
fn a_mistake_long_list_passes() {
    take(Guard::CutShort);
    offered_only_with_ours();
}

/// An event without a list counts as an empty list.
#[kani::proof]
#[kani::unwind(6)]
#[kani::should_panic]
fn a_mistake_missing_list_passes() {
    take(Guard::Missing);
    offered_only_with_ours();
}

/// A server passes because a tool of ours has its name.
#[kani::proof]
#[kani::unwind(6)]
#[kani::should_panic]
fn a_mistake_tool_name_passes_for_a_server() {
    take(Guard::OwnKind);
    offered_only_with_ours();
}
