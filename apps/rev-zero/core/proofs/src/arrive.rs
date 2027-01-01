use crate::protocol::*;

/// A project's folder on this device, and what it knows of the cloud. A version is a number, and a newer one holds every
/// older one: the cloud's history only grows, and nothing here is this device's own. 0 is the empty start, which every
/// project has from the moment its folder is opened.
#[derive(Clone, Copy)]
struct Folder {
    /// The newest version here. There is always one.
    head: u8,
    /// The version whose files are being written.
    target: Option<u8>,
    /// The cloud's newest, as it was fetched.
    cloud: u8,
    /// The version that the files are. `None` while they are of two.
    files: Option<u8>,
}

impl Folder {
    /// As the app keeps it: the files are the newest version, unless another is noted.
    fn is_sound(&self) -> bool {
        self.head <= self.cloud
            && match self.target {
                None => self.files == Some(self.head),
                Some(target) => self.head <= target && target <= self.cloud,
            }
    }

    fn next(&self) -> ArrivalStep {
        arrival_step(self.target.is_some(), self.head >= self.cloud)
    }

    /// As `Versions::arrive` does it.
    fn after(self, step: ArrivalStep) -> Self {
        match step {
            ArrivalStep::Note => Self { target: Some(self.cloud), ..self },
            ArrivalStep::Write => {
                let written = self.target.unwrap();
                Self { head: written, files: Some(written), target: None, ..self }
            }
            ArrivalStep::Read => self,
        }
    }

    /// What is still to be done, at most.
    fn left(&self) -> u8 {
        match (self.target, self.head >= self.cloud) {
            (None, true) => 0,
            (Some(target), _) if target == self.cloud => 1,
            (None, false) => 2,
            (Some(_), _) => 3,
        }
    }
}

fn any_folder() -> Folder {
    let folder = Folder { head: kani::any(), target: kani::any(), cloud: kani::any(), files: kani::any() };
    kani::assume(folder.is_sound());
    folder
}

/// Nothing is said about a project before its files are the cloud's newest version. This is the state in the report of
/// 30 Dec 2026: a project was called one of a kind that Rev0 cannot open while no file of it had been written.
#[kani::proof]
fn a_project_is_read_only_when_all_of_it_is_here() {
    let folder = any_folder();
    if folder.next() == ArrivalStep::Read {
        assert!(folder.files == Some(folder.cloud));
        assert!(folder.target.is_none());
    }
    kani::cover!(folder.next() == ArrivalStep::Read && folder.cloud > 0);
}

/// A folder that was only just made is sound, whatever the cloud has.
#[kani::proof]
fn a_new_folder_is_sound() {
    let folder = Folder { head: 0, target: None, cloud: kani::any(), files: Some(0) };
    assert!(folder.is_sound());
    assert!(folder.cloud == 0 || folder.next() == ArrivalStep::Note);
}

/// Every step keeps the folder sound, also one that stops in the middle, and so does a newer version that is fetched
/// before the next try.
#[kani::proof]
fn a_stop_at_any_point_leaves_a_sound_folder() {
    let folder = any_folder();
    let step = folder.next();
    assert!(folder.after(step).is_sound());
    if step == ArrivalStep::Write {
        assert!(Folder { files: kani::any(), ..folder }.is_sound());
        // The newest version is named before the note goes.
        let written = folder.target.unwrap();
        assert!(Folder { head: written, files: Some(written), ..folder }.is_sound());
    }
    let newer: u8 = kani::any();
    kani::assume(newer >= folder.cloud);
    assert!(Folder { cloud: newer, ..folder }.is_sound());
}

/// From any sound folder the project is here after three steps at most, so a try never ends without an answer.
#[kani::proof]
fn every_arrival_ends() {
    let folder = any_folder();
    let step = folder.next();
    assert!(folder.left() <= 3);
    if step == ArrivalStep::Read {
        assert!(folder.left() == 0);
    } else {
        assert!(folder.after(step).left() < folder.left());
    }
}

/// A project that is here as a whole, described and with the file it starts in, opens, whatever its kind. And what is held
/// against one that does not open is true of the file it is said of.
#[kani::proof]
fn a_refusal_names_what_is_wrong() {
    let kind = if kani::any() { None } else { Some(any_kind()) };
    let (is_there, is_readable): (bool, bool) = (kani::any(), kani::any());
    match description_fault(is_there, is_readable) {
        None => assert!(is_there && is_readable),
        Some(ArrivalFault::Missing) => assert!(!is_there),
        Some(ArrivalFault::Unreadable) => assert!(is_there && !is_readable),
        Some(ArrivalFault::Foreign) => unreachable!(),
    }
    match start_fault(kind, is_there) {
        None => assert!(kind.is_some() && is_there),
        Some(ArrivalFault::Missing) => assert!(!is_there && kind.is_some()),
        Some(ArrivalFault::Foreign) => assert!(kind.is_none()),
        Some(ArrivalFault::Unreadable) => unreachable!(),
    }
}

fn any_kind() -> StartKind {
    match kani::any::<u8>() % 5 {
        0 => StartKind::Solids,
        1 => StartKind::Exact,
        2 => StartKind::Assembly,
        3 => StartKind::Lattice,
        _ => StartKind::Board,
    }
}

/// Whatever file the assistant may write a model in, a project can start in it on every device. Only the ending and the byte
/// before it count for either rule's answer about the kind, so names of up to 16 bytes stand for all.
#[kani::proof]
#[kani::stub(crate::protocol::part_may_write, crate::turns::any_may_write)]
#[kani::unwind(18)]
fn what_rev0_writes_it_opens() {
    let bytes: [u8; 16] = kani::any();
    let length: usize = kani::any();
    kani::assume(length <= bytes.len());
    let path = &bytes[..length];
    if names_model_file(path) {
        assert!(start_kind(path).is_some());
    }
    kani::cover!(names_model_file(path) && start_kind(path) == Some(StartKind::Lattice));
}

/// The starts the app names itself, and one of each kind among the examples.
#[kani::proof]
#[kani::unwind(20)]
fn every_kind_has_its_ending() {
    assert!(start_kind(b"main.scad") == Some(StartKind::Solids));
    assert!(start_kind(b"main.ts") == Some(StartKind::Exact));
    assert!(start_kind(b"assembly.usda") == Some(StartKind::Assembly));
    assert!(start_kind(b"main.tsx") == Some(StartKind::Assembly));
    assert!(start_kind(b"main.field") == Some(StartKind::Lattice));
    assert!(start_kind(b"main.circuit.json") == Some(StartKind::Board));
    assert!(start_kind(b"main.step").is_none());
    assert!(start_kind(b"tau.json").is_none());
}
