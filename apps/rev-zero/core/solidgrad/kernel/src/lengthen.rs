//! Freeform walls that go on straight past their ends.
//!
//! A polynomial means nothing far past its last knot, so a wall ends soon after its face
//! does. A face beside it that moves out then finds no wall to meet. Here such walls get a
//! straight piece at each end, along the way in which they arrive there.

use crate::error::Result;
use crate::scalar::Var;
use crate::solid::Solid;
use crate::spline::Grid;
use crate::surface::Surface;
use crate::vec3::{add, along, cross, dot, norm, scale, unit, P, V3};
use std::sync::Arc;

/// How far the straight pieces reach, compared to what is asked for. Walls may lean.
const SPARE: f64 = 2.0;

/// They keep this share of the width of the wall everywhere, also once it is offset.
const LEAST: f64 = 0.25;

/// Places along the end of a wall at which that is checked.
const PLACES: usize = 200;

/// Weighted poles of a curve or of a line across a surface, each with its weight.
type Line = Vec<(V3<Var>, f64)>;

/// Add a straight piece of the length `more`, in terms of the parameter, to the end of a
/// curve of degree `p`. The last pole goes, since it lies on a line between its neighbours.
fn extend(line: &mut Line, p: usize, last: f64, more: f64) {
    let (end, w) = line.pop().unwrap();
    let (before, v) = line.last().unwrap();
    let step = |i: usize| i as f64 * more / last;
    let (way, gain) = (add(&end, &scale(before, &Var::from(-1.0))), w - v);
    for i in 1..=p {
        line.push((
            add(&end, &scale(&way, &Var::from(step(i)))),
            w + step(i) * gain,
        ));
    }
}

/// How a freeform surface and its unit normal change along the ends in direction `k`.
fn pace(s: &Surface<Var>, k: usize, (u, v): (f64, f64)) -> (P, P) {
    let net = s.net.as_ref().expect("only freeform walls are made longer");
    let mut d = [[0.0; 3]; 6];
    for (i, w) in net.grid.weights2(u, v) {
        let pole = net.poles[i].clone().map(|x| x.v);
        for (d, w) in d.iter_mut().zip(w) {
            *d = along(d, w, &pole);
        }
    }
    let [_, su, sv, suu, suv, svv] = d;
    let (way, [a, b]) = if k == 0 {
        (sv, [suv, svv])
    } else {
        (su, [suu, suv])
    };
    let n = cross(&su, &sv);
    let turn = scale(&add(&cross(&a, &sv), &cross(&su, &b)), &(1.0 / norm(&n)));
    let n = unit(&n);
    (way, along(&turn, -dot(&turn, &n), &n))
}

/// The surface with straight pieces of these lengths before and after it in direction `k`.
fn extended(s: &Surface<Var>, k: usize, more: [f64; 2]) -> Option<Surface<Var>> {
    let net = s.net.as_ref()?;
    let old = &net.grid;
    let (p, n) = (old.degree[k], old.count(k));
    let wide = old.count(0);
    let lines = old.count(1 - k);
    let at = |line: usize, i: usize| {
        if k == 0 {
            line * wide + i
        } else {
            i * wide + line
        }
    };
    let pull = |i: usize| old.weights.as_ref().map_or(1.0, |w| w[i]);
    let knots = &old.knots[k];
    let (a, b) = (knots[p], knots[n]);
    let spans = [knots[p + 1] - a, b - knots[n - 1]];
    let mut made: Vec<Line> = Vec::new();
    for line in 0..lines {
        let own = (0..n).map(|i| at(line, i));
        let heavy = |i: usize| (scale(&net.poles[i], &Var::from(pull(i))), pull(i));
        let mut row: Line = own.map(heavy).collect();
        for end in [1, 0] {
            if more[end] > 0.0 {
                extend(&mut row, p, spans[end], more[end]);
            }
            row.reverse();
        }
        let least = row.iter().map(|x| x.1).fold(f64::INFINITY, f64::min);
        if least < 0.2 * pull(at(line, 0)).min(pull(at(line, n - 1))) {
            return None;
        }
        made.push(row);
    }
    let mut full = vec![a - more[0]; p + 1];
    if more[0] > 0.0 {
        full.extend(vec![a; p - 1]);
    }
    full.extend(&knots[p + 1..n]);
    if more[1] > 0.0 {
        full.extend(vec![b; p - 1]);
    }
    full.extend(vec![b + more[1]; p + 1]);
    let count = made[0].len();
    let (outer, inner) = if k == 0 {
        (lines, count)
    } else {
        (count, lines)
    };
    let all = (0..outer).flat_map(|i| (0..inner).map(move |j| (i, j)));
    let (mut poles, mut weights) = (Vec::new(), Vec::new());
    for (i, j) in all {
        let (q, w) = if k == 0 { &made[i][j] } else { &made[j][i] };
        poles.push(scale(q, &Var::from(1.0 / w)));
        weights.push(*w);
    }
    let mut grid = Grid {
        weights: old.weights.as_ref().map(|_| Arc::new(weights)),
        ..(**old).clone()
    };
    grid.knots[k] = full;
    // The margin stays as wide as it was, for the end that did not change.
    let (lo, hi) = old.reach(k);
    grid.margin[k] = (a - lo).min(hi - b) / (b - a + more[0] + more[1]);
    Some(Surface::spline(Arc::new(grid), poles))
}

