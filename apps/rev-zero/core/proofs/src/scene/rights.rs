use crate::protocol::scene::*;

fn any_right() -> Right {
    match kani::any::<u8>() % 3 {
        0 => Right::Fork,
        1 => Right::Write,
        _ => Right::Close,
    }
}

fn any_row() -> Row {
    let view = if kani::any() { Some(View(kani::any())) } else { None };
    Row { actor: Actor(kani::any()), right: any_right(), view, gives: kani::any() }
}

/// Any table of up to two lines and up to one agent that ended, which has no line.
fn any_rights() -> Rights {
    let mut rights = Rights::default();
    for _ in 0..2 {
        if kani::any() {
            rights.rows.push(any_row());
        }
    }
    if kani::any() {
        let actor = Actor(kani::any());
        kani::assume(rights.rows.iter().all(|row| row.actor != actor));
        rights.ended.push(actor);
    }
    rights
}

/// A line that is written changes what it speaks of and nothing else, whatever the table said. An agent that ended gets
/// nothing (`Grant`, `Revoke`).
#[kani::proof]
#[kani::unwind(5)]
fn a_line_changes_what_it_speaks_of_and_nothing_else() {
    let (rights, row) = (any_rights(), any_row());
    let (actor, right, view) = (Actor(kani::any()), any_right(), View(kani::any()));
    let after = set_right(&rights, row);
    let ended = rights.ended.iter().any(|ended| *ended == row.actor);
    let spoken_of = actor == row.actor && right == row.right && (row.view.is_none() || row.view == Some(view));
    let expected = if actor == Actor::PERSON {
        true
    } else if spoken_of && !ended {
        row.gives
    } else {
        may(&rights, actor, right, view)
    };
    assert!(may(&after, actor, right, view) == expected);
}

/// An agent that was ended may do nothing, nobody else loses anything, and it stays so (`EndedLandsNothing`).
#[kani::proof]
#[kani::unwind(5)]
fn an_agent_that_ended_may_do_nothing_again() {
    let (rights, gone) = (any_rights(), Actor(kani::any()));
    kani::assume(gone != Actor::PERSON);
    let (actor, right, view) = (Actor(kani::any()), any_right(), View(kani::any()));
    let after = end_actor(&rights, gone);
    assert!(may(&after, actor, right, view) == (actor != gone && may(&rights, actor, right, view)));
    let later = set_right(&after, any_row());
    assert!(!may(&later, gone, right, view));
    assert!(later.ended.iter().any(|ended| *ended == gone));
}
