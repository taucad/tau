use crate::flow_places::*;

const WIDTH: usize = 2;
const LINKS: usize = 3;

/// What the shader does with the lists, for any two rows of two cubes with three links: from the first link of a cube on it
/// comes to every link of that cube, past none of another, and it stops at the end of the list at the latest.
#[kani::proof]
#[kani::unwind(6)]
fn a_cube_finds_all_its_links_and_no_others() {
    let at: [u32; LINKS] = kani::any();
    let rows: [u32; 3] = kani::any();
    kani::assume(rows_fit(&rows, WIDTH, &at));
    let solid: [bool; 2 * WIDTH] = kani::any();
    let mut first = solid.map(|s| if s { SOLID } else { PLAIN });
    let mut cubes = [0; LINKS + 1];
    share_out(&rows, WIDTH, &at, &mut first, &mut cubes);
    assert!(cubes[LINKS] == PLAIN);

    let cube: usize = kani::any();
    kani::assume(cube < first.len());
    if solid[cube] {
        assert!(first[cube] == SOLID);
        return;
    }
    let theirs = cubes.iter().filter(|c| **c == cube as u32).count();
    if first[cube] == PLAIN {
        assert!(theirs == 0);
        return;
    }
    let (mut link, mut met) = (first[cube] as usize, 0);
    while cubes[link] == cube as u32 {
        (link, met) = (link + 1, met + 1);
    }
    assert!(met == theirs && met > 0);
}

/// A number that is none never passes for a small one, and what passes is off by 2% at most, whatever the others are.
#[kani::proof]
#[kani::unwind(5)]
fn only_a_flow_that_adds_up_is_believed() {
    let shares: [f64; 3] = kani::any();
    let is_good = |share: f64| share.is_finite() && share.abs() <= 0.02;
    assert!(adds_up(&shares) == shares.iter().all(|share| is_good(*share)));
}
