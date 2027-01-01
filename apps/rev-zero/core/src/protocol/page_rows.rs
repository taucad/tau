//! Where things stand on a page of rows, and what a page shows when it has none (D790).
//!
//! Three rules, each for something that went wrong on a screen: words for an empty page were drawn over rows, a wheel hung
//! from the first line of a row and not in its middle, and the first row stood closer to the bar than two groups to each
//! other. The app asks here what to show and how far apart, and in CI it measures what it drew with `off_by`.

use super::{APART, GAP, MARGIN, NEXT, TARGET, WITHIN};

/// A row leaves this much empty above and below its own words.
pub const ROW_PAD: u32 = WITHIN;
/// What a page leaves free above its first row, under the bar.
pub const PAGE_TOP: u32 = APART - ROW_PAD;
/// What a heading leaves free above its words, and below them.
pub const HEADING_ABOVE: u32 = APART - ROW_PAD;
pub const HEADING_BELOW: u32 = NEXT - ROW_PAD;
/// Above one that comes first on its page, which has the room of the page over it.
pub const HEADING_FIRST: u32 = APART - PAGE_TOP;

// A heading of one line, which is 18 high, is as high as a finger needs, but for 2 points that its frame adds.
const _: () = assert!(HEADING_ABOVE + 18 + HEADING_BELOW + 2 >= TARGET);

/// Letters of the system's font, in thousandths of their size: how far a line goes above and below what they stand on, and
/// how high a capital is.
pub const LINE_UP: u32 = 952;
pub const LINE_DOWN: u32 = 241;
pub const CAPITAL: u32 = 705;
/// The middle of a line, over what its letters stand on. A thing without letters takes this for its own middle. Otherwise
/// it would stand on the line as a letter does, and too high.
pub const LINE_MIDDLE: u32 = (LINE_UP - LINE_DOWN) / 2;
// It is also the middle of the capitals, which the eye goes by.
const _: () = assert!(LINE_MIDDLE.abs_diff(CAPITAL / 2) <= 5);

/// What a card over the bar leaves free inside its edge, the same above its words as beside and below them.
pub const CARD_PAD: u32 = MARGIN;
/// Between its words and its buttons, and between two rows of those.
pub const CARD_BETWEEN: u32 = GAP;
/// From its corner to the target of the cross that puts it away, whose middle is then as far from the top as from the side.
pub const CARD_CLOSE: u32 = 4;
/// The size of the first line in a card, a heading or plain words.
const CARD_LINE: u32 = 17;

// Its words and buttons are nearer to each other than to nothing: the edge is at least as far.
const _: () = assert!(CARD_BETWEEN <= CARD_PAD);
// The cross is level with the first line, to half a point.
const _: () = assert!((1000 * (2 * CARD_CLOSE + TARGET)).abs_diff(2000 * CARD_PAD + CARD_LINE * (LINE_UP + LINE_DOWN)) <= 1000);
// It is no higher than a card of one line, so it never makes a card higher.
const _: () = assert!(1000 * (CARD_CLOSE + TARGET) <= 2000 * CARD_PAD + CARD_LINE * (LINE_UP + LINE_DOWN));

/// Something that follows another on a page of rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum PagePiece {
    Row,
    Heading,
}

/// What is seen as empty above the words of a piece. `above` is what stands there, and nothing for the first on the page.
pub fn seen_above(above: Option<PagePiece>, piece: PagePiece) -> u32 {
    let own = match (above, piece) {
        (_, PagePiece::Row) => ROW_PAD,
        (None, PagePiece::Heading) => HEADING_FIRST,
        (_, PagePiece::Heading) => HEADING_ABOVE,
    };
    own + match above {
        None => PAGE_TOP,
        Some(PagePiece::Row) => ROW_PAD,
        Some(PagePiece::Heading) => HEADING_BELOW,
    }
}

