//! Views: the main scene and its alternatives.
//!
//! Proved in `proofs/src/scene/step.rs`.

use super::history::*;
use super::list::List;
use super::types::*;

/// How the work in a view ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    GivenUp,
    /// Another view took it in, and the work goes on there.
    TakenInto(View),
}

/// A view and the scene its version gives.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Shown<K> {
    pub name: View,
    /// The view it was started in. The main view names itself.
    pub from: View,
    /// Who started it, and for what.
    pub by: Who,
    /// The version it started from.
    pub start: Version,
    pub newest: Version,
    pub winners: Winners<K>,
    /// Nothing lands in a view after its work has ended.
    pub end: Option<End>,
}

impl<K> Shown<K> {
    /// The main view of a project that was just made.
    pub fn main() -> Shown<K> {
        let by = Who { actor: Actor::PERSON, request: Request(0), task: None };
        Shown { name: View::MAIN, from: View::MAIN, by, start: None, newest: None, winners: List::new(), end: None }
    }
}

pub fn find_view<K>(views: &List<Shown<K>>, name: View) -> Option<&Shown<K>> {
    views.iter().find(|shown| shown.name == name)
}

/// The view that an alternative goes into: the nearest one up its line whose work has not ended, from the view it was
/// started in. The main view's never ends.
pub fn target_of<K>(views: &List<Shown<K>>, alternative: View) -> View {
    let Some(shown) = find_view(views, alternative) else { return View::MAIN };
    let mut target = shown.from;
    // Every view was started in one that was there before it, so the line is no longer than the list.
    for _ in 0..views.len() {
        match find_view(views, target) {
            Some(shown) if shown.end.is_some() => target = shown.from,
            _ => break,
        }
    }
    target
}

/// Where the work of a view goes on: in itself until it has ended, then in the view that took it in, or, when it was given
/// up, in the one it was started in, and so on up to one that is open.
pub fn goes_on_in<K>(views: &List<Shown<K>>, view: View) -> View {
    let mut place = view;
    // Each step goes to a view that was there before, so there are no more of them than views.
    for _ in 0..views.len() {
        let Some(shown) = find_view(views, place) else { return View::MAIN };
        place = match shown.end {
            None => return place,
            Some(End::TakenInto(taken)) => taken,
            Some(End::GivenUp) => shown.from,
        };
    }
    View::MAIN
}
