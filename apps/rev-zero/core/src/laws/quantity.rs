//! What a number counts.

/// Powers of length, mass, time, temperature, current and angle. A count or a ratio has none. The angle is one of them, so
/// that a twist is not taken for an energy.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Dim {
    pub length: i8,
    pub mass: i8,
    pub time: i8,
    pub warmth: i8,
    pub current: i8,
    pub angle: i8,
}

const NONE: Dim = Dim { length: 0, mass: 0, time: 0, warmth: 0, current: 0, angle: 0 };

impl Dim {
    pub const NONE: Self = NONE;
    pub const LENGTH: Self = Self { length: 1, ..NONE };
    pub const MASS: Self = Self { mass: 1, ..NONE };
    pub const TIME: Self = Self { time: 1, ..NONE };
    pub const WARMTH: Self = Self { warmth: 1, ..NONE };
    pub const CURRENT: Self = Self { current: 1, ..NONE };
    pub const ANGLE: Self = Self { angle: 1, ..NONE };
    pub const ENERGY: Self = Self { length: 2, mass: 1, time: -2, ..NONE };

    /// What a product counts. `None` when a power gets too large to write, which nothing real does.
    pub fn times(self, other: Self) -> Option<Self> {
        Some(Self {
            length: self.length.checked_add(other.length)?,
            mass: self.mass.checked_add(other.mass)?,
            time: self.time.checked_add(other.time)?,
            warmth: self.warmth.checked_add(other.warmth)?,
            current: self.current.checked_add(other.current)?,
            angle: self.angle.checked_add(other.angle)?,
        })
    }

    /// What a quotient counts.
    pub fn over(self, other: Self) -> Option<Self> {
        Some(Self {
            length: self.length.checked_sub(other.length)?,
            mass: self.mass.checked_sub(other.mass)?,
            time: self.time.checked_sub(other.time)?,
            warmth: self.warmth.checked_sub(other.warmth)?,
            current: self.current.checked_sub(other.current)?,
            angle: self.angle.checked_sub(other.angle)?,
        })
    }

    /// What the effort of a measure counts: the effort times the measure is an energy.
    pub fn effort(self) -> Option<Self> {
        Self::ENERGY.over(self)
    }
}
