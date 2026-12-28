use crate::protocol::*;

/// One state of a project, as small as the rules can tell states apart: the file the model starts in, and the rest by a
/// number that stands for its contents.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Project {
    /// 0 or 1: the start is one of two files.
    start: usize,
    values: u8,
    talk: u8,
}

/// A folder. What is missing is `None`.
#[derive(Clone, Copy)]
struct Folder {
    /// The two files a model can start in.
    models: [bool; 2],
    /// The values of each.
    values: [Option<u8>; 2],
    /// The start that `tau.json` names.
    manifest: Option<usize>,
    talk: Option<u8>,
    /// The form of the record.
    form: Option<u32>,
    /// The former record, with all of the project.
    former: Option<Project>,
}

fn any_project() -> Project {
    let start: usize = kani::any();
    kani::assume(start < 2);
    Project { start, values: kani::any(), talk: kani::any() }
}

/// As the app reads it. `None` when it cannot be opened.
fn read(folder: &Folder) -> Option<Project> {
    let project = match project_reading(folder.form) {
        ProjectReading::Former => folder.former?,
        ProjectReading::Parts => {
            let start = folder.manifest?;
            // Without a file of values the model has its own, which are 0 here.
            Project { start, values: folder.values[start].unwrap_or(0), talk: folder.talk.unwrap_or(0) }
        }
        ProjectReading::Newer => return None,
    };
    folder.models[project.start].then_some(project)
}

/// As the app writes one part.
fn write(folder: &mut Folder, part: ProjectPart, new: Project) {
    match part {
        ProjectPart::Model => folder.models[new.start] = true,
        ProjectPart::Values => folder.values[new.start] = (new.values != 0).then_some(new.values),
        ProjectPart::Manifest => folder.manifest = Some(new.start),
        ProjectPart::Conversation => folder.talk = Some(new.talk),
        ProjectPart::Record => folder.form = Some(project_form()),
        ProjectPart::Leftovers => {
            folder.models[1 - new.start] = false;
            folder.values[1 - new.start] = None;
            folder.former = None;
        }
    }
}

/// Any folder that holds `old`, with whatever a save that did not end has left beside it.
fn any_folder(old: Project) -> Folder {
    let folder = Folder {
        models: kani::any(),
        values: kani::any(),
        manifest: if kani::any() { Some(any_project().start) } else { None },
        talk: kani::any(),
        form: kani::any(),
        former: if kani::any() { Some(any_project()) } else { None },
    };
    kani::assume(read(&folder) == Some(old));
    folder
}

/// Write `new` until the app stops, after any number of parts.
fn save(folder: &mut Folder, new: Project) -> bool {
    let parts: u8 = kani::any();
    let mut part = next_part(None);
    let mut written = 0;
    while let Some(now) = part {
        if written == parts {
            return false;
        }
        write(folder, now, new);
        written += 1;
        part = next_part(Some(now));
    }
    true
}

/// A project in the former record is all there wherever the save that takes it apart stops: as it was, or as it is now.
#[kani::proof]
#[kani::unwind(8)]
fn a_project_from_before_is_never_half_moved() {
    let (old, new) = (any_project(), any_project());
    let mut folder = any_folder(old);
    kani::assume(folder.form.is_none());
    let ended = save(&mut folder, new);
    let found = read(&folder);
    assert!(found == Some(old) || found == Some(new));
    assert!(!ended || found == Some(new));
    kani::cover!(!ended && found == Some(new));
}

/// Wherever a save stops, the project opens. Each part is the old or the new one, and the values are those of the file the
/// model starts in. The next save starts from such a folder, so this holds for any number of them.
#[kani::proof]
#[kani::unwind(8)]
fn a_save_that_stops_leaves_a_project_that_opens() {
    let (old, new) = (any_project(), any_project());
    let mut folder = any_folder(old);
    let ended = save(&mut folder, new);
    let found = read(&folder);
    assert!(found.is_some());
    if let Some(found) = found {
        assert!(found.start == old.start || found.start == new.start);
        assert!(found.talk == old.talk || found.talk == new.talk);
        // The values never come from the other file.
        assert!(found.values == new.values || (found.start == old.start && found.values == old.values));
        assert!(!ended || found == new);
    }
}

/// Every part is written once.
#[kani::proof]
#[kani::unwind(8)]
fn a_save_writes_every_part_once() {
    let mut seen = [0u8; 6];
    let mut part = next_part(None);
    while let Some(now) = part {
        seen[now as usize] += 1;
        part = next_part(Some(now));
    }
    assert!(seen == [1; 6]);
}

/// What this version writes it reads, and what a newer one wrote it leaves alone.
#[kani::proof]
fn a_newer_form_is_left_alone() {
    assert!(project_reading(Some(project_form())) == ProjectReading::Parts);
    let form: u32 = kani::any();
    if form > project_form() {
        assert!(project_reading(Some(form)) == ProjectReading::Newer);
    }
}
