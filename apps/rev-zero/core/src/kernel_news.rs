//! What the kernels for exact shapes took in ordinary use, for the app's own count of its speed (D150).
//!
//! Nothing here decides: it passes times on. It holds a few words of ours and times, and nothing about a model. The app takes it after each build.

use std::sync::{Mutex, PoisonError};
use std::time::Duration;

/// More than a large model has between two looks. What comes after that is not kept.
const MOST: usize = 4_096;

static NEWS: Mutex<Vec<KernelTime>> = Mutex::new(Vec::new());

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct KernelTime {
    /// For a reader of the report.
    pub what: String,
    /// Milliseconds, unless `what` says otherwise.
    pub amount: f64,
}

pub(crate) fn count(what: &str, amount: f64) {
    let mut news = NEWS.lock().unwrap_or_else(PoisonError::into_inner);
    if news.len() < MOST {
        news.push(KernelTime { what: what.to_owned(), amount });
    }
}

pub(crate) fn took(what: &str, time: Duration) {
    count(what, time.as_secs_f64() * 1_000.0);
}

/// Everything since this was asked last.
#[uniffi::export]
#[must_use]
pub fn take_kernel_times() -> Vec<KernelTime> {
    std::mem::take(&mut *NEWS.lock().unwrap_or_else(PoisonError::into_inner))
}
