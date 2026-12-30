//! Open sides of the box. Pressure waves go out through them, so that a drag settles.

use super::{CS2, Flow, settled, sums};
use rayon::prelude::*;

/// An open side of the box, one cube deep.
#[derive(Clone)]
pub struct End {
    pub axis: usize,
    pub far: bool,
    /// Whether the speed is given there, or the pressure.
    pub speed: bool,
    /// How fast the air outside goes, for each place: the axis after `axis` runs fastest, then the one after that.
    pub outside: Vec<[f32; 3]>,
}

impl Flow {
    /// The open sides. A pressure wave that arrives goes out with the speed of sound and none is sent back: of what the
    /// last layer does next, what comes from inside counts in full, and what is outside only as a slight pull.
    pub(super) fn open_ends(&mut self) {
        let n = self.size;
        for end in &self.ends {
            let (b, c) = ((end.axis + 1) % 3, (end.axis + 2) % 3);
            let at = |o: usize| {
                let mut p = [0; 3];
                p[end.axis] = if end.far { n[end.axis] - 1 } else { 0 };
                (p[b], p[c]) = (o % n[b], o / n[b]);
                p
            };
            let new: Vec<Option<[f32; 19]>> =
                (0..n[b] * n[c]).into_par_iter().with_min_len(64).map(|o| self.beyond(end, at(o), end.outside[o])).collect();
            for (o, f) in new.into_iter().enumerate() {
                if let Some(f) = f {
                    let p = at(o);
                    for q in 0..19 {
                        self.next[((p[1] + n[1] * p[2]) * 19 + q) * n[0] + p[0]] = f[q];
                    }
                }
            }
        }
    }

    fn beyond(&self, end: &End, p: [usize; 3], outside: [f32; 3]) -> Option<[f32; 19]> {
        /// How hard what is outside pulls. More holds it better and sends back more.
        const PULL: f64 = 0.3;
        let axis = end.axis;
        let cs = CS2.sqrt();
        let inward = |by: usize| {
            let mut p = p;
            p[axis] = if end.far { p[axis] - by } else { p[axis] + by };
            p
        };
        if !(0..2).all(|d| self.is_free(inward(d))) {
            return None;
        }
        let [m0, m1] = [0, 1].map(|d| {
            let (r, m) = sums(&self.load(&self.now, inward(d)));
            (r as f64, m.map(|x| x as f64 / (1.0 + r as f64)))
        });
        let out = if end.far { 1.0 } else { -1.0 };
        let wanted = outside.map(|x| x as f64);
        if end.speed {
            // The wave that arrives from inside, and the stream outside, which sends none.
            let (from_inside, from_outside) = (out * m1.1[axis] + cs * m1.0, out * wanted[axis]);
            let mut u = wanted;
            u[axis] = out * 0.5 * (from_inside + from_outside);
            let r = 0.5 * (from_inside - from_outside) / cs;
            return Some(settled(r as f32, u.map(|x| x as f32)));
        }
        let slope = |a: f64, b: f64| a - b;
        let speed = out * m0.1[axis];
        let leaves = (speed + cs) * (cs * slope(m0.0, m1.0) + out * slope(m0.1[axis], m1.1[axis]));
        let pull = PULL * cs / self.size[axis] as f64;
        let enters = -pull * cs * m0.0;
        let r = m0.0 - 0.5 * (leaves - enters) / cs;
        let mut u = m0.1;
        u[axis] -= out * 0.5 * (leaves + enters);
        for a in [(axis + 1) % 3, (axis + 2) % 3] {
            u[a] -= if speed > 0.0 {
                speed * slope(m0.1[a], m1.1[a])
            } else {
                (pull - speed) * (m0.1[a] - wanted[a])
            };
        }
        let now = settled(r as f32, u.map(|x| x as f32));
        // Air that comes in is settled. Taking the unsettled part from inside there too would let noise go round and grow.
        if speed <= 0.0 {
            return Some(now);
        }
        let next = self.load(&self.next, inward(1));
        let (nr, nm) = sums(&next);
        let rest = settled(nr, nm.map(|x| x / (1.0 + nr)));
        Some(std::array::from_fn(|q| now[q] + next[q] - rest[q]))
    }
}