/// The numbers above, for the app to draw with.
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct RowSpacing {
    pub pad: f64,
    pub page_top: f64,
    pub heading_above: f64,
    pub heading_below: f64,
    pub heading_first: f64,
    pub card_pad: f64,
    pub card_between: f64,
    pub card_close: f64,
    /// As a part of the size of the letters.
    pub line_middle: f64,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn row_spacing() -> RowSpacing {
    RowSpacing {
        pad: ROW_PAD.into(),
        page_top: PAGE_TOP.into(),
        heading_above: HEADING_ABOVE.into(),
        heading_below: HEADING_BELOW.into(),
        heading_first: HEADING_FIRST.into(),
        card_pad: CARD_PAD.into(),
        card_between: CARD_BETWEEN.into(),
        card_close: CARD_CLOSE.into(),
        line_middle: f64::from(LINE_MIDDLE) / 1000.0,
    }
}

/// What a page of rows shows. It is one of these and never two, so nothing can lie over the rows.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum PageFill {
    Rows,
    /// A wheel: nobody knows yet whether there is anything.
    Looking,
    /// Words that say there is nothing, and what to do about it.
    Nothing,
}

/// `rows` counts everything that the page would list, not only what it is named for.
#[cfg_attr(not(kani), uniffi::export)]
pub fn page_fill(rows: u32, is_looking: bool) -> PageFill {
    match (rows, is_looking) {
        (0, true) => PageFill::Looking,
        (0, false) => PageFill::Nothing,
        _ => PageFill::Rows,
    }
}

/// What is known of a model when its parts are listed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct PartsFacts {
    /// A part of the catalogue is not built, or the catalogue has it newer.
    pub has_news: bool,
    /// How many things stand in the scene, the model among them.
    pub things: u32,
    /// Nothing was made yet.
    pub is_empty: bool,
    /// It was built, so there is something to weigh.
    pub has_model: bool,
    /// It has a part several times, so its parts are listed.
    pub lists_parts: bool,
    pub steps: u32,
    /// Its text is in the language whose steps can be listed.
    pub can_have_steps: bool,
}

/// Which rows stand in the list of parts.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct PartsRows {
    pub fill: PageFill,
    /// What there is to know of parts from the catalogue, above everything else.
    pub news: bool,
    pub things: bool,
    /// What it weighs, and how its checks stand where there are any.
    pub weight: bool,
    pub parts: bool,
    pub steps: bool,
    /// The model is in one piece, which is said in a row like the others.
    pub says_one_piece: bool,
    /// The button for another thing. Among several things their heading has it.
    pub adds: bool,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn parts_rows(facts: PartsFacts) -> PartsRows {
    let news = facts.has_news;
    let things = facts.things > 1;
    let weight = facts.has_model;
    let parts = facts.lists_parts;
    let steps = facts.steps > 0;
    let says_one_piece = facts.has_model && !facts.can_have_steps && !parts && !steps;
    let adds = facts.things == 1 && !facts.is_empty;
    let rows = [news, things, weight, parts, steps, says_one_piece, adds].iter().map(|is_there| u32::from(*is_there)).sum();
    PartsRows { fill: page_fill(rows, false), news, things, weight, parts, steps, says_one_piece, adds }
}

/// Where something without words stands in a row.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum RowSpot {
    /// Before the words: level with their first line, however many follow.
    Mark,
    /// After them: in the middle of the row, where the system has its arrow.
    End,
}

/// From where to where something goes down the screen, in hundredths of a point.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Reach {
    pub top: i32,
    pub bottom: i32,
}

impl Reach {
    /// Twice its middle, which is always a whole number.
    pub fn middle(self) -> i64 {
        i64::from(self.top) + i64::from(self.bottom)
    }
}

/// How far the middle of `piece` is from where it belongs, in hundredths of a point. Below zero it stands too high. `row` is
/// what the piece shares with its words, and `line` the first line of them.
#[cfg_attr(not(kani), uniffi::export)]
pub fn off_by(spot: RowSpot, piece: Reach, row: Reach, line: Reach) -> i64 {
    let to = match spot {
        RowSpot::Mark => line,
        RowSpot::End => row,
    };
    (piece.middle() - to.middle()) / 2
}
