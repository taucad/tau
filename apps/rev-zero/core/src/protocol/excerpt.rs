//! Which parts of a model are shown when some of them stand alone.

/// Whether showing some parts alone makes a difference: some of what is seen is among them, and some is not.
pub fn stands_out(seen: impl IntoIterator<Item = bool>) -> bool {
    let (mut inside, mut outside) = (false, false);
    for is_among in seen {
        inside |= is_among;
        outside |= !is_among;
    }
    inside && outside
}

/// Whether a part of a new build is shown, after an older build whose parts stood alone.
///
/// `in_row`: all copies of one part stood alone, and that part is still there: whether this is one of its copies now.
/// `None` in every other case. So a part stays shown with every copy when there are more or fewer of them.
pub fn stays_shown(in_row: Option<bool>, was_shown: bool) -> bool {
    in_row.unwrap_or(was_shown)
}
