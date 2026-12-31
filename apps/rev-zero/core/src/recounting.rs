//! Writes down a conversation for a model that goes on with it. Nothing here decides: what it reads is in
//! `protocol/recounting.rs`.

use crate::protocol::*;

#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct HistoryEntry {
    pub is_person: bool,
    /// The app told of a fault.
    pub is_fault: bool,
    /// It was said to a model on this device.
    pub stays_here: bool,
    pub text: String,
    /// How many pictures came with it.
    pub pictures: u32,
}

/// What one side said before the other spoke again.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct HistoryTurn {
    pub is_person: bool,
    pub text: String,
}

/// Earlier turns in words. Neighbours of one side are one turn, because the sides must take turns.
#[uniffi::export]
pub fn told_history(entries: Vec<HistoryEntry>, to_tau: bool) -> Vec<HistoryTurn> {
    let said = |entry: &HistoryEntry| SaidBefore { is_person: entry.is_person, is_fault: entry.is_fault, stays_here: entry.stays_here };
    let (first, end) = recounted_range(&entries.iter().map(said).collect::<Vec<_>>(), to_tau, RECOUNTED);
    let mut turns: Vec<HistoryTurn> = vec![];
    for entry in entries[first..end].iter().filter(|entry| is_recounted(said(entry), to_tau)) {
        let mut text = entry.text.clone();
        // A picture goes with its own request only.
        if entry.pictures > 0 {
            text.push_str(&format!("\n(They added pictures here: {}. They are not shown again.)", entry.pictures));
        }
        match turns.last_mut() {
            Some(last) if last.is_person == entry.is_person => {
                last.text.push_str("\n\n");
                last.text.push_str(&text);
            }
            _ => turns.push(HistoryTurn { is_person: entry.is_person, text }),
        }
    }
    turns
}
