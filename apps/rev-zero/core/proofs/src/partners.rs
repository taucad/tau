use crate::protocol::*;

// Pairing is a row of steps. The first joins what did not change; every other starts from any pairs at all and keeps
// them. So a part that did not change is itself at the end, whatever came or went beside it.

const PARTS: usize = 3;

fn any_part() -> PartMark {
    // The step reads nothing but the number.
    PartMark { mesh: 0, spot: 0, kind: 0, place: kani::any(), low_x: 0, low_y: 0, low_z: 0, high_x: 0, high_y: 0, high_z: 0 }
}

/// Any pairs in which no old part is used twice, and which old parts they use.
fn any_pairs() -> ([Option<u32>; PARTS], [bool; PARTS]) {
    let found: [Option<u32>; PARTS] = kani::any();
    let mut taken = [false; PARTS];
    for old in found.into_iter().flatten() {
        kani::assume((old as usize) < PARTS && !taken[old as usize]);
        taken[old as usize] = true;
    }
    (found, taken)
}

/// Each old part is used once at most, and marked when it is.
fn is_sound(found: &[Option<u32>; PARTS], taken: &[bool; PARTS]) -> bool {
    let mut used = [false; PARTS];
    for old in found.iter().flatten() {
        if *old as usize >= PARTS || used[*old as usize] {
            return false;
        }
        used[*old as usize] = true;
    }
    used == *taken
}

fn keeps(before: &[Option<u32>; PARTS], after: &[Option<u32>; PARTS]) -> bool {
    (0..PARTS).all(|n| before[n].is_none() || before[n] == after[n])
}

/// The shape and placement of any parts, with their numbers in any order, sorted.
fn any_sorted() -> [(u64, u64, u32); PARTS] {
    let all: [(u8, u8, u8); PARTS] = kani::any();
    let mut seen = [false; PARTS];
    for (i, part) in all.iter().enumerate() {
        kani::assume((part.2 as usize) < PARTS && !seen[part.2 as usize]);
        seen[part.2 as usize] = true;
        kani::assume(i == 0 || all[i - 1] <= *part);
    }
    all.map(|(mesh, spot, number)| (u64::from(mesh), u64::from(spot), u32::from(number)))
}

/// Only parts that are the same in the same place are joined, and none is left alone while an equal of it is free.
#[kani::proof]
#[kani::unwind(8)]
fn what_did_not_change_is_itself() {
    let (new, old) = (any_sorted(), any_sorted());
    let (mut found, mut taken) = ([None; PARTS], [false; PARTS]);
    join_same(&new, &old, &mut found, &mut taken);
    assert!(is_sound(&found, &taken));
    for n in new {
        for o in old {
            let is_same = (n.0, n.1) == (o.0, o.1);
            let partner = found[n.2 as usize];
            assert!(partner != Some(o.2) || is_same);
            assert!(!is_same || partner.is_some() || taken[o.2 as usize]);
        }
    }
}

/// Finding the nearest for the rest changes no pair there is.
#[kani::proof]
#[kani::unwind(5)]
fn the_nearest_takes_nothing_away() {
    let (before, mut taken) = any_pairs();
    let mut found = before;
    // Whatever nearness means. More than one byte adds nothing, as only the order of nine distances counts.
    let far: [[Option<u8>; PARTS]; PARTS] = kani::any();
    join_nearest(&mut found, &mut taken, |n, o| far[n][o].map(u64::from));
    assert!(is_sound(&found, &taken) && keeps(&before, &found));
}

/// Nor does pairing by number.
#[kani::proof]
#[kani::unwind(8)]
fn the_same_number_takes_nothing_away() {
    let new = [any_part(), any_part(), any_part()];
    let old = [any_part(), any_part(), any_part()];
    let (before, mut taken) = any_pairs();
    let mut found = before;
    join_placed(&new, &old, &mut found, &mut taken);
    assert!(is_sound(&found, &taken) && keeps(&before, &found));
}
