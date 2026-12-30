//! Lays the boundary of a face out flat for `patch`.
//!
//! A patch repeats along one direction at most and has its outside on the
//! right of every loop. Faces that do not look like that get extra nodes: the
//! tip of a cone becomes a line, and a tube is cut open.

use crate::error::{Error, Result};
use crate::patch::Loop;
use crate::surface::Surface;
use std::f64::consts::TAU;

/// A node that is not on an edge.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Extra {
    /// Its place in surface coordinates, which never changes. At a tip, `v` is
    /// that of the tip.
    pub at: [f64; 2],
    pub tip: bool,
    /// The extra node that is the same point of the surface, or itself.
    pub twin: usize,
}

/// How a face lies in the plane.
#[derive(Clone, Debug, Default)]
pub(crate) struct Chart {
    /// The surface coordinate along which the plane repeats.
    pub axis: usize,
    pub extra: Vec<Extra>,
}

/// A loop of nodes, with its turns along both surface coordinates.
pub(crate) struct Rim {
    pub nodes: Vec<usize>,
    pub turns: [i32; 2],
}

impl Chart {
    /// Surface coordinates in the plane, and `lap` periods along.
    pub fn flat(&self, q: [f64; 2]) -> [f64; 2] {
        if self.axis == 0 {
            q
        } else {
            [q[1], -q[0]]
        }
    }
    pub fn lapped(&self, mut q: [f64; 2], lap: i32) -> [f64; 2] {
        q[self.axis] += lap as f64 * TAU;
        q
    }
    fn unflat(&self, p: [f64; 2]) -> [f64; 2] {
        if self.axis == 0 {
            p
        } else {
            [-p[1], p[0]]
        }
    }
}

const FAILED: Error = Error::Inconsistent("a face could not be laid out flat");

/// The smallest step around a point that is worth a corner of its own.
const NARROW: f64 = 1e-9;

