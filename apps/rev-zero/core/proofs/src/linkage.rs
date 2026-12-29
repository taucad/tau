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