impl Solid {
    /// The same solid on surfaces of which the freeform ones go on straight for about the
    /// distance `far` past their ends, so that they can be moved by `lifts` along their
    /// normals. `None` if there are none.
    pub(crate) fn lengthened(&self, far: f64, lifts: &[f64]) -> Result<Option<Solid>> {
        let mut out = self.clone();
        let mut any = false;
        for (id, record) in self.surfaces.iter().enumerate() {
            let Some(net) = &record.shape.net else {
                continue;
            };
            let grid = &net.grid;
            // The part that carries faces, and the ends where they join others smoothly.
            let mut used = [(f64::INFINITY, f64::NEG_INFINITY); 2];
            let mut smooth: Vec<[(f64, f64); 2]> = Vec::new();
            for e in &self.edges {
                if !e.on.contains(&id) && !e.between.contains(&id) {
                    continue;
                }
                let mut own = [(f64::INFINITY, f64::NEG_INFINITY); 2];
                for part in 0..=8 {
                    let t = e.range.0 + part as f64 / 8.0 * (e.range.1 - e.range.0);
                    let q = record.shape.project(&self.sample(e, t)?.p);
                    for (own, t) in own.iter_mut().zip([q.u, q.v]) {
                        *own = (own.0.min(t), own.1.max(t));
                    }
                }
                for (used, own) in used.iter_mut().zip(own) {
                    *used = (used.0.min(own.0), used.1.max(own.1));
                }
                if e.has_helper() && e.between.contains(&id) {
                    smooth.push(own);
                }
            }
            let mut source = record.source.clone();
            for k in 0..2 {
                let (p, n) = (grid.degree[k], grid.count(k));
                let (a, b) = (grid.knots[k][p], grid.knots[k][n]);
                let slack = 1e-7 * (b - a);
                if grid.closed[k] {
                    continue;
                }
                // A wall has no use for more where another one goes on smoothly.
                let joined = |end: f64| {
                    let at = |t: f64| (t - end).abs() < slack;
                    smooth.iter().any(|own| at(own[k].0) && at(own[k].1))
                };
                let free = [
                    used[k].0 >= a - slack && !joined(a) && !(k == 1 && grid.pinched[0]),
                    used[k].1 <= b + slack && !joined(b) && !(k == 1 && grid.pinched[1]),
                ];
                if free == [false; 2] {
                    continue;
                }
                let across = grid.breaks(1 - k);
                let (c, d) = (across[0], across[across.len() - 1]);
                let place = |end: f64, i: usize| {
                    let t = c + (d - c) * i as f64 / PLACES as f64;
                    if k == 0 {
                        (end, t)
                    } else {
                        (t, end)
                    }
                };
                let mut more = [(a, free[0]), (b, free[1])].map(|(end, free)| {
                    if !free {
                        return 0.0;
                    }
                    let pace = (0..=PLACES).map(|i| {
                        let (u, v) = place(end, i);
                        let (x, y) = record.shape.tangents(u, v);
                        norm(if k == 0 { &x } else { &y })
                    });
                    SPARE * far / pace.fold(f64::INFINITY, f64::min)
                });
                // Where a wall bends, straight pieces that are too long run into each other,
                // or do so once they are moved to one side.
                let fits = |s: &Surface<Var>, end: f64, tip: f64| {
                    (0..=PLACES).all(|i| {
                        let (old, _) = pace(&record.source, k, place(end, i));
                        let (new, turn) = pace(s, k, place(tip, i));
                        lifts.iter().chain([&0.0]).all(|by| {
                            dot(&along(&new, *by, &turn), &old) >= LEAST * dot(&old, &old)
                        })
                    })
                };
                for _ in 0..6 {
                    if !more.iter().all(|m| m.is_finite()) {
                        break;
                    }
                    let Some(long) = extended(&source, k, more) else {
                        break;
                    };
                    let fine = [
                        !free[0] || fits(&long, a, a - more[0]),
                        !free[1] || fits(&long, b, b + more[1]),
                    ];
                    if fine == [true; 2] {
                        source = long;
                        any = true;
                        break;
                    }
                    for (more, fine) in more.iter_mut().zip(fine) {
                        *more *= if fine { 1.0 } else { 0.6 };
                    }
                }
            }
            out.surfaces[id].shape = source.value();
            out.surfaces[id].source = source;
        }
        Ok(any.then_some(out))
    }

    /// The result of `go` for this solid, or for one with longer walls if they turn out to
    /// be too short, as for `lengthened`. If neither works, `go` is asked to move one face after the other.
    pub(crate) fn tried(
        &self,
        far: f64,
        lifts: &[f64],
        go: &dyn Fn(&Solid, bool) -> Result<Solid>,
    ) -> Result<Solid> {
        go(self, false).or_else(|e| {
            let long = self.lengthened(far, lifts)?;
            if let Some(Ok(done)) = long.as_ref().map(|long| go(long, false)) {
                return Ok(done);
            }
            go(long.as_ref().unwrap_or(self), true).map_err(|_| e)
        })
    }
}
