//! How the picture goes from one build to the next.

/// How far the picture is on its way from the last build to the newest, in microseconds.
///
/// Every point of the picture is its place in the newest build, plus how far it was from there when that build
/// arrived, times `offset`, plus how fast it moved then, times `speed`. So a new build never makes a jump or a
/// jerk, whatever the picture was doing, and at the end both are exactly 0: what stays on screen is the build.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Glide {
    pub elapsed: u32,
    pub length: u32,
}

/// What a point keeps of its first distance and speed, and how fast that changes.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct GlideShares {
    pub offset: f32,
    /// In seconds.
    pub speed: f32,
    /// Both again, each second.
    pub offset_change: f32,
    pub speed_change: f32,
}

/// Two frames of a 60 Hz screen. Below that there is nothing to see.
pub const GLIDE_SHORTEST: u32 = 33_000;
/// The change is over before anyone waits for it, however long the build took.
pub const GLIDE_LONGEST: u32 = 320_000;
/// Steps a glide is counted in, finer than any screen. A whole number, so that its end is exact.
const GLIDE_STEPS: u64 = 4_096;

/// A build arrived, `gap` after the one before. While a slider moves, the next is about as far away: a glide twice
/// as long is half done by then, at an even speed, and hands over to the next.
#[cfg_attr(not(kani), uniffi::export)]
pub fn glide_start(gap: u32) -> Glide {
    Glide { elapsed: 0, length: gap.saturating_mul(2).clamp(GLIDE_SHORTEST, GLIDE_LONGEST) }
}

/// The least time the way from one build to the next may take to work out, in microseconds. Enough
/// for a first match between two meshes of some 40,000 triangles.
pub const GLIDE_PATIENCE: u32 = 40_000;
/// The most, however long the build took.
pub const GLIDE_PATIENCE_MOST: u32 = 100_000;

/// How long working out a glide may keep a finished build from the screen, after a build that took `build`. An eighth
/// more is not noticed; twice as long, for a build of 60 ms, is.
#[cfg_attr(not(kani), uniffi::export)]
pub fn glide_patience(build: u32) -> u32 {
    (build / 8).clamp(GLIDE_PATIENCE, GLIDE_PATIENCE_MOST)
}

/// Time passed. `None` once the picture is the newest build itself.
#[cfg_attr(not(kani), uniffi::export)]
pub fn glide_tick(glide: Glide, by: u32) -> Option<Glide> {
    let elapsed = glide.elapsed.saturating_add(by);
    (elapsed < glide.length).then_some(Glide { elapsed, ..glide })
}

/// The shares in whole numbers: `offset` and `speed` of [`GLIDE_STEPS`] cubed, and what is taken from each a step,
/// of [`GLIDE_STEPS`] squared. The curve is the cubic that starts at any speed and ends at rest.
pub fn glide_parts(glide: Glide) -> (u64, u64, i64, i64) {
    let n = GLIDE_STEPS;
    let at = (u64::from(glide.elapsed) * n / u64::from(glide.length.max(1))).min(n);
    let left = n - at;
    let slope = left as i64 * (n as i64 - 3 * at as i64);
    (left * left * (n + 2 * at), at * left * left, -6 * (at * left) as i64, slope)
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn glide_shares(glide: Glide) -> GlideShares {
    let (offset, speed, offset_change, speed_change) = glide_parts(glide);
    let (square, seconds) = ((GLIDE_STEPS * GLIDE_STEPS) as f32, glide.length.max(1) as f32 / 1e6);
    let cube = square * GLIDE_STEPS as f32;
    GlideShares {
        offset: offset as f32 / cube,
        speed: speed as f32 / cube * seconds,
        offset_change: offset_change as f32 / square / seconds,
        speed_change: speed_change as f32 / square,
    }
}
