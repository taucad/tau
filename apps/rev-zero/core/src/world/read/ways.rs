//! Joints of no kind: USD says for each of their six ways whether it is held, limited or free, and what drives it.
//! Nothing here decides: each free way becomes a joint that turns or slides, one after the other, and those have their meaning in
//! `specs/physics/Meaning.lean` (`chain_means`).

use openusd::usd::Prim;

use super::{Reader, Written, WrittenKind, names};
use crate::engine::EngineError;
use crate::world::pose::{Vector, cross, dot, less, times};
use crate::world::{Drive, FAR, Joint, Motion};

/// A way that is not held.
#[derive(Clone, Copy)]
pub(super) struct Way {
    /// Three that shift and then three that turn, about X, Y and Z of the first side.
    pub index: usize,
    pub limits: Option<[f64; 2]>,
    pub drive: Option<Drive>,
}

impl Way {
    fn turns(&self) -> bool {
        self.index >= 3
    }
}

impl Reader<'_> {
    /// What a joint of no kind is, and its free ways. Where it is a ball, a weld or a joint of one way, it is called that.
    pub(super) fn ways(&mut self, prim: &Prim) -> Result<(WrittenKind, Vec<Way>), EngineError> {
        let units = [(self.units.metre, self.units.kilogram * self.units.metre), (1_f64.to_radians(), self.units.kilogram * self.units.metre.powi(2))];
        let mut free = Vec::new();
        for (index, way) in names::WAYS.iter().enumerate() {
            let (unit, push) = units[index / 3];
            let limits = [self.file.number(prim, way.limits[0])?, self.file.number(prim, way.limits[1])?];
            let range = [limits[0].unwrap_or(-FAR), limits[1].unwrap_or(FAR)];
            let drive = self.drive(prim, &way.drive, unit, push)?;
            if range[0] >= range[1] {
                if drive.is_some() {
                    self.warn(prim.path(), format!("{} is held, so its drive does nothing", way.name));
                }
                continue;
            }
            free.push(Way { index, limits: (limits != [None, None]).then(|| range.map(|limit| if limit.abs() < FAR { limit * unit } else { limit })), drive });
        }
        if names::FAR_LIMITS.iter().any(|name| matches!(self.file.number(prim, name), Ok(Some(_)))) {
            self.warn(prim.path(), "its limit on the distance is not read; use a joint of the kind PhysicsDistanceJoint");
        }
        let is_bare = free.iter().all(|way| way.limits.is_none() && way.drive.is_none());
        Ok(match &free[..] {
            [] => (WrittenKind::Holds, free),
            [way] => (if way.turns() { WrittenKind::Turns } else { WrittenKind::Slides }, free),
            // Three turns one after the other have a place where two of them are the same, and a ball has none.
            [x, _, z] if is_bare && (x.index, z.index) == (3, 5) => (WrittenKind::Ball, Vec::new()),
            _ => (WrittenKind::Ways, free),
        })
    }
}

impl Written {
    /// A joint for each free way, from what carries the body to the body. `first` is the place in the world of the first.
    pub(super) fn chain(&self, carrier: Option<usize>, body: usize, is_reversed: bool, first: usize) -> Vec<Joint> {
        let axes = self.sides.map(|side| [side.axis, side.across, cross(side.axis, side.across)]);
        let [from, to] = axes;
        let ours = &self.sides[self.ours];
        // What the file gives of both sides says how far they are from each other. Else they are the same.
        let is_turned = self.sides.iter().all(|side| side.has_turn);
        let is_shifted = self.sides.iter().all(|side| side.has_place);
        let base = if is_turned { from } else { axes[self.ours] };
        let gap = if is_shifted { less(self.sides[1].at, self.sides[0].at) } else { [0.0; 3] };
        // The turn of the second side in the first is one about X, then one about the new Y, then one about the new Z.
        let cell = |row: usize, column: usize| if is_turned { dot(from[row], to[column]) } else { f64::from(u8::from(row == column)) };
        let turns = [(-cell(1, 2)).atan2(cell(2, 2)), cell(0, 2).clamp(-1.0, 1.0).asin(), (-cell(0, 1)).atan2(cell(0, 0))];
        let (sin, cos) = turns[0].sin_cos();
        let second: Vector = std::array::from_fn(|i| cos * base[1][i] + sin * base[2][i]);
        let third = if is_turned { to[2] } else { base[2] };
        let about = [base[0], second, third];
        let mut ways: Vec<&Way> = self.ways.iter().collect();
        if is_reversed {
            ways.reverse();
        }
        let joint = |(index, way): (usize, &Way)| {
            let own = way.index % 3;
            let (motion, axis, position) = if way.turns() {
                (Motion::Turn { limits: way.limits }, about[own], turns[own])
            } else {
                (Motion::Slide { limits: way.limits }, base[own], dot(gap, base[own]))
            };
            Joint {
                name: format!("{}.{}", self.prim.path(), names::WAYS[way.index].name),
                carrier,
                body,
                after: index.checked_sub(1).map(|before| first + before),
                motion,
                at: if is_shifted { self.sides[1].at } else { ours.at },
                axis: if is_reversed { times(axis, -1.0) } else { axis },
                position,
                drive: way.drive,
                friction: 0.0,
            }
        };
        ways.into_iter().enumerate().map(joint).collect()
    }
}
