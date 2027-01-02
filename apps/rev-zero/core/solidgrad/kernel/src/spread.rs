//! Work on many parts at once, on as many processors as there are.
//!
//! Each part is worked out from what was there before, so the answers are the same on any
//! number of processors.

use crate::{fit, stop};
use std::cell::Cell;
use std::panic::{catch_unwind, resume_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::OnceLock;
use std::thread;

// Whether this thread already works for another one. It then does all itself.
thread_local!(static HELPS: Cell<bool> = const { Cell::new(false) });

/// `make` of every item, in their order.
pub(crate) fn each<T: Sync, R: Send + Sync>(items: &[T], make: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let threads = || thread::available_parallelism().map_or(1, usize::from);
    let helpers = match HELPS.get() || items.len() < 2 {
        true => 0,
        false => threads().min(items.len()) - 1,
    };
    if helpers == 0 {
        return items.iter().map(make).collect();
    }
    let next = AtomicUsize::new(0);
    let made: Vec<OnceLock<R>> = items.iter().map(|_| OnceLock::new()).collect();
    let work = || {
        while let Some((item, place)) =
            Some(next.fetch_add(1, Relaxed)).and_then(|i| items.get(i).zip(made.get(i)))
        {
            let _ = place.set(make(item));
        }
    };
    let (fit, asked) = (fit::in_force(), stop::asked());
    thread::scope(|scope| {
        let help = || {
            HELPS.set(true);
            let _fit = fit.enter();
            let _asked = stop::enter(asked.clone());
            work();
        };
        let others: Vec<_> = (0..helpers).map(|_| scope.spawn(help)).collect();
        let own = catch_unwind(AssertUnwindSafe(|| {
            let _helps = Helps(HELPS.replace(true));
            work();
        }));
        for done in others.into_iter().map(|o| o.join()).chain([own]) {
            done.unwrap_or_else(|panic| resume_unwind(panic));
        }
    });
    made.into_iter()
        .map(|place| place.into_inner().expect("every part was made"))
        .collect()
}

/// Puts back what the thread did before when it goes.
struct Helps(bool);

impl Drop for Helps {
    fn drop(&mut self) {
        HELPS.set(self.0);
    }
}
