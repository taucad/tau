//! Memory that every engine of the app has together.
//!
//! An open project has two engines, one for its scene and one for questions about it. Both need the same shapes, and
//! what is named by its content can be used by both. Each brings its own room, and together they may fill all of it.
//!
//! Nothing here decides: how the room is divided is in `protocol/memory.rs`, which is proved.

use std::collections::HashMap;
use std::ops::Deref;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};

/// Where the engines of the app find it. It goes with the last of them.
pub(crate) struct Common<T>(Mutex<Weak<Kept<T>>>);

struct Kept<T> {
    value: T,
    rooms: Mutex<Rooms>,
}

#[derive(Default)]
struct Rooms {
    next: u64,
    of: HashMap<u64, usize>,
}

/// One engine's part in it.
pub(crate) struct Shared<T> {
    kept: Arc<Kept<T>>,
    who: u64,
}

fn lock<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(PoisonError::into_inner)
}

impl<T> Common<T> {
    pub const fn new() -> Self {
        Self(Mutex::new(Weak::new()))
    }
}

impl<T: Default> Shared<T> {
    pub fn join(common: &'static Common<T>) -> Self {
        let mut found = lock(&common.0);
        let kept = found.upgrade().unwrap_or_else(|| {
            let kept = Arc::new(Kept { value: T::default(), rooms: Mutex::default() });
            *found = Arc::downgrade(&kept);
            kept
        });
        let who = {
            let mut rooms = lock(&kept.rooms);
            rooms.next += 1;
            rooms.next
        };
        Self { kept, who }
    }
}

impl<T> Shared<T> {
    /// What one engine has for itself.
    pub fn holding(value: T) -> Self {
        Self { kept: Arc::new(Kept { value, rooms: Mutex::default() }), who: 0 }
    }

    /// Say how much room this engine has for it. Returns the room of all of them.
    pub fn allow(&self, bytes: usize) -> usize {
        let mut rooms = lock(&self.kept.rooms);
        rooms.of.insert(self.who, bytes);
        rooms.of.values().fold(0, |sum, room| sum.saturating_add(*room))
    }
}

impl<T> Drop for Shared<T> {
    fn drop(&mut self) {
        lock(&self.kept.rooms).of.remove(&self.who);
    }
}

impl<T> Deref for Shared<T> {
    type Target = T;

    fn deref(&self) -> &T {
        &self.kept.value
    }
}
