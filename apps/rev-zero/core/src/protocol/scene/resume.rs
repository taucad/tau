//! Taking in what a device wrote before, when a project is opened again.

use super::drafts::*;
use super::history::*;
use super::list::List;
use super::step::*;
use super::types::*;
use super::views::*;

fn depth_of<K, V>(past: &impl Past<K, V>, at: Version) -> u64 {
    at.map_or(0, |event| past.head(event).depth)
}

/// Whether a change is one that version `at` has.
fn has_change<K, V>(past: &impl Past<K, V>, at: Version, change: Address) -> bool {
    let mut here = at;
    while let Some(event) = here {
        let head = past.head(event);
        if event == change {
            return head.change;
        }
        here = head.follows;
    }
    false
}

/// Whether an event can be the next one of a view that is at `at`. It follows the view's newest event and is one deeper.
/// A change writes something, and no register twice. A mark names something, nothing twice, and each time a change that the
/// view has, with the next number.
pub fn admits<K: PartialEq, V>(past: &impl Past<K, V>, at: Version, event: Address) -> bool {
    let head = past.head(event);
    if head.follows != at || head.depth != depth_of(past, at) + 1 {
        return false;
    }
    let mut place = 0;
    if head.change {
        let mut written = List::new();
        while let Some(register) = past.written(event, place) {
            if written.iter().any(|there| *there == register) {
                return false;
            }
            written.push(register);
            place += 1;
        }
    } else {
        let mut marked = List::new();
        while let Some((change, times)) = past.marked(event, place) {
            let next = past.undone(at, change).checked_add(1) == Some(times);
            if !next || marked.iter().any(|there| *there == change) || !has_change(past, at, change) {
                return false;
            }
            marked.push(change);
            place += 1;
        }
    }
    place > 0
}

/// Takes in one record of the log, or nothing of it when it cannot follow what the state has. `past` holds the record's
/// events already.
pub fn take<K, V>(state: &State<K, V>, past: &impl Past<K, V>, record: &Record<K, V>) -> Option<State<K, V>>
where
    K: Clone + PartialEq,
    V: Clone + PartialEq,
{
    let mut state = state.clone();
    for (address, event) in record.events.iter() {
        let shown = state.views.iter_mut().find(|shown| shown.name == event.view)?;
        if shown.end.is_some() || !admits(past, shown.newest, *address) {
            return None;
        }
        apply(past, &mut shown.winners, *address);
        shown.newest = Some(*address);
    }
    if let Some(started) = record.started {
        let from = find_view(&state.views, started.from)?;
        if find_view(&state.views, started.name).is_some() {
            return None;
        }
        touched_since::<K, V>(past, from.newest, started.start)?;
        let mut winners = from.winners.clone();
        if started.start != from.newest {
            for entry in winners.iter_mut() {
                entry.1 = winner(past, started.start, &entry.0);
            }
        }
        let Started { name, from, by, start } = started;
        state.views.push(Shown { name, from, by, start, newest: start, winners, end: None });
    }
    if let Some((view, end)) = record.ended {
        if view == View::MAIN {
            return None;
        }
        state.views.iter_mut().find(|shown| shown.name == view)?.end = Some(end);
    }
    Some(state)
}

/// Whether a draft that was saved can still be recorded as the edit it was. It cannot when its change is in the log
/// already, when the work in its view has ended, or when one of its registers reads as something else now. The version it
/// began on need not be there: a backup can have put back an older log, and what the hand was on is what counts. The
/// main view begins with the project's plain files, so no draft is its first event.
pub fn keeps_draft<K, V>(state: &State<K, V>, past: &impl Past<K, V>, draft: &Draft<K, V>) -> bool
where
    K: Clone + PartialEq,
    V: Clone + PartialEq,
{
    let Some(shown) = find_view(&state.views, draft.view) else { return false };
    if shown.end.is_some() || draft.view == View::MAIN && shown.newest.is_none() {
        return false;
    }
    let mut here = shown.newest;
    while here != draft.base {
        let Some(event) = here else { break };
        let head = past.head(event);
        if head.origin.request == draft.request {
            return false;
        }
        here = head.follows;
    }
    draft.before.iter().all(|(register, seen)| value_of(past, winning(&shown.winners, register), register) == *seen)
}
