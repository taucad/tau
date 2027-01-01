//! The list as a table of comma-separated values that other programs open (docs/decisions/bill-of-materials.md,
//! D1032).
//!
//! `specs/bom-lean/Table.lean` has it for fields of any length, with the reader that it is held against. The words of a field
//! come from models and from parts that somebody else wrote, so a field may hold anything.

/// What a spreadsheet takes for the start of a formula.
fn starts_formula(byte: u8) -> bool {
    matches!(byte, b'=' | b'+' | b'-' | b'@')
}

/// A byte that draws nothing and can break a line or a field. The bytes of a letter outside ASCII are none of these.
fn is_control(byte: u8) -> bool {
    byte < 32 || byte == 127
}

/// Whether a field gets an apostrophe before it: it would begin as a formula, also behind spaces, or it begins with an
/// apostrophe, so that it can be told which fields have one.
pub fn bom_needs_guard(text: &[u8]) -> bool {
    let mut at = 0;
    while at < text.len() {
        // A control character is written as a space.
        let byte = if is_control(text[at]) { b' ' } else { text[at] };
        if byte != b' ' {
            return starts_formula(byte) || byte == b'\'';
        }
        at += 1;
    }
    false
}

/// Writes one field, byte by byte into `put`: in quotes, every quote in it twice, every control character as a space, and
/// guarded against being read as a formula.
pub fn bom_field(text: &[u8], mut put: impl FnMut(u8)) {
    put(b'"');
    if bom_needs_guard(text) {
        put(b'\'');
    }
    let mut at = 0;
    while at < text.len() {
        let byte = if is_control(text[at]) { b' ' } else { text[at] };
        if byte == b'"' {
            put(b'"');
        }
        put(byte);
        at += 1;
    }
    put(b'"');
}

/// Writes one row, with the end of line that the format asks for.
pub fn bom_row(fields: &[&[u8]], mut put: impl FnMut(u8)) {
    let mut at = 0;
    while at < fields.len() {
        if at > 0 {
            put(b',');
        }
        bom_field(fields[at], &mut put);
        at += 1;
    }
    put(b'\r');
    put(b'\n');
}

/// The first bytes of the file, by which a spreadsheet knows that its letters are UTF-8.
pub const BOM_TABLE_START: [u8; 3] = [0xEF, 0xBB, 0xBF];
