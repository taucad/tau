//! What the person's hand is on: a value that is not an event yet.

use super::list::List;
use super::types::*;

/// A drag, or a field that is being typed in. It is recorded as one change when the hand lifts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Draft<K, V> {
    pub view: View,
    /// The version the view was at when the hand came down.
    pub base: Version,
    /// The request that the change will serve, and no other change does. After a start it says whether the change was
    /// recorded before the app stopped.
    pub request: Request,
    /// What the registers read as when the hand came down. Nobody else can change them while it is down.
    pub before: List<Entry<K, V>>,
    /// What the hand has made of them.
    pub now: List<Entry<K, V>>,
}

/// Of these registers of a view, the ones the hand is on.
pub fn under_hand<K: Clone + PartialEq, V>(draft: Option<&Draft<K, V>>, view: View, touched: &List<K>) -> List<K> {
    let mut held = List::new();
    if let Some(draft) = draft {
        if draft.view == view {
            for register in touched.iter() {
                if draft.before.iter().any(|(drafted, _)| drafted == register) {
                    held.push(register.clone());
                }
            }
        }
    }
    held
}

/// What the hand has changed. Empty when it put everything back.
pub fn drafted<K: Clone + PartialEq, V: Clone + PartialEq>(draft: &Draft<K, V>) -> List<Entry<K, V>> {
    let mut writes = List::new();
    for entry in draft.now.iter() {
        if !draft.before.iter().any(|before| before == entry) {
            writes.push(entry.clone());
        }
    }
    writes
}
