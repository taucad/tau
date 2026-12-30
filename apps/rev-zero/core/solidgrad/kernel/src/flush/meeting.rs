//! How area starts to change around a point where faces touch.
//!
//! Close to the point, every face that is tangent there is a height over their
//! common tangent plane: a quadratic form plus how far it has moved. Lengths
//! that count shrink with the root of that motion, so area changes in proportion to it.
//! In each direction the heights change their order at known distances, and between
//! those the solids say how many of the faces bound the result. Adding this up over
//! all directions gives the rate. It has no end where faces stay as close in some
//! direction, as they do along a line of contact.

use super::*;

/// A tangent face, as a height over the tangent plane.
pub(super) struct Sheet {
    pub leaf: usize,
    pub face: usize,
    pub surface: usize,
    /// Those with one number lie on each other.
    pub place: usize,
    /// Its second derivatives.
    bend: [f64; 3],
    pub speeds: Vec<f64>,
    normal: P,
}

/// What a leaf does in one direction from the point.
#[derive(Clone, PartialEq)]
pub(super) enum Beside {
    /// The same above and below.
    All(bool),
    /// Material ends at these sheets. Each says whether it lies below.
    Ends(Vec<(usize, bool)>),
}

/// Where a leaf ends: the leaf, the face, and whether it lies below that.
pub(super) type End = (usize, usize, bool);

/// All the places where leaves end.
pub(super) fn ends(beside: &[Beside]) -> Vec<End> {
    let all = beside.iter().enumerate().map(|(leaf, b)| match b {
        Beside::All(_) => vec![],
        Beside::Ends(ends) => ends.iter().map(|&(f, below)| (leaf, f, below)).collect(),
    });
    all.flatten().collect()
}

/// How far from the point to look, as a share of the size.
pub(super) const LOOK: f64 = 1e-3;

/// Directions closer than this cannot be told apart.
const NARROW: f64 = 1e-2;

/// How the faces rise in a direction, per square of the distance.
fn heights(faces: &[Sheet], t: f64) -> Vec<f64> {
    let (sin, cos) = t.sin_cos();
    let bend = |b: &[f64; 3]| b[0] * cos * cos + 2.0 * b[1] * sin * cos + b[2] * sin * sin;
    faces.iter().map(|f| 0.5 * bend(&f.bend)).collect()
}

/// Faces that share a tangent plane at a point.
pub(super) struct Level {
    /// The normal, and two directions in the plane.
    pub frame: [P; 3],
    pub faces: Vec<Sheet>,
}

/// Every face at a point: its surface and its normal there.
type Crossing = Vec<(usize, P)>;

