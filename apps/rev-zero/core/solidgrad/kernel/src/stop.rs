//! Giving up half way, once nobody wants the answer any more.

use crate::error::{Error, Result};
use std::cell::RefCell;
use std::sync::Arc;

/// Says whether the answer is not wanted any more.
pub type Stopped = Arc<dyn Fn() -> bool + Send + Sync>;

thread_local!(static ASKED: RefCell<Option<Stopped>> = const { RefCell::new(None) });

/// Run `make`, which fails with `Error::Stopped` soon after `stopped` says so. What it makes
/// after that is of no use, whether it fails or not.
pub fn stopping<T>(stopped: Stopped, make: impl FnOnce() -> T) -> T {
    let _before = enter(Some(stopped));
    make()
}

/// What is asked on this thread, for another one that helps it.
pub(crate) fn asked() -> Option<Stopped> {
    ASKED.with_borrow(Clone::clone)
}

/// Ask this until the scope ends.
pub(crate) fn enter(stopped: Option<Stopped>) -> Before {
    Before(ASKED.replace(stopped))
}

/// Puts back what was asked before when it goes.
pub(crate) struct Before(Option<Stopped>);

impl Drop for Before {
    fn drop(&mut self) {
        ASKED.set(self.0.take());
    }
}

/// Fails if the answer is not wanted any more. Every loop that can take long asks this.
pub(crate) fn check() -> Result<()> {
    match ASKED.with_borrow(|asked| asked.as_ref().is_some_and(|asked| asked())) {
        true => Err(Error::Stopped),
        false => Ok(()),
    }
}
