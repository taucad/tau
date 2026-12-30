//! Which of the person's messages an agent passes on to another one.

use super::roster::passed_on;

/// Whether the message at a place goes on, counted from the newest, which is 0. `asked` is how many the agent wants to pass
/// on. `has`: the other one got it already.
pub fn goes_on(place: usize, asked: i64, has: bool) -> bool {
    place < passed_on(asked) as usize && !has
}
