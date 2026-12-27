//! What each agent may do in which view. The table is written by whatever starts and stops agents, never by an agent.

use super::list::List;
use super::types::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Right {
    /// Start an alternative.
    Fork,
    Write,
    /// End the work in a view.
    Close,
}

/// One line of the table.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Row {
    pub actor: Actor,
    pub right: Right,
    /// One view, or every view, those that are made later included.
    pub view: Option<View>,
    /// Whether it gives the right or takes it away. The newest line that speaks of a view decides.
    pub gives: bool,
}

/// The lines in the order they were written, and the agents whose sitting has ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rights {
    pub rows: List<Row>,
    pub ended: List<Actor>,
}

impl Default for Rights {
    fn default() -> Rights {
        Rights { rows: List::new(), ended: List::new() }
    }
}

/// Whether an actor may do this in a view now. The person may do everything.
pub fn may(rights: &Rights, actor: Actor, right: Right, view: View) -> bool {
    if actor == Actor::PERSON {
        return true;
    }
    let mut may = false;
    for row in rights.rows.iter() {
        if row.actor == actor && row.right == right && (row.view.is_none() || row.view == Some(view)) {
            may = row.gives;
        }
    }
    may
}

/// Gives a right or takes it away. An agent whose sitting has ended is given none again. A line about every view
/// replaces all the agent had for that right, and a line about one view replaces the one for that view.
pub fn set_right(rights: &Rights, row: Row) -> Rights {
    if rights.ended.iter().any(|actor| *actor == row.actor) {
        return rights.clone();
    }
    let mut rows = List::new();
    for there in rights.rows.iter() {
        let replaced = there.actor == row.actor && there.right == row.right && (row.view.is_none() || there.view == row.view);
        if !replaced {
            rows.push(*there);
        }
    }
    if row.gives || row.view.is_some() {
        rows.push(row);
    }
    Rights { rows, ended: rights.ended.clone() }
}

/// Ends an agent's sitting: every right it has goes at once.
pub fn end_actor(rights: &Rights, actor: Actor) -> Rights {
    let mut rows = List::new();
    for row in rights.rows.iter() {
        if row.actor != actor {
            rows.push(*row);
        }
    }
    let mut ended = rights.ended.clone();
    if !ended.iter().any(|there| *there == actor) {
        ended.push(actor);
    }
    Rights { rows, ended }
}
