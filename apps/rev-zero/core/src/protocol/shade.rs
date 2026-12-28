//! The shade of a model in the room is worked out once for each change, a little with every picture.
//!
//! What a pixel costs is bounded by its shader, which has no loops (`scripts/shader_budget.py`). What a picture costs
//! besides is bounded here: no picture is asked for more than one share of one kind of work, whatever the model.

/// Triangles drawn towards one direction of the sky, in one picture.
pub const SHADE_TRIANGLES: u64 = 1 << 20;
/// Directions that the model is drawn from: `skyMost` in Sky.h.
pub const SHADE_DIRECTIONS: u64 = 24;
/// Rows of the picture that holds the grid, and how many of them one picture fills.
pub const SHADE_ROWS: u32 = 512;
pub const SHADE_ROWS_SHARE: u32 = 64;
pub const SHADE_COLUMNS: u32 = 1024;
/// Rows of the shadow on the floor, and how many of them one picture fills.
pub const SHADE_FLOOR: u32 = 320;
pub const SHADE_FLOOR_SHARE: u32 = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ShadeStage {
    Rest,
    /// The model is drawn from every direction.
    Draw,
    /// The light that reaches each cell of the grid is added up.
    Fill,
    Floor,
    /// All is done, and the next picture can show it.
    Ready,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ShadeWork {
    pub stage: ShadeStage,
    /// Of this stage's work.
    pub done: u64,
    /// All triangles that cast a shade.
    pub triangles: u64,
    /// The light has turned since the grid was begun.
    pub is_late: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ShadeEvent {
    /// Another shape, with so many triangles.
    Shape { triangles: u32 },
    /// The light comes from elsewhere.
    Light,
    /// A picture is about to be drawn.
    Picture,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ShadeEffect {
    None,
    /// Draw these triangles, counted through one direction after the other.
    Draw { from: u64, count: u64 },
    /// Fill these rows of the grid. Its light is the one there is at row 0.
    Fill { from: u32, count: u32 },
    Floor { from: u32, count: u32 },
    /// Show what was made.
    Show,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ShadeStep {
    pub next: ShadeWork,
    pub effect: ShadeEffect,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn shade_initial() -> ShadeWork {
    ShadeWork { stage: ShadeStage::Rest, done: 0, triangles: 0, is_late: false }
}

/// How much work a stage has. A model with nothing solid still has its old shade wiped.
pub(crate) fn shade_total(work: &ShadeWork) -> u64 {
    match work.stage {
        ShadeStage::Rest | ShadeStage::Ready => 0,
        ShadeStage::Draw => work.triangles.max(1) * SHADE_DIRECTIONS,
        ShadeStage::Fill => SHADE_ROWS as u64,
        ShadeStage::Floor => SHADE_FLOOR as u64,
    }
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn shade_step(work: ShadeWork, event: ShadeEvent) -> ShadeStep {
    let begin = |stage| ShadeWork { stage, done: 0, ..work };
    let (next, effect) = match (event, work.stage) {
        (ShadeEvent::Shape { triangles }, _) => {
            (ShadeWork { stage: ShadeStage::Draw, done: 0, triangles: triangles as u64, is_late: false }, ShadeEffect::None)
        }
        (ShadeEvent::Light, ShadeStage::Rest) => (begin(ShadeStage::Fill), ShadeEffect::None),
        // The grid has not been begun, and will take the light as it is then.
        (ShadeEvent::Light, ShadeStage::Draw) => (work, ShadeEffect::None),
        (ShadeEvent::Light, _) if work.stage == ShadeStage::Fill && work.done == 0 => (work, ShadeEffect::None),
        // What was begun is shown first, so that a light which never rests is still followed.
        (ShadeEvent::Light, _) => (ShadeWork { is_late: true, ..work }, ShadeEffect::None),
        (ShadeEvent::Picture, ShadeStage::Rest) => (work, ShadeEffect::None),
        (ShadeEvent::Picture, ShadeStage::Ready) => {
            let stage = if work.is_late { ShadeStage::Fill } else { ShadeStage::Rest };
            (ShadeWork { is_late: false, ..begin(stage) }, ShadeEffect::Show)
        }
        (ShadeEvent::Picture, stage) => {
            let share = match stage {
                ShadeStage::Draw => SHADE_TRIANGLES,
                ShadeStage::Fill => SHADE_ROWS_SHARE as u64,
                _ => SHADE_FLOOR_SHARE as u64,
            };
            let count = share.min(shade_total(&work).saturating_sub(work.done));
            let done = work.done + count;
            let next = if done < shade_total(&work) {
                ShadeWork { done, ..work }
            } else {
                begin(match stage {
                    ShadeStage::Draw => ShadeStage::Fill,
                    ShadeStage::Fill => ShadeStage::Floor,
                    _ => ShadeStage::Ready,
                })
            };
            let effect = match stage {
                ShadeStage::Draw => ShadeEffect::Draw { from: work.done, count },
                ShadeStage::Fill => ShadeEffect::Fill { from: work.done as u32, count: count as u32 },
                _ => ShadeEffect::Floor { from: work.done as u32, count: count as u32 },
            };
            (next, effect)
        }
    };
    ShadeStep { next, effect }
}

/// The cells of the grid laid over a model, and how many of its layers lie side by side in the picture that holds it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct ShadeGrid {
    /// Cells along the model's longest side, without the rim.
    pub longest: u32,
    pub across: u32,
    pub deep: u32,
    pub layers: u32,
    pub columns: u32,
}

/// Cells beyond the model on both sides together. A point is looked up a cell and a half off its surface.
pub const SHADE_RIM: u32 = 4;
/// A side as long as the longest.
pub const SHADE_WHOLE: u32 = 4096;

/// A grid of so many cells along the longest side. The other sides are in 4096ths of it.
pub(crate) fn shade_laid(longest: u32, x: u32, y: u32, z: u32) -> ShadeGrid {
    let cells = |side: u32| (side.min(SHADE_WHOLE) * longest).div_ceil(SHADE_WHOLE) + SHADE_RIM;
    let across = cells(x);
    ShadeGrid { longest, across, deep: cells(y), layers: cells(z), columns: SHADE_COLUMNS / across }
}

/// Every layer has a place of its own in the picture that holds them.
pub(crate) fn shade_fits(grid: &ShadeGrid) -> bool {
    grid.layers <= grid.columns * (SHADE_ROWS / grid.deep)
}

/// This always fits.
pub(crate) const SHADE_COARSEST: u32 = 60;

/// The finest grid that fits.
#[cfg_attr(not(kani), uniffi::export)]
pub fn shade_grid(x: u32, y: u32, z: u32) -> ShadeGrid {
    [240, 208, 180, 156, 136, 118, 104, 92, 82, 74]
        .into_iter()
        .map(|longest| shade_laid(longest, x, y, z))
        .find(shade_fits)
        .unwrap_or_else(|| shade_laid(SHADE_COARSEST, x, y, z))
}
