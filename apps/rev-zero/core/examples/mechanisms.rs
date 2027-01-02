//! Mechanisms of every kind, moved by the app's own solver, and each held against what is known of it: in how many ways it can
//! move, where a part is by a formula, where it stops. Beside that one thing is asked of all of them, at every place they are
//! tried in: that no joint came apart. It is measured here anew, from where the bodies are and the joints alone.
//!
//! `cargo run --release --example mechanisms`, or with the names of some. It ends with an error when one is wrong.

// The app's own source, as it has it.
#![allow(dead_code)]
#[path = "../src/mechanism.rs"]
mod mechanism;
#[path = "../src/protocol"]
mod protocol {
    pub mod linkage;
}

use mechanism::{Follows, Going, Joint, Kind, Mechanism, Move, Posed, Stop, Vector};
use std::f64::consts::SQRT_2;

const X: Vector = [1.0, 0.0, 0.0];
const Y: Vector = [0.0, 1.0, 0.0];
const Z: Vector = [0.0, 0.0, 1.0];
/// What counts as the same, in millimetres and degrees.
const SAME: f64 = 1e-5;

#[derive(Default)]
struct Build {
    joints: Vec<Joint>,
    held: Vec<usize>,
    within: Vec<(usize, usize)>,
}

impl Build {
    fn joint(&mut self, kind: Kind, from: usize, to: usize, at: Vector, axis: Vector) -> usize {
        let long = axis.iter().map(|v| v * v).sum::<f64>().sqrt();
        let order = self.joints.len() as u32;
        self.joints.push(Joint { kind, from, to, at, axis: axis.map(|v| v / long), limits: None, follows: None, heads: None, order });
        self.joints.len() - 1
    }
    fn turn(&mut self, from: usize, to: usize, at: Vector, axis: Vector) -> usize {
        self.joint(Kind::Turns, from, to, at, axis)
    }
    fn slide(&mut self, from: usize, to: usize, at: Vector, axis: Vector) -> usize {
        self.joint(Kind::Slides, from, to, at, axis)
    }
    fn hold(&mut self, from: usize, to: usize, at: Vector) -> usize {
        self.joint(Kind::Holds, from, to, at, X)
    }
    fn ball(&mut self, from: usize, to: usize, at: Vector) -> usize {
        self.joint(Kind::Ball, from, to, at, X)
    }
    fn limits(&mut self, joint: usize, least: f64, most: f64) {
        self.joints[joint].limits = Some((least, most));
    }
    fn follows(&mut self, joint: usize, by: usize, ratio: f64) {
        self.joints[joint].follows = Some(Follows { joint: by, ratio, from: 0.0 });
    }
    fn done(self) -> Mechanism {
        let count = self.joints.iter().flat_map(|joint| [joint.from, joint.to]).max().unwrap_or(0) + 1;
        let mut within = vec![0; count];
        self.within.iter().for_each(|(body, by)| within[*body] = *by);
        Mechanism::new(self.joints, &self.held, &within)
    }
}

struct Asked<'a> {
    name: &'a str,
    wrong: Vec<String>,
    places: usize,
    worst: f64,
    /// How far a joint may come apart.
    play: f64,
}

impl Asked<'_> {
    fn same(&mut self, what: &str, is: f64, should: f64) {
        if (is - should).abs() > SAME {
            self.wrong.push(format!("{what} is {is:.6}, and should be {should:.6}"));
        }
    }
    fn is(&mut self, what: &str, holds: bool) {
        if !holds {
            self.wrong.push(what.to_owned());
        }
    }
    fn sets(&mut self, of: &Mechanism, should: &[usize]) {
        let sets: Vec<usize> = (0..of.joints.len()).filter(|joint| of.is_set(*joint)).collect();
        if sets != should {
            self.wrong.push(format!("the joints that can be set are {sets:?}, and should be {should:?}"));
        }
    }
    /// Sets joints and measures every joint there is.
    fn at(&mut self, of: &Mechanism, set: &[(usize, f64)]) -> Posed {
        let mut to = vec![0.0; of.joints.len()];
        set.iter().for_each(|(joint, at)| to[*joint] = *at);
        let posed = of.pose(&to);
        self.places += 1;
        for (index, joint) in of.joints.iter().enumerate() {
            let off = off(joint, &posed.moves);
            self.worst = self.worst.max(off);
            if off > self.play {
                self.wrong.push(format!("joint {index} came apart by {off:.4} mm with {set:?}"));
            }
        }
        for (joint, at) in set {
            if posed.stopped.is_empty() && posed.positions[*joint].is_none_or(|is| (is - at).abs() > SAME) {
                self.wrong.push(format!("joint {joint} was set to {at} and is at {:?}", posed.positions[*joint]));
            }
        }
        posed
    }
    fn goes(&mut self, of: &Mechanism, set: &[(usize, f64)]) -> Posed {
        let posed = self.at(of, set);
        if !posed.stopped.is_empty() {
            self.wrong.push(format!("it stopped before {set:?}: {:?}", posed.stopped));
        }
        posed
    }
}

