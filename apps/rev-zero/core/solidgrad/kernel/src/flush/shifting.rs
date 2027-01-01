// Changed for Rev0, as README.md beside `src` says.
//! How area changes along lines where faces touch while they shift across them.
//!
//! Faces that part at once along a line change area faster than any rate. If they only
//! shift, they change places in a strip as wide as the motion is long.

use super::meeting::{ends, End, Level, LOOK};
use super::*;
use crate::slip;

/// A line where two surfaces touch, defined by one of them and a wall across.
pub(super) struct Line {
    on: usize,
    wall: Surface,
    curve: Curve,
}

impl Work<'_> {
    /// Add what area gains along the line where faces touch at `p`, for each way of
    /// moving. Not a number where that cannot be told. `lines` were looked at before.
    pub(super) fn shift(&self, sheets: &[Sheet], p: &P, lines: &mut Vec<Line>) -> Result<Vec<f64>> {
        let still = vec![0.0; self.ways];
        for l in lines.iter() {
            let near = (l.curve).nearest(self.shape(l.on), &l.wall, p, self.tol.on)?;
            if near.is_some_and(|(_, d)| d <= self.tol.on) {
                return Ok(still);
            }
        }
        let tol = CURVE_TOL * self.size;
        for Level { faces, .. } in self.levels(sheets, p)?.0 {
            for (i, a) in faces.iter().enumerate() {
                for b in faces[..i].iter().filter(|b| b.place != a.place) {
                    let [s, t] = [a, b].map(|f| self.shape(f.surface));
                    let Some((wall, curve)) = contact(s, t, p, &self.table.bounds, self.size, tol)
                    else {
                        continue;
                    };
                    let on = a.surface;
                    let line = Line { on, wall, curve };
                    let Some((t, _)) = line.curve.nearest(s, &line.wall, p, self.tol.on)? else {
                        return Err(LOST);
                    };
                    let here = line.curve.eval(s, &line.wall, t)?;
                    if self.shifting(sheets, &here)?.iter().all(|x| *x == 0.0) {
                        continue;
                    }
                    let sum = self.along_line(sheets, &line)?;
                    lines.push(line);
                    return Ok(sum);
                }
            }
        }
        Ok(still)
    }

    fn along_line(&self, sheets: &[Sheet], line: &Line) -> Result<Vec<f64>> {
        let Line { on, wall, curve } = line;
        let a = self.shape(*on);
        let path = Bound::new(curve, a, wall);
        let range = (0.0, curve.length());
        // Faces end where the line meets their edges.
        let edge = Edge {
            on: [*on; 2],
            between: [*on; 2],
            curve: Arc::new(curve.clone()),
            range,
            ends: (!curve.closed).then_some([0, 0]),
        };
        let bounds = curve.bounds(range);
        let mut points = Vec::new();
        for e in &self.table.edges {
            let room = e.curve.bounds(e.range).overlap(&bounds, self.tol.clear);
            let Some(room) = room else {
                continue;
            };
            let holds = |p: &P| Ok(self.table.nearest_on(e, p, self.tol.clear)?.is_some());
            for s in e.on.map(|s| self.shape(s)) {
                if !lies_in(&path, range, s, self.tol)? {
                    let mut known = points.clone();
                    let (size, tol) = (self.size, self.tol);
                    points.extend(strikes(
                        &path, &edge, s, &room, &mut known, size, tol, &holds,
                    )?);
                }
            }
        }
        let mut spans: Vec<f64> = Solid::spans(&edge);
        for p in &points {
            spans.extend(curve.nearest(a, wall, p, self.tol.on)?.map(|x| x.0));
        }
        spans.sort_by(f64::total_cmp);
        spans.dedup_by(|b, a| *b - *a < 1e-12 * self.size);
        let units = vec![self.size; self.ways];
        let sum = halving(&spans, &units, &mut |t| {
            let at = curve.eval(a, wall, t)?;
            let gained = self.shifting(sheets, &at);
            let gained = gained.unwrap_or_else(|_| vec![f64::NAN; self.ways]);
            Ok(gained.into_iter().map(|y| y * at.speed).collect())
        })?;
        Ok(sum.0)
    }

    /// The area gained per length of a line where faces touch, for each way of moving.
    pub(super) fn shifting(&self, sheets: &[Sheet], x: &Sample) -> Result<Vec<f64>> {
        let mut out = vec![0.0; self.ways];
        for Level { frame, faces } in self.levels(sheets, &x.p)?.0 {
            let n = frame[0];
            if faces.iter().all(|f| f.place == faces[0].place) || dot(&n, &x.tangent).abs() > 1e-6 {
                continue;
            }
            let across = unit(&cross(&n, &x.tangent));
            let records: Vec<&SurfaceRecord> = (faces.iter())
                .map(|f| &self.table.surfaces[f.surface])
                .collect();
            // What the leaves do, if that is the same on both sides.
            let look = |k: f64| self.beside_point(&x.p, &across, k * LOOK * self.size, &faces);
            let mut looks = [1.0, 0.3, -0.3, -1.0].map(|k| look(k).ok()).into_iter();
            let beside = looks.next().flatten();
            let beside = beside.filter(|b| looks.all(|x| x.as_ref() == Some(b)));
            for (k, out) in out.iter_mut().enumerate() {
                let speed = |f: usize| faces[f].speeds[k];
                let apart = |f: usize, g: usize| differ(speed(f), speed(g));
                let held: Vec<(usize, usize)> = (0..faces.len())
                    .flat_map(|i| (0..i).map(move |j| (i, j)))
                    .filter(|&(i, j)| faces[i].place != faces[j].place && !apart(i, j))
                    .collect();
                if held.is_empty() {
                    continue;
                }
                let heights =
                    slip::heights(&records, &self.paths[k], &x.p, [&n, &across], self.size);
                let Some(heights) = heights else {
                    *out = f64::NAN;
                    continue;
                };
                let mut cuts = Vec::new();
                for (i, j) in held {
                    match slip::strip(&heights[i], &heights[j]) {
                        Some(square) if square > 0.0 => {
                            let [bend, slide] = [0, 1].map(|m| heights[i][m] - heights[j][m]);
                            let middle = -slide / bend;
                            cuts.extend([middle - square.sqrt(), middle + square.sqrt()]);
                        }
                        Some(_) => {}
                        None => cuts.push(f64::NAN),
                    }
                }
                if cuts.is_empty() {
                    continue;
                }
                let gained = beside
                    .as_ref()
                    .filter(|_| cuts.iter().all(|c| c.is_finite()));
                let gained = gained.and_then(|beside| {
                    let used = ends(beside);
                    let most = used.iter().map(|e| speed(e.1).abs()).fold(1.0, f64::max);
                    let torn = |e: &End| sheets[faces[e.1].place].parted[k];
                    if used.iter().any(torn) {
                        return None;
                    }
                    // Faces of one sheet stay one.
                    let one = |f: usize| faces.iter().position(|g| g.place == faces[f].place);
                    let same = |f: usize, g: usize| one(f) == one(g);
                    // How many faces show where the distance is `t`, or far from there.
                    let count = |t: Option<f64>| {
                        let place = |f: usize| {
                            let f = one(f).unwrap_or(f);
                            let [bend, slide, rise] = heights[f];
                            match t {
                                Some(t) => (speed(f), 0.5 * bend * t * t + slide * t + 0.5 * rise),
                                None => (0.0, bend),
                            }
                        };
                        let mut order = used.clone();
                        order.sort_by(|a, b| place(a.1).1.total_cmp(&place(b.1).1));
                        // What parts at a speed is out of reach of the rest.
                        order.sort_by(|a, b| {
                            let [a, b] = [a, b].map(|e| place(e.1).0 / (1e-8 * most));
                            a.round().total_cmp(&b.round())
                        });
                        self.showing(&order, beside, &same)
                    };
                    cuts.sort_by(f64::total_cmp);
                    let rest = count(None)? as f64;
                    let mut sum = 0.0;
                    for w in cuts.windows(2).filter(|w| w[1] > w[0]) {
                        sum += (count(Some(0.5 * (w[0] + w[1])))? as f64 - rest) * (w[1] - w[0]);
                    }
                    Some(sum)
                });
                *out += gained.unwrap_or(f64::NAN);
            }
        }
        Ok(out)
    }
}
