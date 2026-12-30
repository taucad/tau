//! Some parts of a model shown without the others, by their names. Nothing here decides: the rules are in
//! `protocol/excerpt.rs`.

use crate::protocol::{stands_out, stays_shown};
use std::collections::HashSet;

/// Whether the model has these parts and others beside them. `seen` are the names of all that is not background, also of
/// what has none.
#[uniffi::export]
pub fn has_more_than(names: Vec<String>, seen: Vec<Option<String>>) -> bool {
    let names: HashSet<&str> = names.iter().map(String::as_str).collect();
    stands_out(seen.iter().map(|name| name.as_deref().is_some_and(|name| names.contains(name))))
}

/// The names that parts of an older build have in this one. `were` and `rows` are the copies of each part then and now, and
/// `here` is every name there is now.
#[uniffi::export]
pub fn names_after(names: Vec<String>, were: Vec<Vec<String>>, rows: Vec<Vec<String>>, here: Vec<String>) -> Vec<String> {
    let shown: HashSet<&str> = names.iter().map(String::as_str).collect();
    let were_all = were.iter().any(|row| row.len() > 1 && row.iter().map(String::as_str).collect::<HashSet<_>>() == shown);
    let row: Option<HashSet<&str>> = rows
        .iter()
        .find(|row| were_all && row.iter().any(|name| shown.contains(name.as_str())))
        .map(|row| row.iter().map(String::as_str).collect());
    // A row can name copies that are not drawn.
    let all: HashSet<&str> = here.iter().map(String::as_str).chain(row.iter().flatten().copied()).collect();
    let mut kept: Vec<String> =
        all.into_iter().filter(|name| stays_shown(row.as_ref().map(|row| row.contains(name)), shown.contains(name))).map(str::to_string).collect();
    kept.sort_unstable();
    kept
}
