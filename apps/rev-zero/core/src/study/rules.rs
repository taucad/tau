//! What is chosen on the way from a study to the engine, proved for every case (`core/proofs/src/study_places.rs`).

/// What is nearer than this touches, in metres: a pad, a gap that paint fills.
pub const TOUCHES: f64 = 0.2e-3;
/// How far beside the other part a place may be and still touch it, for what a round part drawn with flat faces leaves
/// out. If this were as much as the gap, a peg of 3 mm would stand on a third more than it does.
pub const BESIDE: f64 = 0.01e-3;

/// Whether there is one answer: at rest only when something is kept somewhere, or it would go on for ever.
pub fn has_answer(is_over_time: bool, is_kept: bool) -> bool {
    is_over_time || is_kept
}

/// Whether a stream enters through a place, and does not just run along it. `most` is what would if it came straight in.
pub fn comes_in(comes: f64, most: f64) -> bool {
    comes.abs() > 1e-6 * most
}

/// How a place of a study takes heat from the surface.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Takes {
    Film,
    Radiates,
    /// Only how warm it is at the start, which is no place on the surface.
    Starts,
    Other,
}

/// Places are found twice, because what radiates and what air passes are the same surface: once without what `leaves`,
/// and once without the other.
pub fn is_looked_for(how: Takes, leaves: Takes) -> bool {
    how != leaves && how != Takes::Starts
}

/// The number of one more kind of cube, when there are `many`. `None` when it has no number left.
pub fn next_kind(many: usize) -> Option<u8> {
    u8::try_from(many).ok()
}

/// Steps from a cube of one part to a cube that two parts share evenly, times two.
pub const BLENDS: usize = 16;

/// How many sixteenths of a cube go to the part that it has less of. 0 when that does not count.
pub fn blend(much: f64, less: f64) -> usize {
    ((BLENDS as f64 * less / (much + less)).round() as usize).min(BLENDS / 2)
}

/// How much of a triangle a place takes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Has {
    Whole,
    Nothing,
    /// To be halved.
    Part,
}

