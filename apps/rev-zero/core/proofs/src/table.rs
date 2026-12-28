use crate::protocol::*;

/// The proofs are for tables of three columns. What they say of a column does not depend on how many there are.
fn any_columns() -> [ColumnWords; 3] {
    let columns: [ColumnWords; 3] = kani::any();
    for column in columns {
        kani::assume(column.least <= column.natural && column.natural <= 100_000);
    }
    columns
}

/// Whatever is in a table: it fits, or it is one that is moved with a finger. It is never cut.
#[kani::proof]
#[kani::unwind(14)]
fn a_table_fits_when_its_words_do() {
    let (columns, width) = (any_columns(), kani::any());
    match widest_column(&columns, width) {
        Some(most) => assert!(table_width(&columns, most) <= width),
        None => assert!(table_width(&columns, 0) > width),
    }
}

/// No room is left while a column still has to break its lines: one point more for the widest, and it would not fit.
#[kani::proof]
#[kani::unwind(14)]
fn no_room_is_wasted() {
    let (columns, width) = (any_columns(), kani::any());
    if let Some(most) = widest_column(&columns, width) {
        assert!(most == TABLE_WIDEST || table_width(&columns, most + 1) > width);
    }
}

/// Where every line fits as it is, none is broken.
#[kani::proof]
#[kani::unwind(14)]
fn what_fits_is_not_broken() {
    let (columns, width) = (any_columns(), kani::any());
    let natural = columns[0].natural + columns[1].natural + columns[2].natural;
    kani::assume(natural <= width && natural <= TABLE_WIDEST);
    let most = widest_column(&columns, width);
    assert!(most.is_some());
    for column in columns {
        assert!(column_width(column, most.unwrap_or(0)) == column.natural);
    }
}

/// In every table, also one that is moved: a column has room for its longest word, or for as much of it as a phone shows,
/// and none is wider than its longest line. And only the widest columns break their lines, so a number beside a sentence
/// stays whole.
#[kani::proof]
fn a_column_is_as_wide_as_its_words() {
    let ([one, other, _], most) = (any_columns(), kani::any());
    let (width, its) = (column_width(one, most), column_width(other, most));
    assert!(width >= one.least.min(TABLE_COLUMN) && width <= one.natural);
    if width < one.natural {
        assert!(width >= most && (its <= width || its <= other.least));
    }
}

/// A column of a table that is moved can be seen whole on the narrowest phone, whose bubble has 256.
#[kani::proof]
fn a_whole_column_is_seen() {
    assert!(column_width(kani::any(), TABLE_COLUMN) <= TABLE_COLUMN && TABLE_COLUMN < 256);
}