impl Work<'_> {
    /// The faces at a point, and those of them that are tangent to others.
    pub(super) fn levels(&self, sheets: &[super::Sheet], p: &P) -> Result<(Vec<Level>, Crossing)> {
        let mut tangent = Vec::new();
        let mut crossing = Vec::new();
        for (leaf, first) in self.leaves.iter().zip(&self.first) {
            let i = tangent.len();
            tangent.push(Vec::new());
            for (k, f) in leaf.faces.iter().enumerate() {
                let s = first + f.surface;
                let q = self.shape(s).project(p);
                if f.bounds.touches_ball(p, self.tol.clear)
                    && q.distance.abs() <= self.tol.on
                    && leaf.place_on_face(k, p, self.tol)? != Place::Outside
                {
                    tangent[i].push((k, s, q.normal));
                    crossing.push((s, q.normal));
                }
            }
        }
        // Several pairs of faces can be tangent at one point.
        let mut planes: Vec<P> = Vec::new();
        for (s, n) in &crossing {
            let level = |m: &P| norm(&cross(n, m)) < 1e-6;
            let parts = |(t, m): &(usize, P)| t != s && level(m);
            if crossing.iter().any(parts) && !planes.iter().any(level) {
                planes.push(*n);
            }
        }
        let mut out = Vec::new();
        for n in planes {
            let side = [0, 1, 2].map(|i| (n[i].abs() < 0.6) as u8 as f64);
            let x = unit(&cross(&n, &side));
            let y = cross(&n, &x);
            let mut faces = Vec::new();
            for (leaf, all) in tangent.iter().enumerate() {
                for (face, s, m) in all.iter().filter(|f| norm(&cross(&n, &f.2)) < 1e-6) {
                    let place = sheets.iter().position(|x| x.members.contains(s));
                    let place = place.ok_or(LOST)?;
                    let flip = dot(&n, m).signum();
                    // Those on one surface bend alike to the last digit.
                    let rep = sheets[place].members[0];
                    let (_, speeds) = self.speed(*s, p);
                    faces.push(Sheet {
                        leaf,
                        face: *face,
                        surface: *s,
                        place,
                        bend: self.bends(rep, p, [&n, &x, &y])?,
                        speeds: speeds.into_iter().map(|v| flip * v).collect(),
                        normal: *m,
                    });
                }
            }
            out.push(Level {
                frame: [n, x, y],
                faces,
            });
        }
        Ok((out, crossing))
    }

    /// The rate of area for each way of moving, from the surroundings of a point
    /// where faces are tangent. Not finite where area changes faster than that.
    pub(super) fn parting(&self, sheets: &[super::Sheet], p: &P) -> Result<Vec<f64>> {
        let mut out = vec![0.0; self.ways];
        let (levels, crossing) = self.levels(sheets, p)?;
        for Level { frame, faces } in levels {
            let [n, x, y] = frame;
            let apart = |a: &Sheet, b: &Sheet| {
                let mut speeds = a.speeds.iter().zip(&b.speeds);
                a.place != b.place && speeds.any(|(a, b)| differ(*a, *b))
            };
            if !faces.iter().any(|a| faces.iter().any(|b| apart(a, b))) {
                continue;
            }
            let around = self.sectors(p, [&n, &x, &y], &faces, &crossing)?;
            for (range, beside) in around {
                let gained = match beside {
                    Some(beside) => self.gained(&faces, range, &beside),
                    None => self.ungained(&faces, range),
                };
                out.iter_mut().zip(gained).for_each(|(o, g)| *o += g);
            }
        }
        Ok(out)
    }

    /// The second derivatives of a surface's height over its tangent plane.
    fn bends(&self, s: usize, p: &P, [n, x, y]: [&P; 3]) -> Result<[f64; 3]> {
        let shape = self.shape(s);
        let h = 1e-4 * self.size;
        let most = shape.normal_change(p, h) / h;
        let h = (LOOK * self.size).min(1e-2 / most);
        let q = shape.project(p);
        // Second derivatives can jump along the lines between pieces.
        for (k, at) in [q.u, q.v].into_iter().enumerate() {
            if shape.kinks(k).iter().any(|line| {
                let [a, b] = shape.tangents(q.u, q.v).into();
                (at - line).abs() * norm([&a, &b][k]) < 3.0 * h
            }) {
                return Err(LOST);
            }
        }
        let lean = |t: &P, j: f64| {
            let m = shape.project(&along(p, j * h, t)).normal;
            let up = dot(&m, n);
            [x, y].map(|t| -dot(&m, t) / up)
        };
        let slope = |t: &P| {
            let [a, b, c, d] = [-2.0, -1.0, 1.0, 2.0].map(|j| lean(t, j));
            [0, 1].map(|i| (a[i] - 8.0 * b[i] + 8.0 * c[i] - d[i]) / (12.0 * h))
        };
        let ([xx, xy], [yx, yy]) = (slope(x), slope(y));
        Ok([xx, 0.5 * (xy + yx), yy])
    }

    /// Ranges of directions in which nothing changes, and what each leaf does there if
    /// that can be told.
    #[allow(clippy::type_complexity)]
    fn sectors(
        &self,
        p: &P,
        [n, x, y]: [&P; 3],
        faces: &[Sheet],
        crossing: &[(usize, P)],
    ) -> Result<Vec<((f64, f64), Option<Vec<Beside>>)>> {
        let mut cuts = vec![0.0];
        let mut cut = |d: &P| {
            let (a, b) = (dot(d, x), dot(d, y));
            if a.hypot(b) > 1e-9 * norm(d) {
                let at = b.atan2(a);
                cuts.extend([at, at + 0.5 * TAU].map(|t| t.rem_euclid(TAU)));
            }
        };
        for e in &self.table.edges {
            if let Some((t, _)) = self.table.nearest_on(e, p, self.tol.on)? {
                cut(&self.table.sample(e, t)?.tangent);
            }
        }
        for (_, m) in crossing.iter().filter(|c| norm(&cross(&c.1, n)) > 1e-6) {
            cut(&cross(n, m));
        }
        for (i, a) in faces.iter().enumerate() {
            for b in faces[..i].iter().filter(|b| b.place != a.place) {
                let [p, q, r] = [0, 1, 2].map(|k| a.bend[k] - b.bend[k]);
                let (mean, half) = (0.5 * (p + r), (0.5 * (p - r)).hypot(q));
                let main = 0.5 * q.atan2(0.5 * (p - r));
                // Where `mean + half * cos(2 t)` is zero. For faces that touch along a
                // line that is one direction, give or take rounding.
                let share = -mean / half;
                if half > 0.0 && share.abs() < 1.0 + 1e-6 {
                    let far = match share {
                        x if x > 1.0 - 1e-6 => 0.0,
                        x if x < 1e-6 - 1.0 => 0.25 * TAU,
                        x => 0.5 * x.acos(),
                    };
                    for t in [main - far, main + far] {
                        cuts.extend([t, t + 0.5 * TAU].map(|t| t.rem_euclid(TAU)));
                    }
                }
            }
        }
        cuts.sort_by(f64::total_cmp);
        cuts.push(TAU);
        // Some are the same but for rounding.
        cuts.dedup_by(|b, a| *b - *a < 1e-5);
        *cuts.last_mut().unwrap() = TAU;
        let mut out = Vec::new();
        for w in cuts.windows(2) {
            let (sin, cos) = (0.5 * (w[0] + w[1])).sin_cos();
            let way = along(&scale(x, &cos), sin, y);
            let far = LOOK * self.size * (w[1] - w[0]).min(1.0);
            let look = |far: f64| self.beside_point(p, &way, far, faces).ok();
            let beside = look(far).filter(|_| w[1] - w[0] > NARROW);
            let sure = beside.filter(|b| look(0.3 * far).as_ref() == Some(b));
            out.push(((w[0], w[1]), sure));
        }
        Ok(out)
    }

    /// What each leaf does a little way from a point.
    pub(super) fn beside_point(
        &self,
        p: &P,
        way: &P,
        far: f64,
        faces: &[Sheet],
    ) -> Result<Vec<Beside>> {
        let q = along(p, far, way);
        let mut out = Vec::new();
        for (i, leaf) in self.leaves.iter().enumerate() {
            let mut ends = Vec::new();
            for (k, f) in faces.iter().enumerate().filter(|f| f.1.leaf == i) {
                let face = &leaf.faces[f.face];
                let shape = &leaf.surfaces[face.surface].shape;
                let foot = shape.project(&q);
                let foot = along(&q, -foot.distance, &foot.normal);
                match leaf.place_on_face(f.face, &foot, self.tol)? {
                    Place::Outside => {}
                    Place::Face(_) => {
                        // Speeds are measured along one normal for all.
                        let up = face.sense * dot(&f.normal, &faces[0].normal) > 0.0;
                        ends.push((k, up));
                    }
                    _ => return Err(LOST),
                }
            }
            out.push(match &ends[..] {
                [] => match leaf.locate(&q, self.tol)? {
                    Place::Inside => Beside::All(true),
                    Place::Outside => Beside::All(false),
                    _ => return Err(LOST),
                },
                _ => Beside::Ends(ends),
            });
        }
        Ok(out)
    }

    /// `gained` where nothing is known of the leaves. It is zero for ways in which no
    /// faces cross that did not before.
    fn ungained(&self, faces: &[Sheet], range: (f64, f64)) -> Vec<f64> {
        let mut out = vec![0.0; self.ways];
        for t in [
            range.0 - NARROW,
            0.5 * (range.0 + range.1),
            range.1 + NARROW,
        ] {
            let heights = heights(faces, t);
            let most = heights.iter().map(|h| h.abs()).fold(0.0, f64::max);
            for (i, a) in faces.iter().enumerate() {
                for (j, b) in faces[..i]
                    .iter()
                    .enumerate()
                    .filter(|b| b.1.place != a.place)
                {
                    let above = heights[i] - heights[j];
                    for (k, out) in out.iter_mut().enumerate() {
                        let (v, w) = (a.speeds[k], b.speeds[k]);
                        if differ(v, w) && (v - w).signum() * above < -1e-7 * most {
                            *out = f64::NAN;
                        }
                    }
                }
            }
        }
        out
    }

    /// The rate of area over a range of directions, for each way of moving.
    fn gained(&self, faces: &[Sheet], range: (f64, f64), beside: &[Beside]) -> Vec<f64> {
        let wide = range.1 - range.0;
        // Which faces lie above which others far away is the same all over the range.
        let middle = range.0 + 0.5 * wide;
        let far = heights(faces, middle);
        let at = |t: f64| -> Vec<f64> {
            let heights = heights(faces, t);
            let ways = 0..self.ways;
            ways.map(|k| self.shown(faces, [&heights, &far], k, beside))
                .collect()
        };
        let rule = gauss(12);
        let part = |a: f64, b: f64| -> Vec<f64> {
            let mut out = vec![0.0; self.ways];
            for (x, w) in &rule {
                let row = at(0.5 * (a + b) + 0.5 * (b - a) * x);
                out.iter_mut()
                    .zip(row)
                    .for_each(|(o, y)| *o += 0.5 * (b - a) * w * y);
            }
            out
        };
        // Faces that bend alike stay together longer than this can tell.
        let alike = |k: usize| {
            let used = |f: usize| {
                let ends = |b: &Beside| matches!(b, Beside::Ends(e) if e.iter().any(|x| x.0 == f));
                beside.iter().any(ends)
            };
            let most = far.iter().map(|h| h.abs()).fold(0.0, f64::max);
            (0..faces.len()).any(|i| {
                (0..i).any(|j| {
                    faces[i].place != faces[j].place
                        && differ(faces[i].speeds[k], faces[j].speeds[k])
                        && (far[i] - far[j]).abs() < 1e-5 * most
                        && used(i)
                        && used(j)
                })
            })
        };
        // Next to a direction in which faces stay together it grows without end.
        let middle = at(middle);
        let ends = [range.0 + 1e-5 * wide, range.1 - 1e-5 * wide].map(at);
        let mut endless = vec![false; self.ways];
        for (k, endless) in endless.iter_mut().enumerate() {
            let near = ends.iter().map(|e| e[k].abs()).fold(0.0, f64::max);
            *endless = alike(k) || !middle[k].is_finite() || 1e-5 * near > 1e-3 * middle[k].abs();
        }
        let mut total = vec![0.0; self.ways];
        let mut todo = vec![(range.0, range.1, part(range.0, range.1), 0)];
        while let Some((a, b, whole, depth)) = todo.pop() {
            let mid = 0.5 * (a + b);
            let (left, right) = (part(a, mid), part(mid, b));
            let sum = |i: usize| left[i] + right[i];
            let near = |i: usize| endless[i] || (sum(i) - whole[i]).abs() <= 1e-12 * sum(i).abs();
            if depth == 20 || (0..self.ways).all(near) {
                (0..self.ways).for_each(|i| total[i] += sum(i));
            } else {
                todo.extend([(a, mid, left, depth + 1), (mid, b, right, depth + 1)]);
            }
        }
        let ways = total.into_iter().zip(endless);
        ways.map(|(t, endless)| if endless { f64::NAN } else { t })
            .collect()
    }

    /// How many faces bound the result if those of the leaves lie in this order.
    pub(super) fn showing(
        &self,
        order: &[End],
        beside: &[Beside],
        same: &dyn Fn(usize, usize) -> bool,
    ) -> Option<usize> {
        let mut state: Vec<bool> = (beside.iter())
            .map(|b| match b {
                Beside::All(state) => *state,
                Beside::Ends(_) => false,
            })
            .collect();
        for (leaf, _, below) in order.iter().rev() {
            state[*leaf] = *below;
        }
        let mut last = self.tree.state(&state);
        let mut shown = 0;
        for (i, (leaf, f, below)) in order.iter().enumerate() {
            if state[*leaf] != *below {
                return None;
            }
            state[*leaf] = !below;
            if order.get(i + 1).is_some_and(|x| same(*f, x.1)) {
                continue;
            }
            let now = self.tree.state(&state);
            shown += (now != last) as usize;
            last = now;
        }
        Some(shown)
    }

    /// The area gained in one direction, per angle: how many faces more show than
    /// do far away, summed over half the square of the distance.
    fn shown(
        &self,
        faces: &[Sheet],
        [heights, far]: [&[f64]; 2],
        way: usize,
        beside: &[Beside],
    ) -> f64 {
        let used = ends(beside);
        let speed = |f: usize| faces[f].speeds[way];
        let most = used.iter().map(|x| speed(x.1).abs()).fold(1.0, f64::max);
        // How many faces bound the result where the square of the distance is `r`,
        // or far away.
        let count = |r: Option<f64>| -> Option<usize> {
            let height = |f: usize| r.map_or(far[f], |r| r * heights[f] + speed(f));
            let mut order = used.clone();
            order.sort_by(|a, b| {
                if faces[a.1].place == faces[b.1].place {
                    speed(a.1).total_cmp(&speed(b.1))
                } else {
                    height(a.1).total_cmp(&height(b.1))
                }
            });
            // Faces that move as one change the result as one.
            let same = |f: usize, g: usize| {
                faces[g].place == faces[f].place && (speed(g) - speed(f)).abs() < 1e-9 * most
            };
            self.showing(&order, beside, &same)
        };
        let mut cuts = vec![0.0];
        for (i, a) in used.iter().enumerate() {
            for b in used[..i].iter() {
                if faces[a.1].place == faces[b.1].place {
                    continue;
                }
                let ahead = speed(b.1) - speed(a.1);
                // They cross if the one that lies below far away gets ahead.
                if differ(speed(a.1), speed(b.1)) && ahead * (far[b.1] - far[a.1]) < 0.0 {
                    let above = (heights[b.1] - heights[a.1]) * -ahead.signum();
                    cuts.push(ahead.abs() / above.max(1e-15 * ahead.abs()));
                }
            }
        }
        cuts.sort_by(f64::total_cmp);
        let Some(rest) = count(None) else {
            return f64::NAN;
        };
        let mut sum = 0.0;
        for w in cuts.windows(2).filter(|w| w[1] > w[0]) {
            match count(Some(0.5 * (w[0] + w[1]))) {
                Some(shown) => sum += (shown as f64 - rest as f64) * (w[1] - w[0]),
                None => return f64::NAN,
            }
        }
        0.5 * sum
    }
}
