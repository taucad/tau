//! Which pictures of a result stand in its row.

/// More than this nobody looks through, and each takes a moment to draw.
pub const CHECK_PICTURES: usize = 8;
/// So many of them go into one step of an assistant's work, which waits for each and may ask again and again.
pub const STEP_PICTURES: usize = 4;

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

/// The pictures of a result that a person sees in the step of the assistant that asked for it. The one that the assistant
/// itself is shown, of the field `first`, comes first. The others follow as they stand in the row.
#[cfg(not(kani))]
#[uniffi::export]
pub fn step_pictures(fields: &[CheckSeenOn], first: u32) -> Vec<CheckPictureOf> {
    step_row::<STEP_PICTURES>(fields, first).into_iter().flatten().collect()
}

/// The same for any number of places. Those that are left empty come last.
pub fn step_row<const ROOM: usize>(fields: &[CheckSeenOn], first: u32) -> [Option<CheckPictureOf>; ROOM] {
    let mut row = [None; ROOM];
    let mut taken = 0;
    if (first as usize) < fields.len() && ROOM > 0 {
        let seen = fields[first as usize];
        if seen.surface || seen.inside {
            row[0] = Some(CheckPictureOf { field: first, is_cut: !seen.surface });
            taken = 1;
        }
    }
    let shown = row[0];
    let all = check_row::<ROOM>(fields);
    let mut place = 0;
    while place < ROOM {
        if all[place].is_some() && all[place] != shown && taken < ROOM {
            row[taken] = all[place];
            taken += 1;
        }
        place += 1;
    }
    row
}
