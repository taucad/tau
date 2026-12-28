//! Which model on a page of pictures turns, and when.
//!
//! One surface draws one model. Every other tile is a still picture, and so is that one once it has turned back.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SpinStage {
    /// Nothing is drawn.
    Still,
    /// It turns.
    Turning,
    /// It goes back to the side that its still picture shows.
    Returning,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct Spin {
    pub stage: SpinStage,
    /// The tile that the surface stands for, or stood for last.
    pub shown: u32,
    /// The tile that is to turn while the surface does not turn it: its model is being read.
    pub wanted: Option<u32>,
    /// That model is read, and waits for the one before it to turn back.
    pub is_ready: bool,
    /// The tile that was touched last. It goes on turning after the finger has gone.
    pub touched: Option<u32>,
    /// The tile that a pointer is on. It goes before the one that was touched.
    pub pointed: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SpinEvent {
    Touched { tile: u32 },
    /// A pointer has come over it.
    PointedAt { tile: u32 },
    /// The pointer has left it.
    PointedAway { tile: u32 },
    /// It is to stand still again, however it was started.
    LetGo { tile: u32 },
    /// Its model has been read.
    Ready { tile: u32 },
    /// The surface shows the side of the still picture again.
    Returned,
    /// It is out of sight, or cannot be drawn.
    Gone { tile: u32 },
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn spin_initial() -> Spin {
    Spin { stage: SpinStage::Still, shown: 0, wanted: None, is_ready: false, touched: None, pointed: None }
}

/// The tile that is to turn.
fn aim(spin: Spin) -> Option<u32> {
    spin.pointed.or(spin.touched)
}

/// The model of `wanted` is to be read whenever that becomes another tile, and no other is.
#[cfg_attr(not(kani), uniffi::export)]
pub fn spin_step(spin: Spin, event: SpinEvent) -> Spin {
    let without = |one: Option<u32>, tile| one.filter(|other| *other != tile);
    let after = match event {
        // The finger is newer than a pointer that rests somewhere.
        SpinEvent::Touched { tile } => Spin { touched: Some(tile), pointed: None, ..spin },
        SpinEvent::PointedAt { tile } => Spin { pointed: Some(tile), ..spin },
        SpinEvent::PointedAway { tile } => Spin { pointed: without(spin.pointed, tile), ..spin },
        SpinEvent::LetGo { tile } | SpinEvent::Gone { tile } => {
            Spin { touched: without(spin.touched, tile), pointed: without(spin.pointed, tile), ..spin }
        }
        SpinEvent::Ready { .. } | SpinEvent::Returned => spin,
    };
    match event {
        SpinEvent::Ready { tile } if spin.wanted == Some(tile) => {
            let ready = Spin { is_ready: true, ..spin };
            if spin.stage == SpinStage::Still { next(ready) } else { ready }
        }
        SpinEvent::Returned if spin.stage == SpinStage::Returning => next(spin),
        // It was on its way back already, and the one after it is known.
        SpinEvent::Gone { tile } if is_shown(spin, tile) && aim(after) == aim(spin) => next(after),
        SpinEvent::Gone { tile } if is_shown(spin, tile) => turn_to_aim(Spin { stage: SpinStage::Still, ..after }),
        _ if aim(after) == aim(spin) => after,
        _ => turn_to_aim(after),
    }
}

fn is_shown(spin: Spin, tile: u32) -> bool {
    spin.stage != SpinStage::Still && spin.shown == tile
}

/// Another tile is to turn from now on, or none.
fn turn_to_aim(spin: Spin) -> Spin {
    let free = Spin { wanted: None, is_ready: false, ..spin };
    match aim(spin) {
        Some(tile) if is_shown(spin, tile) => Spin { stage: SpinStage::Turning, ..free },
        wanted => Spin { wanted, ..turn_back(free) },
    }
}

fn turn_back(spin: Spin) -> Spin {
    if spin.stage == SpinStage::Turning { Spin { stage: SpinStage::Returning, ..spin } } else { spin }
}

/// The surface is free.
fn next(spin: Spin) -> Spin {
    match spin.wanted {
        Some(tile) if spin.is_ready => Spin { stage: SpinStage::Turning, shown: tile, wanted: None, is_ready: false, ..spin },
        _ => Spin { stage: SpinStage::Still, ..spin },
    }
}
