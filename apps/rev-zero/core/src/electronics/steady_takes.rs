//! What the steady solver of circuits has a word for. Nothing here decides: these are the rows that `laws/takes.rs` hands a
//! model by, as MuJoCo's are in `world/mjcf/takes.rs`.
//!
//! It takes what resists in a line, passes on, gives or sets. A part that carries, which a capacitor is, one with a curve,
//! which a diode's own law is, and one that lets go or comes later are in no row. `steady.rs` still looks at the numbers: a row
//! does not say whether a line is one of rates.

use crate::laws::{Also, By, Does, Row, Sees};

pub const TAKES: [Row; 5] = [
    Row { does: Does::Answers, sees: &[Sees::Own], by: &[By::Steady], also: &[] },
    Row { does: Does::Passes, sees: &[Sees::Own], by: &[By::Steady], also: &[Also::Several, Also::Sums] },
    Row { does: Does::Gives, sees: &[Sees::Own], by: &[By::Steady], also: &[Also::Several, Also::Sums] },
    Row { does: Does::Sets, sees: &[Sees::Own], by: &[By::Steady, By::Clock], also: &[Also::Several, Also::Sums] },
    // The ground.
    Row { does: Does::Bounds, sees: &[Sees::Own], by: &[], also: &[] },
];