/// A piece that is small enough counts as what its middle is. A larger one is wholly in, wholly out, or halved.
pub fn has(is_all: bool, is_none: bool, is_small: bool, middle: impl FnOnce() -> bool) -> Has {
    match () {
        () if is_all => Has::Whole,
        () if is_none => Has::Nothing,
        () if !is_small => Has::Part,
        () if middle() => Has::Whole,
        () => Has::Nothing,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Whose {
    /// It is no surface at all.
    Nobodys,
    Places,
    /// It belongs to “all”, which is what nothing else takes.
    Rest,
}

pub fn whose(is_hidden: bool, is_taken: bool) -> Whose {
    match (is_hidden, is_taken) {
        (true, _) => Whose::Nobodys,
        (_, true) => Whose::Places,
        _ => Whose::Rest,
    }
}

/// Whether a piece of one part is hidden by another part that is looked at. Of two faces in one place that look the same
/// way, `is_first` says which part leaves it to the other.
pub fn is_hidden(is_touched: bool, is_inside: bool, is_flush: bool, is_first: bool) -> bool {
    is_touched || is_inside || (is_first && is_flush)
}

/// Whether two faces touch. `along` is 1 when they look the same way and -1 when they face each other, `gap` is the way
/// from one to the other, `beside` how much of it leads sideways, and `leans` how much of that is because they slant.
pub fn faces_touch(along: f64, gap: f64, beside: f64, leans: f64) -> bool {
    along < -0.5 && gap <= TOUCHES && beside <= BESIDE + 2.0 * leans
}

pub fn faces_are_flush(along: f64, gap: f64) -> bool {
    along > 0.99 && gap <= BESIDE
}

/// The ends of an edge in an order that does not depend on which triangle has it.
pub fn in_order(a: [f64; 2], b: [f64; 2]) -> ([f64; 2], [f64; 2]) {
    if (a[1], a[0]) <= (b[1], b[0]) { (a, b) } else { (b, a) }
}

/// Whether an edge goes from below a line to above it, or back.
pub fn spans(from: f64, to: f64, line: f64) -> bool {
    (from > line) != (to > line)
}

/// Whether a point is inside a triangle, by how many of its edges are crossed on the way out.
pub fn is_odd(crossed: usize) -> bool {
    crossed % 2 == 1
}

/// Air that dies out within so many swings, times 2 pi, does not ring.
pub const RINGS: f64 = 3.0;
/// And under this it does so for a moment only.
pub const RINGS_LONG: f64 = 10.0;

/// How a tone of the air in a hollow is heard.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heard {
    Not,
    /// For a moment, as in a bowl.
    Fades,
    Rings,
}

/// `lasts` is `None` when nothing goes out of the hollow. A number that is none is not heard.
pub fn heard(lasts: Option<f64>) -> Heard {
    match lasts {
        None => Heard::Rings,
        Some(lasts) if lasts >= RINGS_LONG => Heard::Rings,
        Some(lasts) if lasts >= RINGS => Heard::Fades,
        Some(_) => Heard::Not,
    }
}

/// Whether there is room for a grid with cubes half as large, of which there are eight times as many.
pub fn has_room_for_finer(needs: u64, room: u64) -> bool {
    needs.checked_mul(8).is_some_and(|needs| needs <= room)
}

/// Whether the last grid will do for tones, or ways to give way. Both of the last two grids have to show as many, `before`
/// and `now`, and the lowest may still be off by `enough`. Where none is found, a thin part may be hidden from coarse
/// grids, so it takes `grids` enough to believe that.
pub fn is_settled(before: Option<usize>, now: usize, lowest: Option<f64>, enough: f64, grids: usize) -> bool {
    before == Some(now) && if now == 0 { grids >= 3 } else { lowest.is_some_and(|off| off <= enough) }
}

/// Whether parts that are weighed one by one would weigh some place twice, because they reach into each other. Both are
/// volumes. What is no number is taken for yes, and then the parts are weighed on the grid, where a place counts once.
pub fn counts_twice(apart: f64, together: f64) -> bool {
    !(apart - together <= together / 512.0)
}

/// Whether water turns something back that leans. `arm` is how far to the side it pushes up, more than 0 when that turns it
/// back, and `None` when it sinks or water runs in. Rounding leaves up to `least` of an arm that is none.
pub fn turns_back(arm: Option<f64>, least: f64) -> bool {
    arm.is_some_and(|arm| arm > least)
}

/// Degrees between two angles that are tried, and how closely the last one is found.
const LEANS_BY: f64 = 10.0;
const LEANS_WITHIN: f64 = 0.5;

/// The next angle to try, when it comes back from every one tried up to `back`, and not from `lost`. `None` when they are
/// close enough, or when it comes back from upside down.
pub fn next_lean(back: f64, lost: Option<f64>) -> Option<f64> {
    match lost {
        None if back >= 180.0 => None,
        None => Some((back + LEANS_BY).min(180.0)),
        Some(lost) if lost - back <= LEANS_WITHIN => None,
        Some(lost) => Some((back + lost) / 2.0),
    }
}

/// How high a print is when it comes off the bed too soon, in metres, when nobody says: 2 mm, a tenth of a tall one, or half
/// of a thin one.
pub fn loose_at(high: f64) -> f64 {
    (high / 10.0).max(2e-3).min(high / 2.0)
}

/// How many layers of cubes a print has when it comes off the bed. `many` is how many cubes it would have with four, and
/// `most` how many are solved for. Four are good, two are rough, and one gives no estimate of how far off it is.
pub fn layers_until_loose(many: f64, most: f64) -> u32 {
    match () {
        () if many <= most => 4,
        () if many / 8.0 <= most => 2,
        () => 1,
    }
}

/// How many layers of cubes a print grows by at a time, so that it takes no more than `most` steps. The step to the height
/// at which it comes off the bed is one more.
pub fn grows_by(layers: u32, most: u32) -> u32 {
    layers.div_ceil(most.max(1)).max(1)
}

/// How much of the change from layers twice as thick is still to come, when the layers were `thick` and a printer's are
/// `real`. The change is even: half as thick, half as much.
pub fn still_to_come(thick: f64, real: f64) -> f64 {
    if thick > real { (thick - real) / thick } else { 0.0 }
}

/// The search for the least share of material that holds, in thousandths: which to try next when `fails` is too little and
/// `holds` is enough. `guess` is what the last answer makes likely. It ends when `holds` is as near to
/// its limits as was asked, or when the two are no further apart than one part in `fine` of it.
pub fn next_share(fails: u32, holds: u32, guess: u32, fine: u32, is_close: bool) -> Option<u32> {
    let near = (holds / fine.max(1)).max(1);
    if is_close || holds <= fails.saturating_add(near) {
        return None;
    }
    // A guess at an end would tell nothing new, and one near it little.
    let step = ((holds - fails) / 16).max(1);
    Some(guess.clamp(fails + step, holds - step))
}

/// Moments that are looked at of one swing to and fro. Between two of them no swing is more than 0.1% higher.
pub const TURNS: usize = 72;
/// Moments that a knock is followed for, at most.
pub const MOMENTS: usize = 20_000;

/// How far apart the moments of a knock are, in seconds, and how many of them. They are close enough for the fastest tone and
/// for the knock itself, and go on until the slowest tone has swung twice after it.
pub fn follows(seconds: f64, lowest: f64, highest: f64) -> (f64, usize) {
    let until = seconds + 2.0 / lowest;
    let step = (seconds / 100.0).min(1.0 / highest / 24.0).max(until / (MOMENTS - 1) as f64);
    (step, ((until / step).ceil() as usize + 1).clamp(2, MOMENTS))
}

/// The push at the peak of half a wave that takes this speed away in this time.
pub fn stops_with(speed: f64, seconds: f64) -> f64 {
    speed * std::f64::consts::PI / (2.0 * seconds)
}

/// By what share an answer may be off because of the tones that were not looked for. They have `missing` of the mass, and
/// were taken to follow at once, as if they swung endlessly fast. `ratio` is how fast it is shaken beside the last tone that
/// was looked for: the next one is no lower, so it does no more than that one would. `None` when it is shaken faster than
/// about that.
pub fn left_out(missing: f64, ratio: f64) -> Option<f64> {
    (ratio < 0.9).then(|| missing * (ratio * ratio / (1.0 - ratio * ratio)))
}

/// The same for one knock. Under half a wave nothing goes further than 1.77 times as far as it would if it followed at once.
pub fn left_out_of_a_knock(missing: f64) -> Option<f64> {
    (missing <= 1.0).then_some(0.77 * missing)
}

/// The damping of a part that is fixed to something, as a share of that at which it would not swing, when nobody says. What
/// holds it takes some of the swing too, so it is never less than 1%, which few metals reach by themselves.
pub fn usual_damping(of_material: f64) -> f64 {
    of_material.max(0.01)
}
