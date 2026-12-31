//! What timber and sheets are sold, whether a piece can be cut from them, and what has to be bought for all the pieces.
//!
//! Lengths are whole tenths of a millimetre. The sizes are those of a piece as it is sold, not the name that it goes by: a
//! two by four is 38 by 89. Where each comes from is in docs/decisions/designs.md, D1003.

/// Where timber is bought. Each has sizes of its own, and nobody finds those of another in their shop.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum TimberMarket {
    Australasia,
    NorthAmerica,
    UnitedKingdom,
}

pub const TIMBER_MARKETS: [TimberMarket; 3] = [TimberMarket::Australasia, TimberMarket::NorthAmerica, TimberMarket::UnitedKingdom];

impl TimberMarket {
    /// As models write it.
    pub fn word(self) -> &'static str {
        match self {
            Self::Australasia => "australasia",
            Self::NorthAmerica => "north-america",
            Self::UnitedKingdom => "united-kingdom",
        }
    }

    pub fn stock(self) -> &'static Stock {
        match self {
            Self::Australasia => &AUSTRALASIA,
            Self::NorthAmerica => &NORTH_AMERICA,
            Self::UnitedKingdom => &UNITED_KINGDOM,
        }
    }
}

/// The market of a region by its two letters, such as `NZ`. Where nothing is known, metric timber, and nothing says that it is
/// sold there (`is_known`).
pub fn market_of(region: [u8; 2]) -> (TimberMarket, bool) {
    match &region {
        b"NZ" | b"AU" => (TimberMarket::Australasia, true),
        b"US" | b"CA" => (TimberMarket::NorthAmerica, true),
        b"GB" | b"IE" => (TimberMarket::UnitedKingdom, true),
        _ => (TimberMarket::Australasia, false),
    }
}

/// What a piece of timber is for, where it is more than wood of that size.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TimberUse {
    Framing,
    Board,
    Decking,
    Fence,
    Post,
}

/// Timber of one section.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Timber {
    /// As a shop calls it there.
    pub name: &'static str,
    pub thick: u32,
    pub wide: u32,
    pub made_for: TimberUse,
    /// The lengths that it is sold in, the shortest first.
    pub lengths: &'static [u32],
}

/// All that is sold in one market. Sheets are all of one size there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stock {
    pub timbers: &'static [Timber],
    /// The thicknesses of plywood, the thinnest first.
    pub sheets: &'static [u32],
    pub sheet: SheetSize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SheetSize {
    pub long: u32,
    pub wide: u32,
}

const fn timber(name: &'static str, thick: u32, wide: u32, made_for: TimberUse, lengths: &'static [u32]) -> Timber {
    Timber { name, thick, wide, made_for, lengths }
}

const FRAMING: &[u32] = &[24_000, 30_000, 36_000, 42_000, 48_000, 54_000, 60_000];

use TimberUse::{Board, Decking, Fence, Framing, Post};

const AUSTRALASIA: Stock = Stock {
    timbers: &[
        timber("70 x 35", 350, 700, Framing, FRAMING),
        timber("90 x 35", 350, 900, Framing, FRAMING),
        timber("140 x 35", 350, 1_400, Framing, FRAMING),
        timber("70 x 45", 450, 700, Framing, FRAMING),
        timber("90 x 45", 450, 900, Framing, FRAMING),
        timber("140 x 45", 450, 1_400, Framing, FRAMING),
        timber("190 x 45", 450, 1_900, Framing, FRAMING),
        timber("240 x 45", 450, 2_400, Framing, FRAMING),
        timber("290 x 45", 450, 2_900, Framing, FRAMING),
        timber("90 x 18", 180, 900, Board, &[18_000, 24_000, 48_000, 54_000]),
        timber("90 x 19", 190, 900, Decking, FRAMING),
        timber("90 x 22", 220, 900, Decking, FRAMING),
        timber("90 x 32", 320, 900, Decking, FRAMING),
        timber("140 x 32", 320, 1_400, Decking, FRAMING),
        timber("150 x 25", 250, 1_500, Fence, &[15_000, 18_000]),
        timber("75 x 50", 500, 750, Fence, &[48_000]),
        timber("100 x 50", 500, 1_000, Fence, &[48_000]),
        timber("88 x 88", 880, 880, Post, &[18_000, 24_000, 30_000, 36_000]),
        timber("100 x 100", 1_000, 1_000, Post, &[18_000, 24_000, 27_000, 30_000, 36_000]),
    ],
    sheets: &[70, 90, 120, 150, 170, 180, 190, 210, 250],
    sheet: SheetSize { long: 24_000, wide: 12_000 },
};

/// 8, 10, 12, 14 and 16 feet.
const FEET: &[u32] = &[24_384, 30_480, 36_576, 42_672, 48_768];

