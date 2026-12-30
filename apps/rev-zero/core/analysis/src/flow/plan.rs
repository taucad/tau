//! Which flows this engine takes on, on how fine a grid, and what may be said of the answer. Proved with Kani.

/// How many cubes lie across the part, at least and at most.
pub const FEWEST: u32 = 8;
pub const MOST: u32 = 256;
/// Below this the shape itself is too coarse, however slow the flow.
const SHAPELY: u32 = 16;
/// Fast flow is an estimate however fine the grid, so no more than this is spent on it. A box in the wind came out 10% low
/// on 8 cubes and 7% low on 16, which cost sixteen times as much and leaves the range as wide.
const FAST: [u32; 3] = [12, 10, 8];
/// Above three tenths of the speed of sound air is squeezed, which this engine does not work out.
pub const SQUEEZED: u32 = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ask {
    /// Speed times width over viscosity, rounded up.
    pub reynolds: u32,
    /// Speed in thousandths of the speed of sound, rounded up.
    pub mach: u32,
    /// How many cubes there may be in the space of one block as wide as the part.
    pub block: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// The grid is fine enough for the thin layer at the surface.
    Fine,
    /// It is not. Whirls smaller than a cube are a model, and the answer is a range.
    Fast,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Choice {
    pub across: u32,
    pub kind: Kind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    /// Nearly as fast as sound, or faster.
    Squeezed,
    /// Not even the coarsest grid fits.
    TooLarge,
}

/// Whether a block with so many cubes along each edge is small enough.
pub fn fits(across: u32, block: u32) -> bool {
    across * across * across <= block
}

/// The layer at the surface gets thinner as the square root of the Reynolds number. Two cubes for each unit of that root
/// bring the drag of a ball and of a post within a twentieth.
pub fn fine(reynolds: u32, across: u32) -> bool {
    across >= SHAPELY && u64::from(across) * u64::from(across) >= 4 * u64::from(reynolds)
}

/// Up to here the stream goes round every part alike on both sides, so half of a part that is its own mirror image will do.
/// Behind a long post whirls begin to leave by turns at 47, and half a box could not show them.
pub const EVEN: u32 = 40;

/// Whether the box may end at the middle of the part.
pub fn halved(reynolds: u32, mirrored: bool, cubes: u32) -> bool {
    mirrored && reynolds <= EVEN && cubes.is_multiple_of(2)
}

/// The coarsest grid that is fine enough, because each halving of a cube costs sixteen times as much. When that one does
/// not fit, the finest one that does.
pub fn choose(ask: Ask) -> Result<Choice, Refused> {
    if ask.mach > SQUEEZED {
        return Err(Refused::Squeezed);
    }
    let mut across = SHAPELY;
    while across <= MOST && !fine(ask.reynolds, across) {
        across += 4;
    }
    if across <= MOST && fits(across, ask.block) {
        return Ok(Choice { across, kind: Kind::Fine });
    }
    for across in FAST {
        if fits(across, ask.block) {
            return Ok(Choice { across, kind: Kind::Fast });
        }
    }
    Err(Refused::TooLarge)
}

/// What a drag may be, in hundredths of what was worked out, lowest and highest.
///
/// Measured against known answers: a twentieth for a fine grid. In fast flow air leaves a part with sharp edges at the edges,
/// and a box came out 3 to 12% too low; it gets a fifth. On a round part the air stays longer than so coarse a grid can
/// show: a ball came out 58% too high, so its range reaches down to a half.
pub const fn range(kind: Kind, sharp: bool) -> [u32; 2] {
    match (kind, sharp) {
        (Kind::Fine, _) => [95, 105],
        (Kind::Fast, true) => [80, 120],
        (Kind::Fast, false) => [50, 120],
    }
}

/// The next steps of a stretch of which so many are done.
pub fn batch(stretch: u32, done: u32) -> u32 {
    stretch.saturating_sub(done).clamp(1, 100)
}

/// Whether the stretch after so many counts towards the answer. In fast flow all but the first are part of the mean. Else
/// only the last one is, and the one before that it is compared with.
pub fn exact(kind: Kind, stretches: u32, fewest: u32) -> bool {
    match kind {
        Kind::Fast => stretches >= 1,
        Kind::Fine => stretches.saturating_add(2) >= fewest,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Next {
    More,
    Settled,
    /// The time is up and it still changes, or it is no number at all.
    Unsettled,
}

/// After each stretch of time: whether the drag has settled. `change` is how far the last stretch is from the one before,
/// as a share of it.
pub fn next(change: f64, allowed: f64, stretch: u32, fewest: u32, most: u32) -> Next {
    if !change.is_finite() {
        Next::Unsettled
    } else if stretch >= fewest && change.abs() <= allowed {
        Next::Settled
    } else if stretch >= most {
        Next::Unsettled
    } else {
        Next::More
    }
}

/// Air that rises from warm parts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Warm {
    /// How hard warmth drives the air, against how hard it is held: the Rayleigh number of the longest warm part, rounded up.
    pub rayleigh: u32,
    /// Speed in thousandths of the speed of sound, rounded up.
    pub mach: u32,
    /// The narrowest gap, in thousandths of the part, rounded down.
    pub gap: u32,
    /// How many cubes there may be in the space of one block as wide as the part.
    pub block: u32,
}

/// Cubes across the narrowest gap.
pub const GAP: u32 = 6;

/// The warm layer gets thinner as the fourth root of the Rayleigh number. One cube for each unit of that root brings the heat
/// that a ball gives off within a twentieth of what is measured; with 0.7 it was 7% off.
pub fn layered(rayleigh: u32, across: u32) -> bool {
    let square = u64::from(across) * u64::from(across);
    square * square >= u64::from(rayleigh)
}

pub fn fine_warm(ask: Warm, across: u32) -> bool {
    across >= SHAPELY && layered(ask.rayleigh, across) && u64::from(across) * u64::from(ask.gap) >= 1000 * u64::from(GAP)
}

/// The coarsest grid that is fine enough. A coarser one is refused, because how wrong it is has not been measured.
pub fn warm(ask: Warm) -> Result<u32, Refused> {
    if ask.mach > SQUEEZED {
        return Err(Refused::Squeezed);
    }
    let mut across = SHAPELY;
    while across <= MOST && !fine_warm(ask, across) {
        across += 4;
    }
    if across <= MOST && fits(across, ask.block) { Ok(across) } else { Err(Refused::TooLarge) }
}

/// How many cubes go along the longest side of a part that water pours from: the finest grid that fits, up to 128, because no
/// grid shows all of a splash. None where fewer than 32 fit, or fewer than 3 across the thinnest wall or gap, which is given
/// in thousandths of the longest side.
pub fn wet(gap: u32, block: u32) -> Option<u32> {
    let mut across = 128;
    while across >= 32 {
        if fits(across, block) {
            return (u64::from(across) * u64::from(gap) >= 3000).then_some(across);
        }
        across -= 8;
    }
    None
}

/// How many cubes along each edge a picture puts into one, so that no more than `most` lie across the part.
pub fn thinned(across: u32, most: u32) -> u32 {
    across.div_ceil(most.max(1)).max(1)
}
