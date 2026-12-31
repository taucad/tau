use crate::protocol::*;

fn any_shown() -> ShownProject {
    ShownProject { is_pinned: kani::any(), is_assembly: kani::any(), made: kani::any(), name: kani::any() }
}

fn any_place() -> ShownIn {
    if kani::any() { ShownIn::Page } else { ShownIn::Recents }
}

/// No project is lost: "all" has everyone, and each is either a single model or an assembly. At the side a project is among
/// the pinned ones or the recent ones, never in both.
#[kani::proof]
fn arranging_loses_no_project() {
    let (project, place) = (any_shown(), any_place());
    assert!(is_shown(project, ShownKind::All, ShownIn::Page));
    assert!(is_shown(project, ShownKind::Single, ShownIn::Page) != is_shown(project, ShownKind::Assembly, ShownIn::Page));
    assert!(is_shown(project, ShownKind::Pinned, ShownIn::Page) == project.is_pinned);
    assert!(is_shown(project, ShownKind::All, ShownIn::Recents) != project.is_pinned);
    for kind in [ShownKind::Pinned, ShownKind::Single, ShownKind::Assembly] {
        assert!(!is_shown(project, kind, place) || is_shown(project, ShownKind::All, place));
    }
}

/// Pinned ones come first in every order. Among the others the newest, or the first by name.
#[kani::proof]
fn arranging_puts_pinned_ones_first() {
    let (a, b) = (any_shown(), any_shown());
    for order in [ShownOrder::Changed, ShownOrder::Made, ShownOrder::Name] {
        if a.is_pinned && !b.is_pinned {
            assert!(shown_rank(a, order) < shown_rank(b, order));
        }
    }
    if a.is_pinned == b.is_pinned {
        assert!(shown_rank(a, ShownOrder::Changed) == shown_rank(b, ShownOrder::Changed));
        assert!((shown_rank(a, ShownOrder::Made) < shown_rank(b, ShownOrder::Made)) == (a.made > b.made));
        assert!((shown_rank(a, ShownOrder::Name) < shown_rank(b, ShownOrder::Name)) == (a.name < b.name));
    }
}
