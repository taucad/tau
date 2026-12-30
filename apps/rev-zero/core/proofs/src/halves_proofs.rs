use crate::halves::cut;

/// How often the triangles go straight from one corner to another.
fn times(triangles: &[[u32; 3]; 4], count: usize, from: u32, to: u32) -> usize {
    let mut times = 0;
    // Always four rounds, so that the proof knows where the loop ends.
    for (index, [a, b, c]) in triangles.iter().copied().enumerate() {
        if index >= count {
            break;
        }
        times += usize::from((a, b) == (from, to)) + usize::from((b, c) == (from, to)) + usize::from((c, a) == (from, to));
    }
    times
}

/// A cut triangle has the same rim, gone round the same way, and passes through each corner that was put on it. Every other
/// side is shared by two of the new triangles that face the same way. So the surface stays closed where it was closed, and
/// keeps its outside: the triangle next to it gets the same corner in the middle of the side they share.
#[kani::proof]
fn a_cut_triangle_leaves_no_crack() {
    // Which corners they are makes no difference, only which are the same.
    let has: [bool; 3] = kani::any();
    let corners = [0, 1, 2];
    let halves = [has[0].then_some(3), has[1].then_some(4), has[2].then_some(5)];
    let (triangles, count) = cut(corners, halves);
    let (from, to): (u32, u32) = (kani::any(), kani::any());
    kani::assume(from < 6 && to < 6);
    let mut on_rim = false;
    for side in 0..3 {
        let (start, end) = (corners[side], corners[(side + 1) % 3]);
        on_rim |= match halves[side] {
            Some(half) => (from, to) == (start, half) || (from, to) == (half, end),
            None => (from, to) == (start, end),
        };
    }
    let there = times(&triangles, count, from, to);
    if on_rim {
        assert!(there == 1 && times(&triangles, count, to, from) == 0);
    } else if times(&triangles, count, to, from) == 1 && there == 0 {
        // The way back along the rim.
        let mut back = false;
        for side in 0..3 {
            let (start, end) = (corners[side], corners[(side + 1) % 3]);
            back |= match halves[side] {
                Some(half) => (to, from) == (start, half) || (to, from) == (half, end),
                None => (to, from) == (start, end),
            };
        }
        assert!(back);
    } else {
        assert!(there == times(&triangles, count, to, from) && there <= 1);
    }
    assert!(from != to || there == 0);
}