/// How far a joint is from holding, where the bodies are: a point of it on either side, and points 100 mm along what has to
/// stay in line.
fn off(joint: &Joint, moves: &[Move]) -> f64 {
    let far = |a: Vector, b: Vector| (0..3).map(|i| (a[i] - b[i]).powi(2)).sum::<f64>().sqrt();
    let along = |v: Vector, by: f64| [0, 1, 2].map(|i| joint.at[i] + v[i] * by);
    let [one, other] = [&moves[joint.from], &moves[joint.to]];
    let same = |p: Vector| far(one.apply(p), other.apply(p));
    match joint.kind {
        Kind::Ball => same(joint.at),
        Kind::Turns => same(joint.at).max(same(along(joint.axis, 100.0))),
        Kind::Holds => [X, Y, Z].into_iter().map(|way| same(along(way, 100.0))).fold(same(joint.at), f64::max),
        Kind::Slides => {
            // The same turn, and nothing but the way along.
            let (at, there) = (one.apply(joint.at), other.apply(joint.at));
            let by: Vector = [0, 1, 2].map(|i| there[i] - at[i]);
            let axis = one.turned(joint.axis);
            let gone: f64 = (0..3).map(|i| by[i] * axis[i]).sum();
            let aside = far(by, axis.map(|v| v * gone));
            let turned = [X, Y, Z].into_iter().map(|way| 100.0 * far(one.turned(way), other.turned(way))).fold(0.0, f64::max);
            aside.max(turned)
        }
    }
}

fn steps(from: f64, to: f64, count: usize) -> impl Iterator<Item = f64> {
    (0..=count).map(move |i| from + (to - from) * i as f64 / count as f64)
}

/// Base, fixed leaf, moving leaf, lid and so on: hinges as parts of their own, each held to the base and to the lid.
fn lid(hinges: usize, has_own: bool) -> (Mechanism, Vec<usize>, usize) {
    let mut it = Build::default();
    let axis = [0.0, 1.0, 0.0];
    let lid = 1;
    let mut pins = Vec::new();
    for hinge in 0..hinges {
        let (fixed, moving) = (2 + 2 * hinge, 3 + 2 * hinge);
        let at = [10.0, 100.0 * hinge as f64, 50.0];
        let pin = it.turn(fixed, moving, at, axis);
        it.limits(pin, 0.0, 180.0);
        it.joints[pin].order += 100;
        pins.push(pin);
        it.hold(0, fixed, at);
        it.hold(moving, lid, at);
    }
    if has_own {
        let own = it.turn(0, lid, [10.0, 50.0, 50.0], axis);
        it.limits(own, 0.0, 75.0);
        pins.insert(0, own);
    }
    (it.done(), pins, lid)
}

