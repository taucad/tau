//! What MuJoCo has a word for. Nothing here decides: these are the rows that `laws/takes.rs` hands a model by.
//!
//! A part in no row has no word at all. One in a row still has to stand with others as a joint, a tie or a tendon does, and
//! `words.rs` looks for that.

use crate::laws::{Also, By, Does, Row, Sees};

pub const TAKES: [Row; 8] = [
    Row { does: Does::Carries, sees: &[Sees::Place, Sees::Level], by: &[], also: &[Also::Several] },
    Row { does: Does::Answers, sees: &[Sees::Own, Sees::Apart, Sees::Along, Sees::Slope], by: &[By::Steady], also: &[Also::Sums] },
    // How awake a muscle is, which follows what it is told.
    Row { does: Does::Answers, sees: &[Sees::Own], by: &[By::Steady, By::Live, By::Reads], also: &[] },
    // Held within a greatest effort, or with a band of rest.
    Row { does: Does::AnswersBent, sees: &[Sees::Own, Sees::Apart, Sees::Along], by: &[By::Steady], also: &[Also::Sums] },
    Row { does: Does::Rubs, sees: &[Sees::Own, Sees::Apart, Sees::Along], by: &[By::Steady], also: &[Also::Several] },
    Row {
        does: Does::Bounds,
        sees: &[Sees::Own, Sees::Apart, Sees::Place, Sees::Distance, Sees::Along, Sees::Lean, Sees::Level],
        by: &[],
        also: &[Also::Several, Also::Sums, Also::LetsGo],
    },
    Row {
        does: Does::Gives,
        sees: &[Sees::Own, Sees::Apart, Sees::Place, Sees::Along, Sees::Level],
        by: &[By::Steady, By::Live, By::Reads],
        also: &[Also::Several, Also::Sums],
    },
    Row { does: Does::Sets, sees: &[Sees::Apart], by: &[By::Steady, By::Clock], also: &[Also::Several] },
];
