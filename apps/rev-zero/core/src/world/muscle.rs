//! What a muscle does, as curves, and the numbers with which MuJoCo writes some of them. Nothing here decides: what the
//! numbers are read from is held against the curves that they give, by `mjcf/words.rs`.

use crate::laws::curve::at;
use crate::laws::{Curve, Knot};

/// How hard a muscle pulls. It gives its gain times what its length and its speed allow, by how awake it is, and it holds back
/// by itself where it is stretched. A gain above nought pulls the other way round, and all of its curves then count so.
#[derive(Clone, Debug, PartialEq)]
pub struct Muscle {
    /// The share of its gain at each length of what it pulls on, in metres or radians.
    pub by_length: Curve,
    /// The share at each speed, in metres or radians a second. It is less where it gets shorter.
    pub by_speed: Curve,
    /// Newtons, or newton metres on a joint that turns, that it pulls with at each length when it is told nothing.
    pub rest: Curve,
    /// Seconds to wake when it is so far awake, from 0 to 1.
    pub wakes: Curve,
    /// Seconds to fall asleep then.
    pub sleeps: Curve,
    /// How much of the first of the two holds, by how much further awake it is told to be than it is.
    pub blends: Curve,
}

/// MuJoCo's family of muscles.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Numbers {
    /// Seconds to wake and to fall asleep, and how softly it goes from the one to the other.
    pub timing: [f64; 3],
    /// Where the muscle would have no length, and its best length, in the unit of what it pulls on.
    pub zero: f64,
    pub best: f64,
    /// The shortest and the longest at which it can pull, and the speed at which it no longer can, in best lengths.
    pub shortest: f64,
    pub longest: f64,
    pub fastest: f64,
    /// Its pull when it is told nothing and stretched to its longest, less half, and when it is drawn out fast. Shares of its gain.
    pub stretched: f64,
    pub drawn: f64,
}

/// A polynomial of the places counted in `unit`, as one of the places themselves.
fn knot(at: f64, value: f64, more: [f64; 5], unit: f64) -> Knot {
    Knot { at, value, more: std::array::from_fn(|power| more[power] / unit.powi(power as i32 + 1)) }
}

fn pieces(value: f64, knots: Vec<Knot>) -> Curve {
    Curve::Pieces { start: 0.0, value, slope: 0.0, knots }
}

impl Numbers {
    /// Whether they make a muscle at all.
    fn is_sound(&self) -> bool {
        let Self { timing: [wakes, sleeps, softly], zero, best, shortest, longest, fastest, stretched, drawn } = *self;
        let is_whole = [wakes, sleeps, softly, zero, best, shortest, longest, fastest, stretched, drawn].into_iter().all(f64::is_finite);
        let has_time = wakes > 0.0 && sleeps > 0.0 && softly >= 0.0;
        is_whole && has_time && best > 0.0 && shortest < 1.0 && 1.0 < longest && fastest > 0.0 && stretched >= 0.0 && drawn >= 1.0
    }

    /// The curves of `mju_muscleGain`, `mju_muscleBias` and `mju_muscleDynamics` in `engine_util_misc.c`. `gain` is without its
    /// sign.
    pub fn muscle(&self, gain: f64) -> Option<Muscle> {
        if !self.is_sound() {
            return None;
        }
        let Self { timing: [wakes, sleeps, softly], zero, best, shortest, longest, fastest, stretched, drawn } = *self;
        let place = |length: f64| zero + length * best;
        let (rises, falls) = ((1.0 - shortest) / 2.0, (longest - 1.0) / 2.0);
        // Each half of the hill is two parabolas that meet at one half.
        let up = |width: f64| [0.0, 0.5 / (width * width), 0.0, 0.0, 0.0];
        let top = |width: f64| [1.0 / width, -0.5 / (width * width), 0.0, 0.0, 0.0];
        let by_length = pieces(
            0.0,
            vec![
                knot(place(shortest), 0.0, up(rises), best),
                knot(place(1.0 - rises), 0.5, top(rises), best),
                knot(place(1.0), 1.0, [0.0, -0.5 / (falls * falls), 0.0, 0.0, 0.0], best),
                knot(place(1.0 + falls), 0.5, [-1.0 / falls, 0.5 / (falls * falls), 0.0, 0.0, 0.0], best),
                knot(place(longest), 0.0, [0.0; 5], best),
            ],
        );
        let (quick, over) = (best * fastest, drawn - 1.0);
        let mut speeds = vec![knot(-quick, 0.0, [0.0, 1.0, 0.0, 0.0, 0.0], quick)];
        if over > 0.0 {
            speeds.push(knot(0.0, 1.0, [2.0, -1.0 / over, 0.0, 0.0, 0.0], quick));
        }
        speeds.push(knot(over * quick, drawn, [0.0; 5], quick));
        let most = gain * stretched;
        let mut rests = vec![knot(place(1.0), 0.0, up(falls).map(|share| share * most), best)];
        // It is half of that there, but for rounding, and a curve that fell by that would be refused.
        let half = at(0.0, 0.0, 0.0, &rests, place(1.0 + falls));
        rests.push(knot(place(1.0 + falls), half, [most / falls, 0.0, 0.0, 0.0, 0.0], best));
        let rest = pieces(0.0, rests);
        let blends = if softly > 0.0 {
            let begins = knot(-softly / 2.0, 0.0, [0.0, 0.0, 10.0, -15.0, 6.0], softly);
            vec![begins, knot(softly / 2.0, 1.0, [0.0; 5], softly)]
        } else {
            vec![knot(0.0, 1.0, [0.0; 5], 1.0)]
        };
        Some(Muscle {
            by_length,
            by_speed: pieces(0.0, speeds),
            rest,
            wakes: Curve::Pieces { start: 0.0, value: 0.5 * wakes, slope: 1.5 * wakes, knots: Vec::new() },
            sleeps: Curve::Shares { size: sleeps, from: 0.5, slope: 1.5 },
            blends: pieces(0.0, blends),
        })
    }

    /// Numbers that give these curves, if there are any. Where a muscle would have no length shows in none of them, so it is put
    /// where the lengths at which it pulls are one best length apart.
    pub fn of(muscle: &Muscle, gain: f64) -> Option<Self> {
        let knots = |curve: &Curve| if let Curve::Pieces { knots, .. } = curve { knots.clone() } else { Vec::new() };
        let lengths: [Knot; 5] = knots(&muscle.by_length).try_into().ok()?;
        let [ends, top] = [lengths[0].at, lengths[2].at];
        let best = lengths[4].at - ends;
        let zero = top - best;
        let speeds = knots(&muscle.by_speed);
        let Curve::Pieces { slope, .. } = muscle.wakes else { return None };
        let Curve::Shares { size: sleeps, .. } = muscle.sleeps else { return None };
        let softly = match knots(&muscle.blends)[..] {
            [begins, ends] => ends.at - begins.at,
            _ => 0.0,
        };
        let numbers = Self {
            timing: [slope / 1.5, sleeps, softly],
            zero,
            best,
            shortest: (ends - zero) / best,
            longest: (lengths[4].at - zero) / best,
            fastest: -speeds.first()?.at / best,
            stretched: 2.0 * knots(&muscle.rest).get(1)?.value / gain,
            drawn: speeds.last()?.value,
        };
        numbers.is_sound().then_some(numbers)
    }
}