const NORTH_AMERICA: Stock = Stock {
    timbers: &[
        timber("1x2", 191, 381, Board, FEET),
        timber("1x3", 191, 635, Board, FEET),
        timber("1x4", 191, 889, Board, FEET),
        timber("1x6", 191, 1_397, Board, FEET),
        timber("1x8", 191, 1_842, Board, FEET),
        timber("1x10", 191, 2_350, Board, FEET),
        timber("1x12", 191, 2_858, Board, FEET),
        timber("5/4x6", 254, 1_397, Decking, FEET),
        timber("5/8 picket", 159, 1_397, Fence, &[18_288]),
        timber("2x2", 381, 381, Framing, FEET),
        timber("2x3", 381, 635, Framing, FEET),
        timber("2x4", 381, 889, Framing, FEET),
        timber("2x6", 381, 1_397, Framing, FEET),
        timber("2x8", 381, 1_842, Framing, FEET),
        timber("2x10", 381, 2_350, Framing, FEET),
        timber("2x12", 381, 2_858, Framing, FEET),
        timber("4x4", 889, 889, Post, FEET),
        timber("4x6", 889, 1_397, Post, FEET),
        timber("6x6", 1_397, 1_397, Post, FEET),
    ],
    // By their performance category: 1/4, 11/32, 3/8, 15/32, 19/32 and 23/32 of an inch.
    sheets: &[59, 83, 90, 115, 147, 179],
    sheet: SheetSize { long: 24_384, wide: 12_192 },
};

const METRES: &[u32] = &[24_000, 30_000, 36_000, 48_000];

const UNITED_KINGDOM: Stock = Stock {
    timbers: &[
        timber("38 x 63", 380, 630, Framing, &[24_000]),
        timber("38 x 89", 380, 890, Framing, &[24_000]),
        timber("45 x 95", 450, 950, Framing, METRES),
        timber("45 x 145", 450, 1_450, Framing, METRES),
        timber("45 x 195", 450, 1_950, Framing, METRES),
        timber("45 x 220", 450, 2_200, Framing, METRES),
        timber("22 x 100", 220, 1_000, Board, &[30_000]),
        timber("22 x 150", 220, 1_500, Board, &[30_000]),
        timber("19 x 150", 190, 1_500, Fence, &[18_300]),
        timber("25 x 120", 250, 1_200, Decking, &[18_000, 24_000, 36_000]),
        timber("75 x 75", 750, 750, Post, &[18_000, 24_000, 30_000]),
        timber("100 x 100", 1_000, 1_000, Post, &[18_000, 24_000, 30_000]),
    ],
    sheets: &[55, 90, 120, 180, 250],
    sheet: SheetSize { long: 24_400, wide: 12_200 },
};

/// How far a piece may be off the size that is sold. Wood moves by more than that from one season to the next.
pub const TIMBER_SLACK: u32 = 5;
/// What a saw takes away with each cut.
pub const KERF: u32 = 30;

/// How a piece comes from what is sold. The number is its place among the timbers or the thicknesses of the market.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TimberCut {
    /// Cut to length, and nothing else.
    Length { timber: usize, long: u32 },
    /// Cut from a sheet, `long` along its length.
    Sheet { sheet: usize, long: u32, wide: u32 },
    /// Sawn along its whole length as well, from a wider board. It needs a table saw or a steady hand.
    Ripped { timber: usize, long: u32 },
}

fn is_near(a: u32, b: u32) -> bool {
    a.abs_diff(b) <= TIMBER_SLACK
}

fn fits(length: u32, most: u32) -> bool {
    length <= most.saturating_add(TIMBER_SLACK)
}

/// Its sides from the shortest to the longest.
pub fn in_order([a, b, c]: [u32; 3]) -> [u32; 3] {
    let (a, b) = if a <= b { (a, b) } else { (b, a) };
    let (b, c) = if b <= c { (b, c) } else { (c, b) };
    if a <= b { [a, b, c] } else { [b, a, c] }
}

/// The three ways that a piece can lie in a board: its thickness, its width and its length. A long piece comes first with its
/// longest side along the board, and a short block after that across it.
fn lies([a, b, c]: [u32; 3]) -> [[u32; 3]; 3] {
    [[a, b, c], [a, c, b], [b, c, a]]
}

fn longest(timber: &Timber) -> u32 {
    timber.lengths.last().copied().unwrap_or(0)
}

