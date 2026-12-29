//! Problems and shares as text, so that the count of [`crate::check`] can be compared with the one that Lean proves
//! (`specs/analysis/CheckOracle.lean`, which says how the text is written). Nothing in the app reads this.

use std::fmt::Write;

use crate::{
    Answer, Physics, Problem, Refusal,
    check::{Shares, Whole, count, lay_out},
};

/// What a check of this answer would count.
pub fn write(problem: &Problem, answer: &Answer) -> Result<String, Refusal> {
    match problem.physics {
        Physics::Solid => written::<3>(problem, answer),
        Physics::Flux => written::<1>(problem, answer),
    }
}

fn written<const D: usize>(problem: &Problem, answer: &Answer) -> Result<String, Refusal> {
    let laid = lay_out::<D>(problem, answer)?;
    let (whole, shares) = (&laid.whole, &laid.shares);
    let mut out = format!("A {D} {} {}\n", whole.load.len(), problem.material.len());
    let line = |all: &mut dyn Iterator<Item = i64>| all.map(|v| v.to_string()).collect::<Vec<_>>().join(" ");
    for (e, share) in shares.cubes.iter().enumerate() {
        let corners = whole.corners[e].iter().map(|n| i64::from(*n));
        let region = whole.region.get(e).map_or(0, |r| i64::from(*r));
        let _ = writeln!(out, "C {}", line(&mut corners.chain([whole.full[e], region]).chain(share.iter().flatten().copied())));
    }
    for n in 0..whole.load.len() {
        for x in 0..D {
            let spot = [whole.load[n][x], i64::from(whole.held[n][x]), whole.pull[n][x], whole.field[n][x], shares.films[n][x]];
            let _ = writeln!(out, "S {}", line(&mut spot.into_iter()));
        }
    }
    out.push_str("E\n");
    Ok(out)
}

/// Counts every problem in a text. `None` when the text is not one.
pub fn read(text: &str) -> Option<String> {
    let (mut out, mut lines) = (String::new(), vec![]);
    for line in text.lines() {
        if line == "E" {
            let first: &&str = lines.first()?;
            out.push_str(&match first.split(' ').nth(1)? {
                "3" => counted::<3>(&lines)?,
                "1" => counted::<1>(&lines)?,
                _ => return None,
            });
            lines.clear();
        } else {
            lines.push(line);
        }
    }
    lines.is_empty().then_some(out)
}

fn numbers<const N: usize>(all: &mut impl Iterator<Item = i64>) -> Option<[i64; N]> {
    let mut out = [0; N];
    for v in &mut out {
        *v = all.next()?;
    }
    Some(out)
}

fn counted<const D: usize>(lines: &[&str]) -> Option<String> {
    let mut whole = Whole::<D> { corners: vec![], full: vec![], region: vec![], load: vec![], held: vec![], pull: vec![], field: vec![] };
    let mut shares = Shares::<D> { cubes: vec![], films: vec![] };
    let (mut materials, mut spots) = (0, vec![]);
    for line in lines {
        let (kind, rest) = line.split_once(' ')?;
        let mut all = rest.split(' ').map_while(|v| v.parse::<i64>().ok());
        match kind {
            "A" => materials = numbers::<3>(&mut all)?[2] as usize,
            "C" => {
                whole.corners.push(numbers::<8>(&mut all)?.map(|n| n as u32));
                whole.full.push(all.next()?);
                whole.region.push(all.next()? as u8);
                let mut share = [[0; D]; 8];
                for corner in &mut share {
                    *corner = numbers(&mut all)?;
                }
                shares.cubes.push(share);
            }
            "S" => spots.push(numbers::<5>(&mut all)?),
            _ => return None,
        }
    }
    for node in spots.chunks_exact(D) {
        whole.load.push(std::array::from_fn(|x| node[x][0]));
        whole.held.push(std::array::from_fn(|x| node[x][1] == 1));
        whole.pull.push(std::array::from_fn(|x| node[x][2]));
        whole.field.push(std::array::from_fn(|x| node[x][3]));
        shares.films.push(std::array::from_fn(|x| node[x][4]));
    }
    let Some(count) = count(&whole, Some(&shares), materials) else { return Some("none\n".into()) };
    let mut out = format!("W {}\nF {} {}\nR {}\n", count.work, count.films[0], count.films[1], count.rest);
    for (m, sums) in count.sums.iter().enumerate() {
        let all = sums.energy.iter().chain(&sums.cost).map(|v| v.to_string()).collect::<Vec<_>>().join(" ");
        let _ = writeln!(out, "M {m} {all}");
    }
    Some(out)
}
