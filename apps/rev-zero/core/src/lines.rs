//! Puts equal things on one line. No dependencies, so the prover can read it.

/// Which line each thing is on, for things numbered from 0. `order` has every number once and says who comes first; the
/// first of a line leads it. Lines are numbered by the least number on each, so a list keeps the order it had.
///
/// A thing goes on a line only if it is like the *leader*. Likeness within a tolerance does not carry over, and a chain
/// of small differences must not put two clearly different things on one line.
///
/// `like` compares a leader with a later thing. `None` says that no earlier leader will do either, which lets a sorted
/// `order` pass over most of them.
pub(crate) fn lines(order: &[usize], like: impl Fn(usize, usize) -> Option<bool>) -> Vec<usize> {
    let mut leaders: Vec<usize> = Vec::with_capacity(order.len());
    let mut found = vec![0; order.len()];
    for thing in order {
        let mut line = leaders.len();
        for (index, leader) in leaders.iter().enumerate().rev() {
            match like(*leader, *thing) {
                Some(true) => {
                    line = index;
                    break;
                }
                Some(false) => {}
                None => break,
            }
        }
        if line == leaders.len() {
            leaders.push(*thing);
        }
        if let Some(place) = found.get_mut(*thing) {
            *place = line;
        }
    }
    let mut numbers = vec![usize::MAX; order.len()];
    let mut next = 0;
    for line in &mut found {
        if let Some(number) = numbers.get_mut(*line) {
            if *number == usize::MAX {
                *number = next;
                next += 1;
            }
            *line = *number;
        }
    }
    found
}