/// How a piece with these `sides`, those of the box around it along its own edges, comes from the stock. `None` when it does
/// not. `is_sheet` is for a piece whose material comes in sheets, which is never cut from a board, nor a board from a sheet.
pub fn cut_from(sides: [u32; 3], is_sheet: bool, stock: &Stock) -> Option<TimberCut> {
    let sides = in_order(sides);
    if sides[0] == 0 {
        return None;
    }
    let mut at = 0;
    if is_sheet {
        while at < stock.sheets.len() {
            if is_near(sides[0], stock.sheets[at]) && fits(sides[1], stock.sheet.wide) && fits(sides[2], stock.sheet.long) {
                return Some(TimberCut::Sheet { sheet: at, long: sides[2], wide: sides[1] });
            }
            at += 1;
        }
        return None;
    }
    for [thick, wide, long] in lies(sides) {
        at = 0;
        while at < stock.timbers.len() {
            let timber = &stock.timbers[at];
            if is_near(thick, timber.thick) && is_near(wide, timber.wide) && fits(long, longest(timber)) {
                return Some(TimberCut::Length { timber: at, long });
            }
            at += 1;
        }
    }
    // The narrowest that is wide enough leaves the least over.
    let [thick, wide, long] = sides;
    let mut found: Option<usize> = None;
    at = 0;
    while at < stock.timbers.len() {
        let timber = &stock.timbers[at];
        let is_better = found.is_none_or(|found| timber.wide < stock.timbers[found].wide);
        if is_near(thick, timber.thick) && wide < timber.wide && fits(long, longest(timber)) && is_better {
            found = Some(at);
        }
        at += 1;
    }
    found.map(|timber| TimberCut::Ripped { timber, long })
}

/// The market that most pieces of a model fit, and the first of those that are even. `fitting` has how many fit each.
pub fn market_for(fitting: [u32; 3]) -> TimberMarket {
    let mut best = 0;
    if fitting[1] > fitting[best] {
        best = 1;
    }
    if fitting[2] > fitting[best] {
        best = 2;
    }
    TIMBER_MARKETS[best]
}

/// A board that is being cut up. `used` is what is gone of it, with the cut after each piece but the last.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Sawn {
    pub used: u32,
}

impl Sawn {
    /// The board with one more piece of it gone, or `None` when it is not long enough for that.
    pub fn with(self, piece: u32, most: u32) -> Option<Self> {
        let start = if self.used == 0 { 0 } else { self.used.checked_add(KERF)? };
        let used = start.checked_add(piece)?;
        fits(used, most).then_some(Self { used })
    }
}

/// The shortest length sold that all of it comes out of.
pub fn length_to_buy(used: u32, lengths: &[u32]) -> Option<u32> {
    let mut at = 0;
    while at < lengths.len() {
        if fits(used, lengths[at]) {
            return Some(lengths[at]);
        }
        at += 1;
    }
    None
}

/// Where the next piece goes on sheets that are cut in rows from one side to the other, as a saw does it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SheetRow {
    /// Which sheet, from 0.
    pub sheet: u32,
    /// Where the row begins across the sheet, and how wide it is.
    pub from: u32,
    pub wide: u32,
    /// How much of its length is gone, with the cut after the last piece.
    pub used: u32,
}

/// Before the first piece.
pub const NO_ROW: SheetRow = SheetRow { sheet: 0, from: 0, wide: 0, used: 0 };

/// Where a piece is cut out: its corner on the sheet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OnSheet {
    pub sheet: u32,
    pub along: u32,
    pub across: u32,
}

/// Puts a piece behind the last one, into a new row, or onto a new sheet. `None` when it is larger than a sheet. The widest
/// pieces come first, or rows are left half empty.
pub fn put_on_sheet(row: SheetRow, long: u32, wide: u32, size: SheetSize) -> Option<(SheetRow, OnSheet)> {
    if long > size.long || wide > size.wide {
        return None;
    }
    let is_room = |start: u32, length: u32, most: u32| start <= most && length <= most - start;
    let row = if row.wide >= wide && is_room(row.used, long, size.long) {
        row
    } else {
        let next = row.from.saturating_add(row.wide).saturating_add(if row.wide == 0 { 0 } else { KERF });
        if is_room(next, wide, size.wide) {
            SheetRow { sheet: row.sheet, from: next, wide, used: 0 }
        } else {
            SheetRow { sheet: row.sheet.checked_add(1)?, from: 0, wide, used: 0 }
        }
    };
    let place = OnSheet { sheet: row.sheet, along: row.used, across: row.from };
    Some((SheetRow { used: row.used.saturating_add(long).saturating_add(KERF), ..row }, place))
}

/// The market where somebody is, by the region that their device is set to.
#[cfg(not(kani))]
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct TimberHere {
    /// As a model writes it.
    pub market: String,
    /// Whether these sizes are sold there. Elsewhere they are only the nearest that is known.
    pub is_known: bool,
}

#[cfg(not(kani))]
#[uniffi::export]
pub fn timber_here(region: &str) -> TimberHere {
    let (market, is_known) = market_of(region.as_bytes().try_into().unwrap_or_default());
    TimberHere { market: market.word().to_owned(), is_known }
}
