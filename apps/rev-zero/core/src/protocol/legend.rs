//! How a result is drawn: the numbers on its scale, and how much larger than it is a part is seen to bend.

/// The scale beside a result. Its lines are at round numbers, `first + i * step` in units of ten to the power of `tens`,
/// and between two of them everything has one colour. So a person can count lines instead of comparing colours.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Legend {
    pub first: i32,
    pub step: i32,
    pub bands: u32,
    pub tens: i32,
}

/// Fewer say too little, and more cannot be told apart.
pub const LEGEND_LEAST: u32 = 4;
pub const LEGEND_MOST: u32 = 10;
/// A range is written with four digits, from this on.
pub const LEGEND_RANGE: i32 = 1_000;
/// Rounding outwards adds a little to the longest range of four digits.
pub const LEGEND_RANGE_MOST: i32 = 10 * LEGEND_RANGE + 2;
/// Farther from nothing than this, four digits of the range are lost in the value.
pub const LEGEND_FAR: i32 = 1_000_000_000;

/// The scale for values from `low` to `high`. `None` when they are no numbers, or so close together for their size that
/// nothing could be told apart: then there is one value, and it is said and not coloured.
#[cfg_attr(not(kani), uniffi::export)]
pub fn legend(low: f64, high: f64) -> Option<Legend> {
    let range = high - low;
    if !(range > 0.0 && range.is_finite()) {
        return None;
    }
    let mut tens = 3 - range.log10().floor() as i32;
    // The logarithm may be off by one at a power of ten.
    let digits = |tens: i32| range * 10f64.powi(tens);
    if digits(tens) < LEGEND_RANGE as f64 {
        tens += 1;
    }
    if digits(tens) >= 10.0 * LEGEND_RANGE as f64 {
        tens -= 1;
    }
    let (from, to) = ((low * 10f64.powi(tens)).floor(), (high * 10f64.powi(tens)).ceil());
    let far = LEGEND_FAR as f64;
    if !(from >= -far && to <= far) {
        return None;
    }
    Some(Legend { tens: -tens, ..legend_lines(from as i32, to as i32) })
}

/// The lines for a range in whole numbers. The first is at or below `low`, and the last at or above `high`.
pub fn legend_lines(low: i32, high: i32) -> Legend {
    let low = low.clamp(-LEGEND_FAR, LEGEND_FAR);
    let high = high.clamp(low + LEGEND_RANGE, low + LEGEND_RANGE_MOST);
    // Less what is left over a step, so the first line is at a whole number of them, and so is every other.
    let (first, step) = match high - low {
        ..=1_600 => (low - low.rem_euclid(200), 200),
        1_601..=4_000 => (low - low.rem_euclid(500), 500),
        4_001..=8_000 => (low - low.rem_euclid(1_000), 1_000),
        _ => (low - low.rem_euclid(2_000), 2_000),
    };
    let mut bands = LEGEND_LEAST;
    while bands < LEGEND_MOST && first + bands as i32 * step < high {
        bands += 1;
    }
    Legend { first, step, bands, tens: 0 }
}

/// Bending is so small that nobody would see it, so it is drawn larger, and the screen says how much. The largest of
/// 1, 2, 5, 10, 20, 50 and so on with which nothing moves by more than a tenth of the part's size. What moves more than
/// that is drawn as it is.
///
/// Both are in the same unit, whichever that is.
#[cfg_attr(not(kani), uniffi::export)]
pub fn bend_enlarged(moves: u32, size: u32) -> u32 {
    if moves == 0 { 1 } else { largest_that_fits(BEND_STEPS.map(|by| bend_fits(moves, by, size))) }
}

/// The largest of `BEND_STEPS` that fits, or 1.
pub fn largest_that_fits(fits: [bool; BEND_STEPS.len()]) -> u32 {
    let mut best = 1;
    let mut place = 0;
    while place < BEND_STEPS.len() {
        if fits[place] {
            best = BEND_STEPS[place];
        }
        place += 1;
    }
    best
}

/// Whether nothing is drawn as moving by more than its share of the part.
pub fn bend_fits(moves: u32, by: u32, size: u32) -> bool {
    moves as u64 * (by as u64 * BEND_SHARE) <= size as u64
}

pub const BEND_SHARE: u64 = 10;
pub const BEND_STEPS: [u32; 16] =
    [1, 2, 5, 10, 20, 50, 100, 200, 500, 1_000, 2_000, 5_000, 10_000, 20_000, 50_000, 100_000];

/// From little to much, light to dark: the eight steps of "YlOrRd" by Cynthia Brewer (colorbrewer2.org, Apache 2.0), which
/// people who see red and green alike can tell apart too. As `0xRRGGBB`.
pub const LEGEND_SHADES: [u32; 8] = [0xFFFFCC, 0xFFEDA0, 0xFED976, 0xFEB24C, 0xFD8D3C, 0xFC4E2A, 0xE31A1C, 0xB10026];
/// How much darker each band is than the one before, of 255, at least.
pub const LEGEND_DARKER: u32 = 9;

/// The colour of a band, counted from the lowest.
#[cfg_attr(not(kani), uniffi::export)]
pub fn legend_shade(band: u32, bands: u32) -> u32 {
    let bands = bands.clamp(LEGEND_LEAST, LEGEND_MOST);
    let (last, way) = (LEGEND_SHADES.len() as u32 - 1, bands - 1);
    let along = band.min(way) * last;
    let (from, share) = (along / way, along % way);
    let (one, next) = (LEGEND_SHADES[from as usize], LEGEND_SHADES[(from + 1).min(last) as usize]);
    let mix = |shift: u32| (((one >> shift & 0xFF) * (way - share) + (next >> shift & 0xFF) * share) / way) << shift;
    mix(16) | mix(8) | mix(0)
}

/// How light a colour is to an eye that sees no colour, of 255,000.
pub fn lightness(shade: u32) -> u32 {
    (shade >> 16 & 0xFF) * 299 + (shade >> 8 & 0xFF) * 587 + (shade & 0xFF) * 114
}