fn main() {
    let only: Vec<String> = std::env::args().skip(1).collect();
    let mut all: Vec<(&str, fn(&mut Asked))> = Vec::new();

    all.push(("one hinge", |it| {
        let (m, pins, lid) = lid(1, false);
        it.sets(&m, &[pins[0]]);
        let p = it.goes(&m, &[(pins[0], 90.0)]);
        // X of the lid goes to -Z about Y.
        let at = p.moves[lid].apply([60.0, 0.0, 50.0]);
        it.same("the edge's height", at[2], 0.0);
    }));
    all.push(("a lid on two hinges", |it| {
        let (m, pins, lid) = lid(2, false);
        it.sets(&m, &[pins[0]]);
        for angle in steps(0.0, 180.0, 12) {
            let p = it.goes(&m, &[(pins[0], angle)]);
            it.same("the other pin", p.positions[pins[1]].unwrap_or(f64::NAN), angle);
            it.same("the edge", p.moves[lid].apply([60.0, 0.0, 50.0])[0], 10.0 + 50.0 * angle.to_radians().cos());
        }
        it.is("its range is that of the pins", m.range(pins[0]) == Some((0.0, 180.0)));
    }));
    all.push(("a lid on five hinges with a joint of its own", |it| {
        let (m, pins, _) = lid(5, true);
        it.sets(&m, &[pins[0]]);
        for angle in steps(0.0, 75.0, 5) {
            let p = it.goes(&m, &[(pins[0], angle)]);
            for pin in &pins[1..] {
                it.same("a pin", p.positions[*pin].unwrap_or(f64::NAN), angle);
            }
        }
    }));
    all.push(("hinges that are a hair out of line", |it| {
        // As drawn by hand: a few hundredths of a millimetre, and a hundredth of a degree.
        let mut b = Build::default();
        let own = b.turn(0, 1, [0.0; 3], Y);
        b.turn(0, 1, [0.01, -200.0, 0.02], Y);
        b.turn(0, 1, [-0.02, 200.0, 0.01], [0.000_17, 1.0, 0.0]);
        let m = b.done();
        it.sets(&m, &[own]);
        it.play = 0.2;
        for angle in steps(0.0, 180.0, 6) {
            it.goes(&m, &[(own, angle)]);
        }
    }));
    all.push(("hinges that are not in line", |it| {
        // Two pins side by side hold a door shut.
        let mut b = Build::default();
        let one = b.turn(0, 1, [0.0; 3], Z);
        b.turn(0, 1, [4.0, 0.0, 200.0], Z);
        let m = b.done();
        it.sets(&m, &[]);
        let p = it.at(&m, &[(one, 0.0)]);
        it.same("the door", p.moves[1].apply([100.0, 0.0, 0.0])[0], 100.0);
    }));
    all.push(("four bars", |it| {
        // Crank 20, coupler 60, rocker 40, ground 60, drawn with the crank upright.
        let mut b = Build::default();
        let (a, d) = ([0.0, 0.0, 0.0], [60.0, 0.0, 0.0]);
        let end = [0.0, 20.0, 0.0];
        let meet = |p: Vector| {
            let (dx, dy) = (d[0] - p[0], d[1] - p[1]);
            let far = dx.hypot(dy);
            let along = (60.0 * 60.0 - 40.0 * 40.0 + far * far) / (2.0 * far);
            let high = (60.0_f64 * 60.0 - along * along).sqrt();
            [p[0] + (along * dx - high * dy) / far, p[1] + (along * dy + high * dx) / far, 0.0]
        };
        let c = meet(end);
        let crank = b.turn(0, 1, a, Z);
        b.turn(1, 2, end, Z);
        b.turn(0, 3, d, Z);
        b.turn(2, 3, c, Z);
        let m = b.done();
        it.sets(&m, &[crank]);
        for angle in steps(-360.0, 360.0, 48) {
            let p = it.goes(&m, &[(crank, angle)]);
            let turn = (90.0 + angle).to_radians();
            let should = meet([20.0 * turn.cos(), 20.0 * turn.sin(), 0.0]);
            let is = p.moves[3].apply(c);
            it.same("the rocker across", is[0], should[0]);
            it.same("the rocker up", is[1], should[1]);
        }
        it.is("the crank goes round", m.range(crank) == Some((-180.0, 180.0)));
    }));
    all.push(("four bars driven by the rocker", |it| {
        // The same, where the rocker is what can be set: it stops at its dead points.
        let mut b = Build::default();
        let c: Vector = [60.0 - 40.0 * 0.084_52, 39.857, 0.0];
        let c: Vector = { let far = ((c[0] - 60.0).powi(2) + c[1] * c[1]).sqrt(); [60.0 + (c[0] - 60.0) * 40.0 / far, c[1] * 40.0 / far, 0.0] };
        // The crank's end, 20 from the origin and 60 from there.
        let far = c[0].hypot(c[1]);
        let along = (400.0 - 3600.0 + far * far) / (2.0 * far);
        let high = (400.0 - along * along).sqrt();
        let end = [(along * c[0] - high * c[1]) / far, (along * c[1] + high * c[0]) / far, 0.0];
        let rocker = b.turn(0, 3, [60.0, 0.0, 0.0], Z);
        b.turn(0, 1, [0.0; 3], Z);
        b.turn(1, 2, end, Z);
        b.turn(2, 3, c, Z);
        let m = b.done();
        it.sets(&m, &[rocker]);
        let (least, most) = m.range(rocker).unwrap_or_default();
        // The law of cosines at 60 + 20 and at 60 - 20 from the origin.
        let angle = |reach: f64| 180.0 - ((3600.0 + 1600.0 - reach * reach) / 4800.0).clamp(-1.0, 1.0).acos().to_degrees();
        let now = c[1].atan2(c[0] - 60.0).to_degrees();
        it.is(&format!("it stops at {least} and {most}, where the bars are in line ({} and {})", angle(80.0) - now, angle(40.0) - now),
            (least - (angle(80.0) - now)).abs() < 0.05 && (most - (angle(40.0) - now)).abs() < 0.05);
        // At its end the bars lean on each other, and the pins take up their play.
        it.play = 0.2;
        let p = it.at(&m, &[(rocker, 170.0)]);
        it.is("it says that it stopped", p.stopped == [(0, Stop::Reach)]);
    }));
    all.push(("a piston on its crank", |it| {
        let mut b = Build::default();
        let crank = b.turn(0, 1, [0.0; 3], Z);
        b.turn(1, 2, [30.0, 0.0, 0.0], Z);
        b.turn(2, 3, [130.0, 0.0, 0.0], Z);
        let bore = b.slide(0, 3, [130.0, 0.0, 0.0], X);
        let m = b.done();
        it.sets(&m, &[crank]);
        for angle in steps(0.0, 720.0, 32) {
            // It is drawn at its dead point, where the piston does not move at all.
            let p = it.goes(&m, &[(crank, angle)]);
            let a = angle.to_radians();
            let should = 30.0 * a.cos() + (10_000.0 - (30.0 * a.sin()).powi(2)).sqrt() - 130.0;
            it.same("the piston", p.positions[bore].unwrap_or(f64::NAN), should);
        }
        // What a finger on a part feels: the crank turns about its own pin, and the piston slides at the speed of the formula.
        let set = [(crank, 60.0)];
        let p = it.goes(&m, &set);
        let mut to = vec![0.0; m.joints.len()];
        to[crank] = 60.0;
        let near = |a: Vector, b: Vector| (0..3).all(|i| (a[i] - b[i]).abs() < 0.02);
        it.is("the crank turns under a finger", matches!(m.going(&p, &to, crank, 1), Some(Going::Turns { at, axis, ratio }) if near(at, [0.0; 3]) && near(axis, Z) && (ratio - 1.0).abs() < 1e-4));
        let a = 60_f64.to_radians();
        let speed = (30.0 * a.sin() + 900.0 * a.sin() * a.cos() / (10_000.0 - (30.0 * a.sin()).powi(2)).sqrt()).to_radians();
        it.is("the piston slides under a finger", matches!(m.going(&p, &to, crank, 3), Some(Going::Slides { axis, ratio }) if near(axis, [-1.0, 0.0, 0.0]) && (ratio - speed).abs() < 1e-3));
        // The rod turns about the point where its two ends would meet their ways: above the piston, on the line of the crank.
        let wrist = p.moves[3].apply([130.0, 0.0, 0.0])[0];
        it.is("the rod turns about its momentary pole", matches!(m.going(&p, &to, crank, 2), Some(Going::Turns { at, .. }) if near([at[0], at[1], 0.0].map(|v| v / 10.0), [wrist / 10.0, wrist * a.tan() / 10.0, 0.0])));
    }));
    all.push(("a scissor lift of four storeys", |it| {
        // Arms of 100 that cross in the middle. Drawn at 20 degrees.
        let mut b = Build::default();
        let (w, h) = (100.0 * 20_f64.to_radians().cos(), 100.0 * 20_f64.to_radians().sin());
        let storeys = 4;
        let raise = b.turn(0, 1, [0.0; 3], [0.0, -1.0, 0.0]);
        // The foot of the other arm slides on the ground, by a shoe.
        let shoe = 2 * storeys + 1;
        b.slide(0, shoe, [w, 0.0, 0.0], X);
        b.turn(shoe, 2, [w, 0.0, 0.0], Y);
        for storey in 0..storeys {
            let z = h * storey as f64;
            let (one, other) = (1 + 2 * storey, 2 + 2 * storey);
            b.turn(one, other, [w / 2.0, 0.0, z + h / 2.0], Y);
            if storey + 1 < storeys {
                // What goes up to the right carries the one that goes up to the left.
                b.turn(one, other + 2, [w, 0.0, z + h], Y);
                b.turn(other, one + 2, [0.0, 0.0, z + h], Y);
            }
        }
        let m = b.done();
        it.sets(&m, &[raise]);
        for angle in steps(-15.0, 60.0, 10) {
            let p = it.goes(&m, &[(raise, angle)]);
            let top = p.moves[2 * storeys - 1].apply([w, 0.0, h * storeys as f64]);
            it.same("its height", top[2], 400.0 * (20.0 + angle).to_radians().sin());
            it.same("its width", top[0], 100.0 * (20.0 + angle).to_radians().cos());
        }
    }));
    all.push(("a parallelogram drawn flat", |it| {
        // Everything in one line, where it could fold into a kite as well.
        let mut b = Build::default();
        let one = b.turn(0, 1, [0.0; 3], Z);
        b.turn(1, 2, [40.0, 0.0, 0.0], Z);
        b.turn(0, 3, [100.0, 0.0, 0.0], Z);
        b.turn(2, 3, [140.0, 0.0, 0.0], Z);
        let m = b.done();
        it.sets(&m, &[one]);
        it.goes(&m, &[(one, 30.0)]);
        it.goes(&m, &[(one, -70.0)]);
    }));
    all.push(("the same, where the file says how it opens", |it| {
        for (turned, ratio) in [(30.0, 1.0), (-70.0, 1.0), (65.0, 1.0)] {
            let mut b = Build::default();
            let one = b.turn(0, 1, [0.0; 3], Z);
            let two = b.turn(1, 2, [40.0, 0.0, 0.0], Z);
            let three = b.turn(0, 3, [100.0, 0.0, 0.0], Z);
            b.turn(2, 3, [140.0, 0.0, 0.0], Z);
            b.joints[two].heads = Some(Follows { joint: one, ratio: -ratio, from: 0.0 });
            b.joints[three].heads = Some(Follows { joint: one, ratio, from: 0.0 });
            let m = b.done();
            let p = it.goes(&m, &[(one, turned)]);
            it.same("how far the second rocker is", p.positions[three].unwrap_or(f64::NAN), turned);
            it.same("how the bar across lies", p.moves[2].turned(X)[1], 0.0);
        }
    }));
    all.push(("a scissor lift drawn flat on a base", |it| {
        // Everything lies in one line. The lower cross has nothing under it that says where it is, so that it follows is said.
        let (w, angles) = (180.0, [25.0, 8.0, 50.0]);
        for angle in angles {
            let mut b = Build::default();
            let raise = b.turn(0, 1, [0.0; 3], Z);
            let lower = b.turn(1, 2, [w / 2.0, 0.0, 0.0], Z);
            let right = b.turn(1, 3, [w, 0.0, 0.0], Z);
            let left = b.turn(2, 4, [0.0; 3], Z);
            b.turn(4, 3, [w / 2.0, 0.0, 0.0], Z);
            let top = b.turn(3, 5, [0.0; 3], Z);
            b.follows(lower, raise, -2.0);
            b.joints[right].heads = Some(Follows { joint: raise, ratio: -2.0, from: 0.0 });
            b.joints[left].heads = Some(Follows { joint: raise, ratio: 2.0, from: 0.0 });
            b.follows(top, raise, 1.0);
            [lower, right, left, top].into_iter().for_each(|joint| b.joints[joint].order += 100);
            let m = b.done();
            it.sets(&m, &[raise]);
            let p = it.goes(&m, &[(raise, angle)]);
            it.same("how high the platform is", p.moves[5].apply([0.0; 3])[1], 2.0 * w * angle.to_radians().sin());
            it.same("how the platform lies", p.moves[5].turned(X)[1], 0.0);
        }
    }));
    all.push(("a parallelogram", |it| {
        let mut b = Build::default();
        let one = b.turn(0, 1, [0.0; 3], Z);
        b.turn(1, 2, [0.0, 40.0, 0.0], Z);
        b.turn(0, 3, [100.0, 0.0, 0.0], Z);
        b.turn(2, 3, [100.0, 40.0, 0.0], Z);
        let m = b.done();
        for angle in steps(-85.0, 85.0, 8) {
            let p = it.goes(&m, &[(one, angle)]);
            it.same("the shelf stays level", p.moves[2].turned(X)[0], 1.0);
        }
    }));
    all.push(("a Sarrus lift", |it| {
        // Two pairs of plates with hinges square to each other. By counting it could not move at all, and it goes straight up.
        let mut b = Build::default();
        let up = 60.0 / SQRT_2;
        let first = b.turn(0, 1, [0.0; 3], Y);
        b.turn(1, 2, [-up, 0.0, up], Y);
        b.turn(2, 5, [0.0, 0.0, 2.0 * up], Y);
        b.turn(0, 3, [50.0, 50.0, 0.0], X);
        b.turn(3, 4, [50.0, 50.0 + up, up], X);
        b.turn(4, 5, [50.0, 50.0, 2.0 * up], X);
        let m = b.done();
        it.sets(&m, &[first]);
        for angle in steps(-40.0, 40.0, 8) {
            let p = it.goes(&m, &[(first, angle)]);
            let top = p.moves[5].apply([0.0, 0.0, 2.0 * up]);
            it.same("the top goes straight", top[0].hypot(top[1]), 0.0);
            it.same("its height", top[2], 120.0 * (45.0 + angle).to_radians().sin());
        }
    }));
    all.push(("a Bennett linkage", |it| {
        // Four pins at odd angles that move all the same: sides a and b, twists with a / sin(alpha) = b / sin(beta).
        let (a, b_) = (50.0_f64, 80.0_f64);
        let alpha = 30_f64.to_radians();
        let beta = (b_ / a * alpha.sin()).asin();
        let (sa, ca, sb, cb) = (alpha.sin(), alpha.cos(), beta.sin(), beta.cos());
        // Close it numerically by its known relation between neighbouring angles.
        let theta = 100_f64.to_radians();
        let half = (((beta + alpha) / 2.0).sin() / ((beta - alpha) / 2.0).sin()) / (theta / 2.0).tan();
        let phi = 2.0 * half.atan();
        // Denavit and Hartenberg: turn about Z by the angle, along X by the side, turn about X by the twist.
        let step = |m: Move, angle: f64, side: f64, s: f64, c: f64| {
            let (sin, cos) = angle.sin_cos();
            let own = Move { turn: [[cos, -sin * c, sin * s], [sin, cos * c, -cos * s], [0.0, s, c]], by: [side * cos, side * sin, 0.0] };
            m.after(&own)
        };
        let m0 = Move::NONE;
        let m1 = step(m0, theta, a, sa, ca);
        let m2 = step(m1, phi, b_, sb, cb);
        let m3 = step(m2, -theta, a, sa, ca);
        let m4 = step(m3, -phi, b_, sb, cb);
        it.is("the drawing is closed", (0..3).all(|i| m4.by[i].abs() < 1e-6));
        let mut b = Build::default();
        // Body 1 is between pins 0 and 1, and so on. The last is the ground.
        let pins = [m0, m1, m2, m3].map(|at| (at.by, at.turned(Z)));
        let first = b.turn(0, 1, pins[0].0, pins[0].1);
        b.turn(1, 2, pins[1].0, pins[1].1);
        b.turn(2, 3, pins[2].0, pins[2].1);
        b.turn(3, 0, pins[3].0, pins[3].1);
        let m = b.done();
        it.sets(&m, &[first]);
        for angle in steps(-50.0, 50.0, 10) {
            it.goes(&m, &[(first, angle)]);
        }
    }));
    all.push(("two universal joints", |it| {
        // In one plane and bent alike, they give the turn on evenly.
        let mut b = Build::default();
        let bend = 25_f64.to_radians();
        let middle = [bend.sin(), 0.0, bend.cos()];
        let far: Vector = middle.map(|v| v * 100.0);
        let input = b.turn(0, 1, [0.0; 3], Z);
        b.turn(1, 2, [0.0; 3], Y);
        b.turn(2, 3, [0.0; 3], [bend.cos(), 0.0, -bend.sin()]);
        b.turn(3, 4, far, [bend.cos(), 0.0, -bend.sin()]);
        b.turn(4, 5, far, Y);
        let output = b.turn(0, 5, far, Z);
        let m = b.done();
        it.sets(&m, &[input]);
        for angle in steps(0.0, 360.0, 24) {
            let p = it.goes(&m, &[(input, angle)]);
            let is = p.positions[output].unwrap_or(f64::NAN);
            it.same("the turn that comes out", (is - angle + 540.0).rem_euclid(360.0) - 180.0, 0.0);
        }
    }));
    all.push(("one carriage on two rails", |it| {
        let mut b = Build::default();
        let one = b.slide(0, 1, [0.0; 3], X);
        let other = b.slide(0, 2, [0.0, 80.0, 0.0], X);
        b.hold(1, 3, [0.0; 3]);
        b.hold(3, 2, [0.0, 80.0, 0.0]);
        b.limits(one, -10.0, 200.0);
        b.limits(other, 0.0, 150.0);
        let m = b.done();
        it.sets(&m, &[one]);
        it.is("the shorter rail counts", m.range(one) == Some((0.0, 150.0)) || m.range(one).is_some_and(|(a, b)| a.abs() < 0.002 && (b - 150.0).abs() < 0.002));
        let p = it.goes(&m, &[(one, 120.0)]);
        it.same("the other rail", p.positions[other].unwrap_or(f64::NAN), 120.0);
        let p = it.at(&m, &[(one, 190.0)]);
        it.is("it says which rail ends", p.stopped == [(0, Stop::AtEnd(other))]);
    }));
    all.push(("a drawer that pulls its middle slide along", |it| {
        let mut b = Build::default();
        let middle = b.slide(0, 1, [0.0; 3], X);
        let drawer = b.slide(1, 2, [0.0; 3], X);
        b.follows(drawer, middle, 1.0);
        let m = b.done();
        it.sets(&m, &[middle]);
        let p = it.goes(&m, &[(middle, 150.0)]);
        it.same("the drawer", p.moves[2].by[0], 300.0);
    }));
    all.push(("two screws under one table", |it| {
        // Both turn by one belt, and the table hangs on both nuts. 2 mm for each round.
        let mut b = Build::default();
        let one = b.turn(0, 1, [0.0; 3], Z);
        let other = b.turn(0, 2, [200.0, 0.0, 0.0], Z);
        b.follows(other, one, 1.0);
        let nut = b.slide(0, 3, [0.0; 3], Z);
        b.follows(nut, one, 2.0 / 360.0);
        let second = b.slide(0, 4, [200.0, 0.0, 0.0], Z);
        b.follows(second, other, 2.0 / 360.0);
        b.hold(3, 5, [0.0; 3]);
        b.hold(4, 5, [200.0, 0.0, 0.0]);
        let m = b.done();
        it.sets(&m, &[one]);
        let p = it.goes(&m, &[(one, 3600.0)]);
        it.same("the table", p.moves[5].by[2], 20.0);
    }));
    all.push(("two screws that turn unalike", |it| {
        let mut b = Build::default();
        let one = b.turn(0, 1, [0.0; 3], Z);
        let nut = b.slide(0, 2, [0.0; 3], Z);
        b.follows(nut, one, 0.01);
        let second = b.slide(0, 3, [200.0, 0.0, 0.0], Z);
        b.follows(second, one, 0.02);
        b.hold(2, 3, [0.0; 3]);
        let m = b.done();
        it.sets(&m, &[]);
        let p = it.at(&m, &[]);
        it.same("the table is stuck", p.moves[3].by[2], 0.0);
    }));
    all.push(("steering with a tie rod on balls", |it| {
        let mut b = Build::default();
        let left = b.turn(0, 1, [0.0; 3], Z);
        let right = b.turn(0, 2, [300.0, 0.0, 0.0], Z);
        b.ball(1, 3, [20.0, -60.0, 10.0]);
        b.ball(2, 3, [280.0, -60.0, 10.0]);
        let m = b.done();
        it.sets(&m, &[left]);
        it.is("the rod spins by itself", m.loops[0].idle == 1);
        for angle in steps(-30.0, 30.0, 6) {
            let p = it.goes(&m, &[(left, angle)]);
            let [a, c] = [p.moves[1].apply([20.0, -60.0, 10.0]), p.moves[2].apply([280.0, -60.0, 10.0])];
            it.same("the rod's length", (a[0] - c[0]).hypot(a[1] - c[1]), 260.0);
            it.is("both wheels go the same way", angle * p.positions[right].unwrap_or(0.0) >= 0.0);
        }
    }));
    all.push(("a shaft in two bearings with a motor and a pulley", |it| {
        // The ring of each bearing is a piece of its own. The belt turns a second shaft half as fast.
        let mut b = Build::default();
        let motor = b.turn(0, 1, [0.0; 3], X);
        b.hold(1, 2, [0.0; 3]);
        for (bearing, x) in [(0, 50.0), (1, 150.0)] {
            let (outer, inner) = (3 + 2 * bearing, 4 + 2 * bearing);
            b.hold(0, outer, [x, 0.0, 0.0]);
            let turn = b.turn(outer, inner, [x, 0.0, 0.0], X);
            b.joints[turn].order += 100;
            b.hold(2, inner, [x, 0.0, 0.0]);
        }
        let second = b.turn(0, 7, [0.0, 80.0, 0.0], X);
        b.follows(second, motor, 0.5);
        let m = b.done();
        it.sets(&m, &[motor]);
        let p = it.goes(&m, &[(motor, 1000.0)]);
        it.same("the second shaft", p.positions[second].unwrap_or(f64::NAN), 500.0);
    }));
    all.push(("a hexapod", |it| {
        // Six legs that each slide, between balls. All six can be set.
        let mut b = Build::default();
        let mut legs = Vec::new();
        for leg in 0..6 {
            let low = (60.0 * leg as f64 + if leg % 2 == 0 { -12.0 } else { 12.0 }).to_radians();
            let high = (60.0 * leg as f64 + if leg % 2 == 0 { 18.0 } else { -18.0 }).to_radians();
            let foot = [100.0 * low.cos(), 100.0 * low.sin(), 0.0];
            let head = [60.0 * high.cos(), 60.0 * high.sin(), 120.0];
            let way: Vector = [0, 1, 2].map(|i| head[i] - foot[i]);
            let (tube, rod) = (2 + 2 * leg, 3 + 2 * leg);
            b.ball(0, tube, foot);
            legs.push(b.slide(tube, rod, foot, way));
            b.ball(rod, 1, head);
        }
        let m = b.done();
        it.sets(&m, &legs);
        let long = (0..3).map(|i| m.joints[1].axis[i].powi(2)).sum::<f64>().sqrt();
        it.same("an axis", long, 1.0);
        let all: Vec<(usize, f64)> = legs.iter().map(|leg| (*leg, 20.0)).collect();
        let p = it.goes(&m, &all);
        it.same("it goes straight up", p.moves[1].by[0].hypot(p.moves[1].by[1]), 0.0);
        it.is("it rises", p.moves[1].by[2] > 20.0);
        it.goes(&m, &[(legs[0], 15.0), (legs[3], -10.0), (legs[4], 5.0)]);
    }));
    all.push(("a straight line of Peaucellier", |it| {
        // Seven bars, and the last point goes along a line.
        let mut b = Build::default();
        let (long, short, arm) = (100.0_f64, 40.0_f64, 50.0_f64);
        // The ground's pins: O at the origin and Q at the arm's length beside it. P starts at twice the arm.
        let p: [f64; 2] = [2.0 * arm * 0.95, 0.0];
        let p = { let y = (arm * arm - (p[0] - arm).powi(2)).sqrt(); [p[0], y] };
        let far = p[0].hypot(p[1]);
        let way = [p[0] / far, p[1] / far];
        let middle = (long * long - short * short + far * far) / (2.0 * far);
        let high = (long * long - middle * middle).sqrt();
        let [one, other] = [1.0, -1.0].map(|side| [way[0] * middle - side * way[1] * high, way[1] * middle + side * way[0] * high, 0.0]);
        let end = [way[0] * (2.0 * middle - far), way[1] * (2.0 * middle - far), 0.0];
        let p = [p[0], p[1], 0.0];
        let crank = b.turn(0, 1, [arm, 0.0, 0.0], Z);
        b.turn(0, 2, [0.0; 3], Z);
        b.turn(0, 3, [0.0; 3], Z);
        b.turn(1, 4, p, Z);
        b.turn(1, 5, p, Z);
        b.turn(2, 4, one, Z);
        b.turn(3, 5, other, Z);
        b.turn(2, 6, one, Z);
        b.turn(3, 7, other, Z);
        b.turn(6, 7, end, Z);
        let m = b.done();
        it.sets(&m, &[crank]);
        for angle in steps(-60.0, 50.0, 11) {
            let posed = it.goes(&m, &[(crank, angle)]);
            it.same("the end keeps to its line", posed.moves[6].apply(end)[0], (long * long - short * short) / (2.0 * arm));
        }
    }));
    all.push(("a toggle clamp", |it| {
        // The handle folds past the line where it locks, and a stop on a pin in the middle holds it there.
        let mut b = Build::default();
        let handle = b.turn(0, 1, [0.0; 3], Z);
        let knee = b.turn(1, 2, [0.0, 50.0, 0.0], Z);
        b.turn(2, 3, [0.0, 100.0, 0.0], Z);
        b.turn(0, 3, [60.0, 60.0, 0.0], Z);
        b.limits(knee, -170.0, 8.0);
        let m = b.done();
        it.sets(&m, &[handle]);
        it.goes(&m, &[(handle, 30.0)]);
        let (least, most) = m.range(handle).unwrap_or_default();
        it.is(&format!("it goes from {least} to {most}"), least > -180.0 && most < 180.0 && least < 0.0 && most > 30.0);
    }));
    all.push(("bars that are welded in a circle", |it| {
        let mut b = Build::default();
        b.turn(0, 1, [0.0; 3], Z);
        b.turn(1, 2, [0.0, 20.0, 0.0], Z);
        b.turn(0, 3, [60.0, 0.0, 0.0], Z);
        b.hold(2, 3, [56.0, 40.0, 0.0]);
        let m = b.done();
        it.sets(&m, &[]);
        it.goes(&m, &[]);
    }));
    all.push(("a caster", |it| {
        let mut b = Build::default();
        let swivel = b.turn(0, 1, [0.0; 3], Z);
        let wheel = b.turn(1, 2, [20.0, 0.0, -50.0], Y);
        let m = b.done();
        it.sets(&m, &[swivel, wheel]);
        let p = it.goes(&m, &[(swivel, 90.0), (wheel, 720.0)]);
        it.same("the wheel trails", p.moves[2].apply([20.0, 0.0, -50.0])[1], 20.0);
    }));
    all.push(("a door with a wicket and a lock in it", |it| {
        // Loops inside what another loop moves, and nothing between them.
        let mut b = Build::default();
        let door = b.turn(0, 1, [0.0; 3], Z);
        b.turn(0, 1, [0.0, 0.0, 200.0], Z);
        let wicket = b.turn(1, 2, [20.0, 0.0, 50.0], Z);
        b.turn(1, 2, [20.0, 0.0, 150.0], Z);
        let bolt = b.slide(2, 3, [60.0, 0.0, 100.0], X);
        b.within.push((4, 2));
        b.hold(3, 5, [60.0, 0.0, 100.0]);
        let m = b.done();
        it.sets(&m, &[door, wicket, bolt]);
        it.is("there are two loops", m.loops.len() == 2);
        let p = it.goes(&m, &[(door, 90.0), (wicket, -90.0), (bolt, 15.0)]);
        it.is("what is drawn inside the wicket goes with it", p.moves[4] == p.moves[2]);
        it.same("the bolt", p.moves[5].apply([60.0, 0.0, 100.0])[0], 55.0);
    }));
    all.push(("two doors that share a post", |it| {
        // The post is no body of either loop that moves, so each door has a slider.
        let mut b = Build::default();
        b.held = vec![1, 2];
        let one = b.turn(1, 3, [0.0; 3], Z);
        b.turn(2, 3, [0.0, 0.0, 100.0], Z);
        let other = b.turn(1, 4, [5.0, 0.0, 0.0], Z);
        b.turn(2, 4, [5.0, 0.0, 100.0], Z);
        let m = b.done();
        it.sets(&m, &[one, other]);
        it.goes(&m, &[(one, 50.0), (other, -50.0)]);
    }));
    all.push(("five bars with two cranks", |it| {
        let mut b = Build::default();
        let one = b.turn(0, 1, [0.0; 3], Z);
        let two = b.turn(0, 2, [80.0, 0.0, 0.0], Z);
        b.turn(1, 3, [-20.0, 40.0, 0.0], Z);
        b.turn(2, 4, [100.0, 40.0, 0.0], Z);
        b.turn(3, 4, [40.0, 100.0, 0.0], Z);
        let m = b.done();
        it.sets(&m, &[one, two]);
        for angle in steps(-20.0, 20.0, 4) {
            it.goes(&m, &[(one, angle), (two, -0.5 * angle)]);
        }
    }));

    let (mut count, mut failed, mut places) = (0, 0, 0);
    for (name, run) in all {
        if !only.is_empty() && !only.iter().any(|one| name.contains(one.as_str())) {
            continue;
        }
        let start = std::time::Instant::now();
        let mut it = Asked { name, wrong: Vec::new(), places: 0, worst: 0.0, play: 1e-5 };
        run(&mut it);
        count += 1;
        places += it.places;
        println!("{} {}: {} places, joints hold to {:.1e} mm, {:.1} ms", if it.wrong.is_empty() { "ok" } else { "WRONG" }, it.name, it.places, it.worst, start.elapsed().as_secs_f64() * 1e3);
        for wrong in it.wrong.iter().take(6) {
            println!("   {wrong}");
        }
        failed += usize::from(!it.wrong.is_empty());
    }
    println!("{count} mechanisms in {places} places, {failed} wrong");
    if failed > 0 || count == 0 {
        std::process::exit(1);
    }
}
