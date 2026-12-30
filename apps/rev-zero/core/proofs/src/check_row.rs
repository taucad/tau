use crate::protocol::*;

/// No picture is of nothing, none is there twice, and a field is left out only when the row is full. For rows of three
/// and up to four fields; the rule does the same for each field, whatever their number.
#[kani::proof]
#[kani::unwind(6)]
#[kani::solver(cadical)]
fn a_row_shows_every_result_it_has_room_for() {
    const ROOM: usize = 3;
    let all: [CheckSeenOn; 4] = kani::any();
    let fields = &all[..crate::any_below(5)];
    let row = check_row::<ROOM>(fields);

    let (one, other) = (crate::any_below(ROOM), crate::any_below(ROOM));
    if let Some(picture) = row[one] {
        let seen = fields[picture.field as usize];
        assert!(if picture.is_cut { seen.inside } else { seen.surface });
        assert!(one == other || row[other] != Some(picture));
        // No gap before it.
        assert!(other > one || row[other].is_some());
    }
    if !fields.is_empty() {
        let field = crate::any_below(fields.len());
        let is_there = row.iter().flatten().any(|picture| picture.field as usize == field);
        let is_seen = fields[field].surface || fields[field].inside;
        assert!(!is_there || is_seen);
        assert!(is_there || !is_seen || row[ROOM - 1].is_some());
    }
}

/// What the assistant was shown is what the person sees first, whichever field that is of. No picture is of nothing, none
/// is there twice, and one of the results' row is missing only when there is no room. Bounds as above.
#[kani::proof]
#[kani::unwind(6)]
#[kani::solver(cadical)]
fn a_person_sees_first_what_the_assistant_saw() {
    const ROOM: usize = 3;
    let all: [CheckSeenOn; 4] = kani::any();
    let fields = &all[..crate::any_below(5)];
    let first: u32 = kani::any();
    let row = step_row::<ROOM>(fields, first);

    if (first as usize) < fields.len() && (fields[first as usize].surface || fields[first as usize].inside) {
        let picture = row[0].unwrap();
        assert!(picture.field == first && picture.is_cut == !fields[first as usize].surface);
    }
    let (one, other) = (crate::any_below(ROOM), crate::any_below(ROOM));
    if let Some(picture) = row[one] {
        let seen = fields[picture.field as usize];
        assert!(if picture.is_cut { seen.inside } else { seen.surface });
        assert!(one == other || row[other] != Some(picture));
        assert!(other > one || row[other].is_some());
    }
    if let Some(picture) = check_row::<ROOM>(fields)[one] {
        assert!(row.contains(&Some(picture)) || row[ROOM - 1].is_some());
    }
}
