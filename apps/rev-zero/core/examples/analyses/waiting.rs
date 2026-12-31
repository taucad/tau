//! What the app cannot do yet. A lane that brings one moves its row to a file of its own, with what measures it.

use crate::{Analysis, How};

pub const fn waits(id: &'static str, group: &'static str, name: &'static str, source: &'static str, band: f64, reason: &'static str) -> Analysis {
    Analysis { id, group, name, example: None, source, band, how: How::Waits(reason) }
}
