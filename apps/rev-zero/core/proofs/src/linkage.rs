use crate::protocol::linkage::*;

/// Bodies of the largest model that is looked at, the ground among them. The rule treats all others alike.
const BODIES: usize = 4;

type Tree = [Option<Link>; BODIES];

fn any_tree() -> Tree {
    let tree: Tree = std::array::from_fn(|_| {
        kani::any::<bool>().then(|| Link {
            from: crate::any_below(BODIES),
            joint: kani::any(),
            is_reversed: kani::any(),
        })
    });
    kani::assume(is_sound(&tree));
    tree
}

/// The ground hangs on nothing, and from every body the way up ends.
fn is_sound(tree: &Tree) -> bool {
    tree[GROUND].is_none() && (0..BODIES).all(|body| tree[root(tree, body)].is_none())
}

/// Whether a joint is in the tree, and leads from `from` to `to` as it was written.
fn holds(tree: &Tree, from: usize, to: usize, joint: usize) -> bool {
    tree[to] == Some(Link { from, joint, is_reversed: false }) || tree[from] == Some(Link { from: to, joint, is_reversed: true })
}

/// It holds for a model without joints.
#[kani::proof]
#[kani::unwind(6)]
fn loose_bodies_are_a_tree() {
    assert!(is_sound(&[None; BODIES]));
}

/// Whatever is linked, no body carries itself and the ground is carried by nothing.
#[kani::proof]
#[kani::unwind(6)]
fn a_tree_stays_a_tree() {
    let mut tree = any_tree();
    let (from, to) = (crate::any_below(BODIES), crate::any_below(BODIES));
    let (apart, before) = (root(&tree, from) != root(&tree, to), tree);
    assert!(link(&mut tree, from, to, kani::any()) == apart);
    assert!(is_sound(&tree));
    assert!(apart || tree == before);
    assert!(root(&tree, from) == root(&tree, to));
}

/// The new joint is in the tree, and none that was there is lost or taken for one between other bodies.
#[kani::proof]
#[kani::unwind(6)]
fn no_joint_is_lost() {
    let mut tree = any_tree();
    let (from, to, joint) = (crate::any_below(BODIES), crate::any_below(BODIES), kani::any());
    let body = crate::any_below(BODIES);
    let before = tree[body];
    if link(&mut tree, from, to, joint) {
        assert!(holds(&tree, from, to, joint));
    }
    if let Some(old) = before {
        let (carrier, carried) = if old.is_reversed { (body, old.from) } else { (old.from, body) };
        assert!(holds(&tree, carrier, carried, old.joint));
    }
}

/// What each body is in, as prims are in each other: every way out ends at the ground.
fn any_within() -> [usize; BODIES] {
    let within: [usize; BODIES] = std::array::from_fn(|_| crate::any_below(BODIES));
    let outermost = |mut body: usize| {
        for _ in 0..BODIES {
            body = within[body];
        }
        body
    };
    kani::assume(within[GROUND] == GROUND && (0..BODIES).all(|body| outermost(body) == GROUND));
    within
}

/// Whatever the joints are, in the end everything hangs on the ground, and nothing that hung together before has come apart.
#[kani::proof]
#[kani::unwind(6)]
fn everything_comes_to_the_ground() {
    let (mut tree, within, joint) = (any_tree(), any_within(), kani::any());
    let (one, other) = (crate::any_below(BODIES), crate::any_below(BODIES));
    let old = tree[one];
    ground(&mut tree, &within, joint);
    assert!(is_sound(&tree));
    assert!(root(&tree, other) == GROUND);
    if let Some(old) = old {
        let (carrier, carried) = if old.is_reversed { (one, old.from) } else { (old.from, one) };
        assert!(holds(&tree, carrier, carried, old.joint));
    }
}

/// The first of bodies that hang together stands on the ground itself, where it is in nothing else. So a post that comes before its
/// door stands still, whichever leaf of the hinge is on it.
#[kani::proof]
#[kani::unwind(6)]
fn the_first_one_stands_still() {
    let (mut tree, within, joint) = (any_tree(), [GROUND; BODIES], kani::any());
    let first = crate::any_below(BODIES);
    let top = root(&tree, first);
    kani::assume(top != GROUND && (1..first).all(|body| root(&tree, body) != top));
    ground(&mut tree, &within, joint);
    assert!(tree[first] == Some(Link { from: GROUND, joint, is_reversed: false }));
}

/// What is said to close a circle is linked after everything else, and a motor before everything else.
#[kani::proof]
fn a_motor_comes_first() {
    let one: [bool; 3] = kani::any();
    let other: [bool; 3] = kani::any();
    let rank = |[closes, is_of_part, drives]: [bool; 3]| joint_rank(closes, is_of_part, drives);
    if one[0] && !other[0] {
        assert!(rank(one) > rank(other));
    }
    if !one[0] && one[1] && one[2] && !(!other[0] && other[1] && other[2]) {
        assert!(rank(one) < rank(other));
    }
}
