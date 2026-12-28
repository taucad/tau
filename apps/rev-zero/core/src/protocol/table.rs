//! How wide the columns of a table in an answer are, in points.
//!
//! A table has to be read on a phone, whose bubble is about 330 wide. Narrow columns, such as numbers, keep their width and
//! never break. What is left goes to the wide ones, whose words go on in a second line. No word is ever broken for it: when
//! not even the longest words fit side by side, the table keeps its size and is moved with a finger instead.

/// The widest a column gets in a table that is moved with a finger, and the most that one word may ask for. Less than any
/// phone has, so a whole column can always be seen.
pub const TABLE_COLUMN: u32 = 200;
/// More than any screen has. Wider is not told apart.
pub const TABLE_WIDEST: u32 = 4095;

/// What the words of one column ask for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct TableColumn {
    /// Its longest word.
    pub least: u32,
    /// Its longest line, unbroken.
    pub natural: u32,
}

/// How wide a column is when none may be wider than `most`.
pub fn column_width(column: TableColumn, most: u32) -> u32 {
    let least = column.least.min(TABLE_COLUMN);
    column.natural.min(most).max(least)
}

/// All columns together.
pub fn table_width(columns: &[TableColumn], most: u32) -> u32 {
    let mut sum = 0u32;
    for column in columns {
        sum = sum.saturating_add(column_width(*column, most));
    }
    sum
}

/// The widest that a column may be so that all of them fit into `width`, and nothing when even the longest words do not.
/// `width` is without the gaps between the columns.
pub fn widest_column(columns: &[TableColumn], width: u32) -> Option<u32> {
    if table_width(columns, 0) > width {
        return None;
    }
    // From the largest half down, so twelve steps for every width there is.
    let (mut most, mut step) = (0, (TABLE_WIDEST + 1) / 2);
    while step > 0 {
        if table_width(columns, most + step) <= width {
            most += step;
        }
        step /= 2;
    }
    Some(most)
}

/// The width of each column. Those of a table that does not fit stay as wide as they can be read, and it is moved.
#[cfg(not(kani))]
#[uniffi::export]
pub fn table_columns(columns: Vec<TableColumn>, width: u32) -> Vec<u32> {
    let most = widest_column(&columns, width).unwrap_or(TABLE_COLUMN);
    columns.into_iter().map(|column| column_width(column, most)).collect()
}

/// The least that all columns need side by side, without the gaps between them.
#[cfg(not(kani))]
#[uniffi::export]
pub fn table_least(columns: Vec<TableColumn>) -> u32 {
    table_width(&columns, 0)
}
