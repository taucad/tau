//! Which part of a new build is which part of the one before.

/// What tells one part of a build from the others.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct PartMark {
    /// Its shape.
    pub mesh: u64,
    /// Its placement. The same number stands for the same one in both builds.
    pub spot: u64,
    /// Its name, or the statement that made it. Several parts may share one.
    pub kind: u64,
    /// Its number in the whole model.
    pub place: u32,
    /// The box around it where it stands, in thousandths of the size of the model.
    pub low_x: i32,
    pub low_y: i32,
    pub low_z: i32,
    pub high_x: i32,
    pub high_y: i32,
    pub high_z: i32,
}

/// How far apart, over all six sides, the boxes of one part may be when only its triangles or its inside changed.
const SAME_BOX: u64 = 6;
/// Comparisons that take a few milliseconds. With more, parts that changed fade.
const MOST_PAIRS: usize = 1 << 20;

/// How far one box is from the other.
fn apart(one: &PartMark, other: &PartMark) -> u64 {
    let side = |a: i32, b: i32| u64::from(a.abs_diff(b));
    side(one.low_x, other.low_x)
        + side(one.low_y, other.low_y)
        + side(one.low_z, other.low_z)
        + side(one.high_x, other.high_x)
        + side(one.high_y, other.high_y)
        + side(one.high_z, other.high_z)
}

/// Pairs parts still without a partner that are each other's nearest. `far` is how far a new part is from an old one,
/// or nothing when they cannot be one.
pub fn join_nearest(found: &mut [Option<u32>], taken: &mut [bool], far: impl Fn(usize, usize) -> Option<u64>) {
    let arrived = found.iter().filter(|f| f.is_none()).count();
    let left = taken.iter().filter(|t| !**t).count();
    if arrived == 0 || left == 0 || arrived.saturating_mul(left) > MOST_PAIRS {
        return;
    }
    // For each part how far its nearest is, and which.
    let mut nearest_new = vec![(u64::MAX, 0u32); taken.len()];
    let mut nearest_old = vec![(u64::MAX, 0u32); found.len()];
    for n in (0..found.len()).filter(|n| found[*n].is_none()) {
        for o in (0..taken.len()).filter(|o| !taken[*o]) {
            if let Some(far) = far(n, o) {
                if far < nearest_old[n].0 {
                    nearest_old[n] = (far, o as u32);
                }
                if far < nearest_new[o].0 {
                    nearest_new[o] = (far, n as u32);
                }
            }
        }
    }
    for (n, (far, o)) in nearest_old.into_iter().enumerate() {
        let o = o as usize;
        if far < u64::MAX && nearest_new[o].1 as usize == n {
            found[n] = Some(o as u32);
            taken[o] = true;
        }
    }
}

/// Pairs parts of the same shape in the same place, in order when there are several. Both lists hold the shape, the
/// placement and the number of every part, sorted.
pub fn join_same(new: &[(u64, u64, u32)], old: &[(u64, u64, u32)], found: &mut [Option<u32>], taken: &mut [bool]) {
    let (mut i, mut j) = (0, 0);
    while i < new.len() && j < old.len() {
        let (n, o) = (new[i], old[j]);
        if (n.0, n.1) == (o.0, o.1) {
            found[n.2 as usize] = Some(o.2);
            taken[o.2 as usize] = true;
            (i, j) = (i + 1, j + 1);
        } else if (n.0, n.1) < (o.0, o.1) {
            i += 1;
        } else {
            j += 1;
        }
    }
}

/// Pairs parts still without a partner that have the same number in the whole model. Both are in that order.
pub fn join_placed(new: &[PartMark], old: &[PartMark], found: &mut [Option<u32>], taken: &mut [bool]) {
    let (mut n, mut o) = (0, 0);
    while n < new.len() && o < old.len() {
        if old[o].place < new[n].place {
            o += 1;
        } else {
            if old[o].place == new[n].place && found[n].is_none() && !taken[o] {
                found[n] = Some(o as u32);
                taken[o] = true;
            }
            n += 1;
        }
    }
}

/// Pairs the parts that did not change: the same shape in the same place, then the same box in the same place.
/// Also says which old parts have a partner.
pub fn unchanged_parts(new: &[PartMark], old: &[PartMark]) -> (Vec<Option<u32>>, Vec<bool>) {
    let mut found = vec![None; new.len()];
    let mut taken = vec![false; old.len()];
    let sorted = |all: &[PartMark]| {
        let mut order: Vec<(u64, u64, u32)> = all.iter().enumerate().map(|(i, p)| (p.mesh, p.spot, i as u32)).collect();
        order.sort_unstable();
        order
    };
    join_same(&sorted(new), &sorted(old), &mut found, &mut taken);
    // Of two that are as near, the one of its own kind, then the first.
    join_nearest(&mut found, &mut taken, |n, o| {
        let far = apart(&new[n], &old[o]);
        (far <= SAME_BOX).then_some(far * 2 + u64::from(new[n].kind != old[o].kind))
    });
    (found, taken)
}

/// For each part of a new build the one it was, each used once, or none.
///
/// What did not change comes first, so a part that comes or goes never makes its neighbours take each other's
/// places. Of the rest, those at the same number are the same when as many parts were built (`is_as_many`).
/// Otherwise a part is the nearest of its kind, and one that is not surely another is left to fade.
#[cfg_attr(not(kani), uniffi::export)]
pub fn pair_parts(new: Vec<PartMark>, old: Vec<PartMark>, is_as_many: bool) -> Vec<Option<u32>> {
    let (mut found, mut taken) = unchanged_parts(&new, &old);
    if is_as_many {
        join_placed(&new, &old, &mut found, &mut taken);
    }
    let far = |n: &PartMark, o: &PartMark| (n.kind == o.kind).then(|| apart(n, o));
    join_nearest(&mut found, &mut taken, |n, o| far(&new[n], &old[o]).filter(|_| new[n].mesh == old[o].mesh));
    join_nearest(&mut found, &mut taken, |n, o| far(&new[n], &old[o]));
    found
}
