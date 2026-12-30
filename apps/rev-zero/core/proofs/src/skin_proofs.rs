use crate::skin::*;

/// Any number of rings that a mesh can count, and any of the triangles round them.
fn any_triangle() -> (usize, usize) {
    let (rings, index): (usize, usize) = (kani::any(), kani::any());
    kani::assume((1..=MOST_RINGS).contains(&rings) && index < triangles(rings));
    (rings, index)
}

/// Every corner of every triangle is a point of the cord, and no triangle has the same point twice.
#[kani::proof]
fn a_cord_has_no_corner_that_is_not_there() {
    let (rings, index) = any_triangle();
    let [a, b, c] = triangle(rings, index);
    let points = rings * SIDES;
    assert!((a as usize) < points && (b as usize) < points && (c as usize) < points);
    assert!(a != b && b != c && a != c);
}
