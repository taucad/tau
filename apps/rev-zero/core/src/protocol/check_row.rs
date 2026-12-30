//! Which pictures of a result stand in its row.

/// More than this nobody looks through, and each takes a moment to draw.
pub const CHECK_PICTURES: usize = 8;

/// One picture: which of the fields, and whether the model is cut open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct CheckPictureOf {
    pub field: u32,
    pub is_cut: bool,
}

/// What a field can be seen on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct CheckSeenOn {
    pub surface: bool,
    pub inside: bool,
}

/// Every field once, on the surface when it is there and else in a cut. What room is left goes to the cuts of the others.
/// Both are in the order of the fields, which has the most telling first.
#[cfg(not(kani))]
#[uniffi::export]
pub fn check_pictures(fields: &[CheckSeenOn]) -> Vec<CheckPictureOf> {
    check_row::<CHECK_PICTURES>(fields).into_iter().flatten().collect()
}

/// The same for any number of places. Those that are left empty come last.
pub fn check_row<const ROOM: usize>(fields: &[CheckSeenOn]) -> [Option<CheckPictureOf>; ROOM] {
    let mut row = [None; ROOM];
    let mut taken = 0;
    let mut round = 0;
    while round < 2 {
        let mut field = 0;
        while field < fields.len() {
            let seen = fields[field];
            let (is_wanted, is_cut) = if round == 0 { (seen.surface || seen.inside, !seen.surface) } else { (seen.surface && seen.inside, true) };
            if is_wanted && taken < ROOM {
                row[taken] = Some(CheckPictureOf { field: field as u32, is_cut });
                taken += 1;
            }
            field += 1;
        }
        round += 1;
    }
    row
}