/// Lay out loops that have the face on their left as seen along the normal
/// times `sense`. Moves the nodes of a tube by whole turns, and adds loops. `parts` says
/// into how many a whole turn along `u` or `v` has to be divided.
pub(crate) fn lay_out(
    s: &Surface,
    sense: f64,
    uv: &mut Vec<[f64; 2]>,
    rims: Vec<Rim>,
    tips: &[f64],
    parts: &dyn Fn(usize) -> usize,
) -> Result<(Chart, Vec<Loop>)> {
    let mut chart = Chart::default();
    if rims.iter().any(|r| r.turns[1] != 0) {
        chart.axis = 1;
        if rims.iter().any(|r| r.turns[0] != 0) {
            return Err(Error::InvalidInput(
                "an edge that winds both ways around a tube cannot be meshed yet",
            ));
        }
    }
    let mut walks: Vec<Loop> = rims
        .into_iter()
        .map(|mut r| {
            if sense < 0.0 {
                r.nodes.reverse();
            }
            Loop {
                nodes: r.nodes,
                turns: r.turns[chart.axis] * sense as i32,
            }
        })
        .collect();
    if let [low, high] = *tips {
        // The face goes from one point to the other, and all around.
        let count = parts(0);
        for (row, v) in [low, high].into_iter().enumerate() {
            let first = uv.len();
            for k in 0..count {
                chart.extra.push(Extra {
                    at: [TAU * k as f64 / count as f64, v],
                    tip: true,
                    twin: row * count,
                });
                uv.push([TAU * k as f64 / count as f64, v]);
            }
            let mut nodes: Vec<usize> = (first..first + count).collect();
            let mut turns = 1;
            if row > 0 {
                nodes.reverse();
                turns = -1;
            }
            walks.push(Loop { nodes, turns });
        }
    } else if let [v] = *tips {
        let rim = walks.iter().find(|w| w.turns != 0).ok_or(FAILED)?;
        // Where the rim runs back along `u`, the row at the point waits for it.
        let way = -f64::from(rim.turns.signum());
        let mut row: Vec<f64> = Vec::new();
        for &i in rim.nodes.iter().rev() {
            let u = uv[i][0];
            let gone = |from: &f64| way * (u - from);
            if row.last().is_none_or(|last| gone(last) > NARROW)
                && row.first().is_none_or(|first| gone(first) < TAU - NARROW)
            {
                row.push(u);
            }
        }
        let nodes = (uv.len()..uv.len() + row.len()).collect();
        chart.extra.extend(row.into_iter().map(|u| Extra {
            at: [u, v],
            tip: true,
            twin: 0,
        }));
        let turns = -rim.turns;
        uv.extend(chart.extra.iter().map(|e| e.at));
        walks.push(Loop { nodes, turns });
    }
    if !s.is_tube() {
        return Ok((chart, walks));
    }
    let area = |chart: &Chart, uv: &[[f64; 2]], w: &Loop| -> f64 {
        let p = |i: usize| chart.flat(uv[w.nodes[i % w.nodes.len()]]);
        let each = |i: usize| p(i)[0] * p(i + 1)[1] - p(i + 1)[0] * p(i)[1];
        (0..w.nodes.len()).map(each).sum()
    };
    let shift = |chart: &Chart, uv: &mut Vec<[f64; 2]>, w: &Loop, by: [f64; 2]| {
        for &i in &w.nodes {
            let p = chart.flat(uv[i]);
            uv[i] = chart.unflat([p[0] + by[0], p[1] + by[1]]);
        }
    };
    // A few nodes that tell where a loop is, even if it touches another at some.
    let some = |w: &Loop| -> Vec<usize> {
        let n = w.nodes.len();
        w.nodes.iter().copied().step_by(n.div_ceil(16)).collect()
    };
    if walks.iter().any(|w| w.turns != 0) {
        if s.period().is_none() {
            return Ok((chart, walks));
        }
        // A band. Everything else lies less than a turn above its lower rim.
        let low = walks.iter().position(|w| w.turns > 0).ok_or(FAILED)?;
        let low_at = |uv: &[[f64; 2]], x: f64| {
            let w = &walks[low];
            let n = w.nodes.len();
            (0..n).find_map(|i| {
                let a = chart.flat(uv[w.nodes[i]]);
                let mut b = chart.flat(uv[w.nodes[(i + 1) % n]]);
                if i + 1 == n {
                    b[0] += TAU;
                }
                let x = x + TAU * ((a[0].min(b[0]) - x) / TAU).ceil();
                let t = (x - a[0]) / (b[0] - a[0]);
                (0.0..=1.0).contains(&t).then(|| a[1] + t * (b[1] - a[1]))
            })
        };
        for (i, w) in walks.iter().enumerate().filter(|(i, _)| *i != low) {
            let mut best = (-1.0, 0.0, 0.0);
            for i in some(w) {
                let p = chart.flat(uv[i]);
                let rise = p[1] - low_at(uv, p[0]).ok_or(FAILED)?;
                let up = rise.rem_euclid(TAU);
                if up.min(TAU - up) > best.0 {
                    best = (up.min(TAU - up), rise, up);
                }
            }
            let (_, rise, mut up) = best;
            if up == 0.0 && walks[i].turns != 0 {
                up = TAU;
            }
            shift(&chart, uv, w, [0.0, up - rise]);
        }
        return Ok((chart, walks));
    }
    if let Some(outer) = walks.iter().position(|w| area(&chart, uv, w) > 0.0) {
        // An ordinary region. Move each hole into it.
        let ring: Vec<[f64; 2]> = walks[outer].nodes.iter().map(|&i| uv[i]).collect();
        let inside = |p: [f64; 2]| {
            let mut odd = false;
            for (i, a) in ring.iter().enumerate() {
                let b = ring[(i + 1) % ring.len()];
                if (a[1] > p[1]) != (b[1] > p[1])
                    && p[0] < a[0] + (p[1] - a[1]) / (b[1] - a[1]) * (b[0] - a[0])
                {
                    odd = !odd;
                }
            }
            odd
        };
        for w in walks.iter().enumerate().filter(|w| w.0 != outer) {
            let laps = [0.0, TAU, -TAU];
            let along: &[f64] = if s.period().is_some() { &laps } else { &[0.0] };
            let all = along.iter().flat_map(|x| laps.map(|y| [*x, y]));
            let mut best = (0, [0.0; 2]);
            for by in all {
                let within = |&i: &usize| inside([uv[i][0] + by[0], uv[i][1] + by[1]]);
                let count = some(w.1).into_iter().filter(|i| within(i)).count();
                if count > best.0 {
                    best = (count, by);
                }
            }
            if best.0 == 0 {
                return Err(FAILED);
            }
            shift(&chart, uv, w.1, best.1);
        }
        return Ok((chart, walks));
    }
    // The face goes all the way around both ways. Cut it where there is most
    // room between its holes.
    let mut best = (0.0, 0, 0.0);
    for axis in [0, 1] {
        chart.axis = axis;
        for k in 0..180 {
            let at = TAU * (k as f64 + 0.5) / 180.0;
            let room = |w: &Loop| {
                let ys = w.nodes.iter().map(|&i| chart.flat(uv[i])[1]);
                let (lo, hi) = ys.fold((f64::INFINITY, f64::NEG_INFINITY), |b, y| {
                    (b.0.min(y), b.1.max(y))
                });
                let above = (at - hi).rem_euclid(TAU);
                above.min(TAU - (hi - lo) - above)
            };
            let room = walks.iter().map(room).fold(TAU, f64::min);
            if room > best.0 * 1.01 + 1e-9 {
                best = (room, axis, at);
            }
        }
    }
    let (room, axis, at) = best;
    if room < 1e-3 {
        return Err(FAILED);
    }
    chart.axis = axis;
    for w in &walks {
        let y = chart.flat(uv[w.nodes[0]])[1];
        shift(&chart, uv, w, [0.0, (y - at).rem_euclid(TAU) - (y - at)]);
    }
    let count = parts(chart.axis);
    let first = uv.len();
    for (row, y) in [at, at + TAU].into_iter().enumerate() {
        for k in 0..count {
            let x = TAU * k as f64 / count as f64;
            chart.extra.push(Extra {
                at: chart.unflat([x, y]),
                tip: false,
                twin: k,
            });
        }
        let row = first + row * count;
        let mut nodes: Vec<usize> = (row..row + count).collect();
        let mut turns = 1;
        if row > first {
            nodes.reverse();
            turns = -1;
        }
        walks.push(Loop { nodes, turns });
    }
    uv.extend(chart.extra.iter().map(|e| e.at));
    Ok((chart, walks))
}
