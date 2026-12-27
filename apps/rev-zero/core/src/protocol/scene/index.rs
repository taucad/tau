//! Finding an event of a version without reading the version event by event.

use super::list::List;
use super::types::*;

/// Where an event stands: the view it landed in, and its depth. No two events on a device stand in the same place.
pub type Place = (View, u64);

/// Whether version `at` has an event. `start` says where the version stands that a view was started from, and `None` when
/// it was started from the empty scene.
pub fn stands_in(at: Place, event: Place, start: impl Fn(View) -> Option<Place>) -> bool {
    let mut at = at;
    while at.0 != event.0 {
        match start(at.0) {
            Some(place) => at = place,
            None => return false,
        }
    }
    event.1 <= at.1
}

/// Of these events, listed in the order the device recorded them, the newest that version `at` has.
pub fn newest_in<T: Copy>(at: Place, events: &List<(Place, T)>, start: impl Fn(View) -> Option<Place>) -> Option<T> {
    let mut left = events.len();
    while left > 0 {
        left -= 1;
        if let Some((place, event)) = events.get(left) {
            if stands_in(at, *place, &start) {
                return Some(*event);
            }
        }
    }
    None
}
