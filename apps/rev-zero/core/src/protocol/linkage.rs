//! Which joints hold a model together as a tree, and which of them close a loop in it.
//!
//! A solver finds every body by the one joint that leads to it. A joint between two bodies that already hang together
//! would lead to one of them twice, so it becomes a condition on the tree. Joints are linked one after another, the most
//! important first. Joints between bodies that hang together otherwise turn round where that is needed: a body then
//! hangs on the joint that it was written to carry.

/// What carries everything and is carried by nothing.
pub const GROUND: usize = 0;

/// The joint that a body hangs on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Link {
    /// The body that carries it.
    pub from: usize,
    pub joint: usize,
    /// Whether the joint was written the other way round.
    pub is_reversed: bool,
}

/// The body that carries this one in the end, and hangs on nothing itself.
pub fn root(tree: &[Option<Link>], body: usize) -> usize {
    let mut at = body;
    for _ in 0..tree.len() {
        match tree[at] {
            Some(link) => at = link.from,
            None => return at,
        }
    }
    at
}

/// Hang `to` on `from` by a joint. `false`, and nothing changes, when the two hang together already.
pub fn link(tree: &mut [Option<Link>], from: usize, to: usize, joint: usize) -> bool {
    let (above, below) = (root(tree, from), root(tree, to));
    if above == below {
        return false;
    }
    let is_reversed = below == GROUND;
    let (from, to) = if is_reversed { (to, from) } else { (from, to) };
    // Everything on the way from the body to its root is now carried from the other side.
    let (mut at, mut next) = (to, Link { from, joint, is_reversed });
    for _ in 0..tree.len() {
        let Some(old) = tree[at].replace(next) else { break };
        next = Link { from: at, joint: old.joint, is_reversed: !old.is_reversed };
        at = old.from;
    }
    true
}

/// Puts everything on the ground that does not hang on it yet. Of bodies that hang together the first one carries the others, so they
/// are to come in the order in which they may stand still. Each goes into the body that it is in as it is written: `within` says which
/// that is, and the ground for most. `joint` stands for what holds it there.
pub fn ground(tree: &mut [Option<Link>], within: &[usize], joint: usize) {
    for body in 1..tree.len() {
        if root(tree, body) != GROUND {
            link(tree, within.get(body).copied().unwrap_or(GROUND), body, joint);
        }
    }
}

/// In which order joints are linked, the lowest first. A motor drives whatever hangs on it, then comes what the assembly says itself,
/// then what another part in it brings along, and last what is said to close a circle.
pub fn joint_rank(closes: bool, is_of_part: bool, drives: bool) -> u32 {
    match (closes, is_of_part, drives) {
        (true, ..) => 3,
        (_, true, true) => 0,
        (_, false, _) => 1,
        (_, true, false) => 2,
    }
}
