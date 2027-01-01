//! What a piece that is made takes of what is sold, and how much that is for all pieces together
//! (docs/decisions/bill-of-materials.md, D1028 to D1030). Wood is measured here and sawn by the rules of `timber.rs`.
//!
//! Volumes are whole cubic millimetres, as the estimates of `material_needed` are, lengths whole tenths of a millimetre, as
//! timber's are, and weights whole micrograms (`weight.rs`). `specs/bom-lean/Stock.lean` has the sums and the rounding for
//! numbers of any size.

use super::PartWay;

/// What one piece takes of what is sold.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StockNeed {
    /// Nothing beside itself: it is bought as it is.
    Nothing,
    /// Filament or resin, by volume.
    Bulk { cubic_mm: u64 },
    /// Sheet metal: the box around its flat pattern, and its thickness in hundredths of a millimetre, because 0.75 mm is sold.
    Plate { thick: u32, long: u32, wide: u32 },
    /// One block of these sides, in whole millimetres written as tenths, from the shortest side to the longest.
    Block { sides: [u32; 3] },
    /// Wood of these sides, which `timber.rs` cuts from what is sold.
    Wood { sides: [u32; 3] },
    /// It takes something, and its shape does not say how much.
    Unknown,
}

/// What a block is larger than its part on each end of each side, to be held and faced: three millimetres, which
/// `material_needed` takes for the weight as well.
pub const BLOCK_ALLOWANCE: u32 = 30;

/// What the app measured of a piece. `None` where it could not.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StockPiece {
    /// The cubic millimetres that the scales count as bought for it (`MaterialNeeded::bought`, D337), so that the list and
    /// the weight never say two things.
    pub bought: Option<u64>,
    /// The box around it along its own edges, from the shortest side to the longest.
    pub sides: Option<[u32; 3]>,
    /// The box around its flat pattern: its two sides in tenths of a millimetre, and then the thickness in hundredths. A
    /// part of several sheets is asked once for each.
    pub flat: Option<[u32; 3]>,
}

/// The block that a part is milled from: larger by the allowance on both ends of every side, and then up to a whole
/// millimetre, because nobody buys a block by the tenth.
fn block(sides: [u32; 3]) -> StockNeed {
    let mut all = [0; 3];
    let mut at = 0;
    while at < 3 {
        let Some(with) = sides[at].checked_add(2 * BLOCK_ALLOWANCE + 9) else { return StockNeed::Unknown };
        all[at] = with / 10 * 10;
        at += 1;
    }
    StockNeed::Block { sides: all }
}

/// What a piece takes when it is made in this way. Every way is named here, so that a new one does not build before somebody has
/// said what it takes.
pub fn stock_need(way: PartWay, piece: &StockPiece) -> StockNeed {
    match way {
        PartWay::Bought => StockNeed::Nothing,
        PartWay::Printing | PartWay::Resin => match piece.bought {
            Some(cubic_mm) => StockNeed::Bulk { cubic_mm },
            None => StockNeed::Unknown,
        },
        PartWay::SheetMetal => match piece.flat {
            Some([a, b, thick]) => StockNeed::Plate { thick, long: a.max(b), wide: a.min(b) },
            None => StockNeed::Unknown,
        },
        PartWay::Machining => match piece.sides {
            Some(sides) => block(sides),
            None => StockNeed::Unknown,
        },
        PartWay::Woodworking => match piece.sides {
            Some(sides) => StockNeed::Wood { sides },
            None => StockNeed::Unknown,
        },
    }
}

/// What one thing adds to a sum.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StockPart {
    /// Measured on the model.
    Sure(u64),
    /// It rests on what is usual: how full a print is, how much resin goes into supports, how much larger a block is.
    Guess(u64),
    /// It takes something, and nobody can say how much.
    Missing,
}

/// What a need adds to the sum of its line: cubic millimetres of what flows, square tenths of a sheet, and pieces of a block.
/// `None` for what takes nothing, and for wood, whose boards are counted whole. `is_assumed` when nobody said what the piece is
/// made of and the list goes by what the scales assume (D338): the line may be of the wrong material then.
pub fn stock_part(need: &StockNeed, is_assumed: bool) -> Option<StockPart> {
    match need {
        StockNeed::Nothing | StockNeed::Wood { .. } => None,
        StockNeed::Unknown => Some(StockPart::Missing),
        // How full a print is and how much resin goes into supports is what is usual.
        StockNeed::Bulk { cubic_mm } => Some(StockPart::Guess(*cubic_mm)),
        StockNeed::Plate { long, wide, .. } => {
            let area = (*long as u64) * (*wide as u64);
            Some(if is_assumed { StockPart::Guess(area) } else { StockPart::Sure(area) })
        }
        // One block. How much larger than its part it is, is what is usual.
        StockNeed::Block { .. } => Some(StockPart::Guess(1)),
    }
}

/// Several amounts together, and how many of each kind went into them. `sum` of `Stock.lean`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct StockSum {
    pub amount: u64,
    pub sure: u32,
    pub guessed: u32,
    /// Things that are not in `amount`: nobody can say what they take, or the number would not hold it.
    pub missing: u32,
}

impl StockSum {
    /// One more thing. An amount that the number cannot hold is counted as missing, so that the sum is "at least" and not
    /// wrong.
    pub fn with(self, part: StockPart) -> Self {
        let (amount, is_sure) = match part {
            StockPart::Sure(amount) => (amount, true),
            StockPart::Guess(amount) => (amount, false),
            StockPart::Missing => return Self { missing: self.missing.saturating_add(1), ..self },
        };
        match self.amount.checked_add(amount) {
            Some(amount) if is_sure => Self { amount, sure: self.sure.saturating_add(1), ..self },
            Some(amount) => Self { amount, guessed: self.guessed.saturating_add(1), ..self },
            None => Self { missing: self.missing.saturating_add(1), ..self },
        }
    }
}

/// How a sum may be spoken of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StockClaim {
    /// Every thing is in it, as measured.
    Exact,
    /// Every thing is in it, and some rest on what is usual: "about".
    Guess,
    /// Some things are not in it, so it takes more: "at least". `guess` when some of the others rest on what is usual.
    AtLeast { guess: bool },
    /// Nothing is known.
    Nothing,
}

pub fn stock_claim(sum: StockSum) -> StockClaim {
    let guess = sum.guessed > 0;
    if sum.sure == 0 && !guess {
        StockClaim::Nothing
    } else if sum.missing > 0 {
        StockClaim::AtLeast { guess }
    } else if guess {
        StockClaim::Guess
    } else {
        StockClaim::Exact
    }
}

/// The least number of steps that hold a value: what is shown in a coarser unit goes up and never down. A step of nothing
/// is a step of one.
pub fn round_up(value: u64, step: u32) -> u64 {
    let step = u64::from(if step == 0 { 1 } else { step });
    value / step + u64::from(value % step != 0)
}

/// How many packs hold `count` pieces. A pack of which nobody said the size holds one.
pub fn packs_for(count: u32, pack: u32) -> u32 {
    let pack = if pack == 0 { 1 } else { pack };
    count / pack + u32::from(count % pack != 0)
}

/// What a volume in cubic millimetres weighs in micrograms, for a density in kilograms to the cubic metre that was rounded
/// up. `None` when the number would not hold it.
pub fn stock_micrograms(cubic_mm: u64, density: u32) -> Option<u64> {
    cubic_mm.checked_mul(u64::from(density))
}

/// Whole grams to buy for a weight in micrograms.
pub fn grams_to_buy(micrograms: u64) -> u64 {
    round_up(micrograms, 1_000_000)
}
