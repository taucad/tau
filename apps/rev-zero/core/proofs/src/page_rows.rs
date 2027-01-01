use crate::protocol::*;

/// A page shows its rows whenever it has one, whatever else is known. So the words for an empty page, and the wheel, never
/// share a page with a row.
#[kani::proof]
fn an_empty_page_has_no_rows() {
    let (rows, is_looking): (u32, bool) = kani::any();
    let fill = page_fill(rows, is_looking);
    assert!((fill == PageFill::Rows) == (rows > 0));
    // It never says that there is nothing before that is known.
    assert!(fill != PageFill::Nothing || !is_looking);
}

/// The same for the parts, whose rows come from different places: the page is called empty exactly when not one row stands
/// in it. A model that was built always has rows, also when it is in one piece.
#[kani::proof]
#[kani::unwind(9)]
fn no_parts_means_no_rows() {
    let facts: PartsFacts = kani::any();
    let rows = parts_rows(facts);
    let any = rows.news || rows.things || rows.weight || rows.parts || rows.steps || rows.says_one_piece || rows.adds;
    assert!((rows.fill == PageFill::Nothing) == !any);
    assert!((rows.fill == PageFill::Rows) == any);
    assert!(!facts.has_model || any);
}

/// That it is in one piece is said of a model that was built, and never beside parts or steps.
#[kani::proof]
#[kani::unwind(9)]
fn one_piece_is_said_of_one_piece() {
    let facts: PartsFacts = kani::any();
    let rows = parts_rows(facts);
    if rows.says_one_piece {
        assert!(facts.has_model && !facts.can_have_steps && !rows.parts && !rows.steps);
    }
    // There is one button for another thing at most.
    assert!(!(rows.things && rows.adds));
}

/// Under the bar there is as much room as between two groups, whatever comes first.
#[kani::proof]
fn the_top_is_as_wide_as_between_groups() {
    let piece: PagePiece = kani::any();
    assert!(seen_above(None, piece) == APART);
    assert!(seen_above(None, piece) == seen_above(Some(PagePiece::Row), PagePiece::Heading));
}

/// A heading stands nearer to its own rows than to those above it, and rows are not further from each other than from their
/// heading.
#[kani::proof]
fn a_heading_belongs_to_what_is_below_it() {
    let to_its_rows = seen_above(Some(PagePiece::Heading), PagePiece::Row);
    assert!(to_its_rows < seen_above(Some(PagePiece::Row), PagePiece::Heading));
    assert!(seen_above(Some(PagePiece::Row), PagePiece::Row) <= to_its_rows);
}

/// Two things at one spot that are both where they belong are level, whatever each is and however high: a wheel with the
/// arrow beside it, and a wheel with the sign that takes its place.
#[kani::proof]
fn what_shares_a_spot_is_level() {
    let (spot, a, b): (RowSpot, Reach, Reach) = (kani::any(), kani::any(), kani::any());
    let (row, line): (Reach, Reach) = (kani::any(), kani::any());
    let most = i64::from(kani::any::<u8>());
    kani::assume(off_by(spot, a, row, line).abs() <= most && off_by(spot, b, row, line).abs() <= most);
    assert!((a.middle() - b.middle()).abs() / 2 <= 2 * most + 1);
}

/// However many lines the words have, a mark stays where it is, and what is at the end goes down by half of what was added.
#[kani::proof]
fn more_lines_move_only_the_end() {
    let (piece, row, line): (Reach, Reach, Reach) = (kani::any(), kani::any(), kani::any());
    let more: u16 = kani::any();
    kani::assume(row.bottom <= i32::MAX - i32::from(more));
    let longer = Reach { top: row.top, bottom: row.bottom + i32::from(more) };
    assert!(off_by(RowSpot::Mark, piece, longer, line) == off_by(RowSpot::Mark, piece, row, line));
    let moved = off_by(RowSpot::End, piece, row, line) - off_by(RowSpot::End, piece, longer, line);
    assert!((moved - i64::from(more) / 2).abs() <= 1);
}
