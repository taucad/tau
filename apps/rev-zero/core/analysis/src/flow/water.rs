//! Which cubes hold water, which hold air, and which the surface between them. Proved with Kani.

/// What a cube holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Holds {
    Air,
    /// The surface runs through it. Between air and water there is always one of these.
    Skin,
    Water,
    Solid,
}

/// What becomes of a cube that the surface of water runs through.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Turn {
    Stays,
    Fills,
    Dries,
}

/// `full` is how full it is, and the others whether air or water is beside it. A little past full and empty, so that it does
/// not go back and forth. One that lost its air or its water turns sooner, because it is no longer at the surface.
pub fn turn(full: f32, air: bool, water: bool) -> Turn {
    if full > 1.01 || !air && full > 0.9 {
        Turn::Fills
    } else if full < -0.01 || !water && full < 0.1 {
        Turn::Dries
    } else {
        Turn::Stays
    }
}

/// What a cube holds next, from its own turn and whether a cube beside it fills or, none beside that one filling, dries.
pub fn becomes(holds: Holds, turn: Turn, fills_beside: bool, dries_beside: bool) -> Holds {
    match (holds, turn) {
        (Holds::Skin, Turn::Fills) => Holds::Water,
        (Holds::Skin, Turn::Dries) if !fills_beside => Holds::Air,
        (Holds::Air, _) if fills_beside => Holds::Skin,
        (Holds::Water, _) if dries_beside => Holds::Skin,
        _ => holds,
    }
}
