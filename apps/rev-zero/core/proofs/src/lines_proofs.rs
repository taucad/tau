use crate::lines::lines;

/// Enough for a chain, where the first is like the second and the second like the third.
const THINGS: usize = 3;

/// Any order that has every thing once.
fn any_order() -> [usize; THINGS] {
    let order: [usize; THINGS] = kani::any();
    kani::assume(order.iter().all(|thing| *thing < THINGS));
    kani::assume((0..THINGS).all(|a| (0..a).all(|b| order[a] != order[b])));
    order
}

fn leader(order: &[usize; THINGS], found: &[usize], line: usize) -> usize {
    *order.iter().find(|thing| found[**thing] == line).unwrap_or(&order[0])
}

/// Whatever is like whatever, and even if that makes no sense: the counts add up to the number of things, a list keeps
/// its order, nothing stands with a leader it is not like, and no leader could have stood with one before it.
#[kani::proof]
#[kani::unwind(5)]
fn everything_is_counted_once_and_beside_its_like() {
    let order = any_order();
    let like: [[bool; THINGS]; THINGS] = kani::any();
    let found = lines(&order, |a, b| Some(like[a][b]));
    assert!(found.len() == THINGS);
    let mut count = 0;
    for thing in 0..THINGS {
        assert!(found[thing] <= count);
        count = count.max(found[thing] + 1);
    }
    let thing = crate::any_below(THINGS);
    let first = leader(&order, &found, found[thing]);
    assert!(first == thing || like[first][thing]);
    let line = crate::any_below(count);
    let other = leader(&order, &found, line);
    let is_before = order.iter().position(|t| *t == other) < order.iter().position(|t| *t == first);
    if first == thing && other != thing && is_before {
        assert!(!like[other][thing]);
    }
}

/// Where likeness makes sense, one line is one kind, in whatever order they are compared.
#[kani::proof]
#[kani::unwind(5)]
fn one_line_is_one_kind() {
    let kind: [u8; THINGS] = kani::any();
    let found = lines(&any_order(), |a, b| Some(kind[a] == kind[b]));
    let (a, b) = (crate::any_below(THINGS), crate::any_below(THINGS));
    assert!((found[a] == found[b]) == (kind[a] == kind[b]));
}

/// Passing over the leaders that are too small changes nothing when things come by size.
#[kani::proof]
#[kani::unwind(5)]
fn a_shorter_search_finds_the_same() {
    let size: [u8; THINGS] = kani::any();
    let like: [[bool; THINGS]; THINGS] = kani::any();
    let reach: u8 = kani::any();
    let order = any_order();
    kani::assume((1..THINGS).all(|at| size[order[at - 1]] <= size[order[at]]));
    let is_past = |a: usize, b: usize| size[b].saturating_sub(size[a]) > reach;
    let short = lines(&order, |a, b| (!is_past(a, b)).then_some(like[a][b]));
    let long = lines(&order, |a, b| Some(!is_past(a, b) && like[a][b]));
    let thing = crate::any_below(THINGS);
    assert!(short[thing] == long[thing]);
}
