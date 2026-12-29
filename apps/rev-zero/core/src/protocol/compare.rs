//! Several versions of a model side by side, of which the person keeps one.

/// No tile is narrower or lower than this, or neither the model nor the words under it could be read.
pub const TILE: u32 = 180;
/// More of them side by side are too narrow to compare, however wide the window is.
pub const MOST_COLUMNS: u32 = 4;
/// More are never started: a person cannot weigh them, and each has a camera of its own.
pub const MOST_COMPARED: u32 = 32;

/// How the tiles share a window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Tiles {
    pub columns: u32,
    /// Of one tile. With more rows than the window has room for, the page scrolls.
    pub height: u32,
}

/// The shorter side of each of `count` tiles in this many columns. A model is framed by it.
pub fn tile_side(count: u32, width: u32, height: u32, columns: u32) -> u32 {
    let columns = columns.max(1);
    let (wide, high) = (width / columns, height / count.div_ceil(columns).max(1));
    if wide < high { wide } else { high }
}

/// The arrangement in which every model is as large as it can be, with all of them in sight. Where two are as good, the
/// one with more side by side. When that would be too small to see anything, as many side by side as can be read.
#[cfg_attr(not(kani), uniffi::export)]
pub fn compare_tiles(count: u32, width: u32, height: u32) -> Tiles {
    let count = count.clamp(1, MOST_COMPARED);
    let most = if count < MOST_COLUMNS { count } else { MOST_COLUMNS };
    let (mut best, mut readable) = (1, 1);
    for columns in 2..=MOST_COLUMNS {
        if columns > most {
            break;
        }
        if tile_side(count, width, height, columns) >= tile_side(count, width, height, best) {
            best = columns;
        }
        if width / columns >= TILE {
            readable = columns;
        }
    }
    if tile_side(count, width, height, best) >= TILE {
        return Tiles { columns: best, height: height / count.div_ceil(best) };
    }
    let high = height / count.div_ceil(readable);
    Tiles { columns: readable, height: if high > TILE { high } else { TILE } }
}

/// One version of the model that the person can keep. The main one is the first of the list and was started in none.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Candidate {
    /// The place in the list of the one it was started in, which is always before it.
    pub from: u32,
    /// Work can still land in it.
    pub is_open: bool,
    /// It is on the page, so the person has seen it and passed it over.
    pub is_seen: bool,
}

/// Whether one version leads to another: it is that one, or the other was started in it or in one that it leads to.
pub fn leads_to(all: &[Candidate], one: usize, to: usize) -> bool {
    let mut place = to;
    for _ in 0..all.len() {
        if place == one {
            return true;
        }
        match all.get(place) {
            Some(candidate) if place != 0 && (candidate.from as usize) < place => place = candidate.from as usize,
            _ => return false,
        }
    }
    false
}

/// Whether an idea is put away once the person has kept another: they saw it beside that one, and what they kept does not
/// go into it. The main one always stays, because every idea leads back to it, and so does whatever was not on the page.
pub fn is_passed_over(all: &[Candidate], kept: usize, idea: usize) -> bool {
    all.get(idea).is_some_and(|other| other.is_open && other.is_seen) && !leads_to(all, idea, kept)
}

/// [`is_passed_over`] for all of them: the places of those to put away, after the kept one was taken in.
#[cfg_attr(not(kani), uniffi::export)]
pub fn passed_over(all: Vec<Candidate>, kept: u32) -> Vec<u32> {
    (0..all.len()).filter(|idea| is_passed_over(&all, kept as usize, *idea)).map(|idea| idea as u32).collect()
}
