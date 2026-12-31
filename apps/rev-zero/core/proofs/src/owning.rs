use crate::protocol::*;

/// Whatever the assistant may write is the model's: it is read back when the project is opened, and goes to every device.
/// Longer names add only more of the same letters.
#[kani::proof]
#[kani::unwind(17)]
fn what_the_assistant_writes_is_kept() {
    let bytes: [u8; 10] = kani::any();
    let length: usize = kani::any();
    kani::assume(length <= bytes.len());
    let path = &bytes[..length];
    kani::assume(names_model_file(path));
    assert!(file_owner(path) == FileOwner::Model);
}

/// Nothing that is hidden is read as a part of the model, whatever it is called.
#[kani::proof]
#[kani::unwind(17)]
fn hidden_files_are_not_the_models() {
    let bytes: [u8; 10] = kani::any();
    let length: usize = kani::any();
    kani::assume(length > 0 && length <= bytes.len() && bytes[0] == b'.');
    assert!(file_owner(&bytes[..length]) != FileOwner::Model);
}

/// What the app keeps for itself stays on the device, with everything in it.
#[kani::proof]
#[kani::unwind(24)]
fn the_apps_own_files_stay() {
    assert!(file_owner(b".rev0/project.json") == FileOwner::Device);
    assert!(file_owner(b".agents/team.json") == FileOwner::Device);
    assert!(file_owner(b".context/plan.pdf") == FileOwner::Device);
    assert!(file_owner(b".scene/log") == FileOwner::Device);
    assert!(file_owner(b"project.json") == FileOwner::Device);
    assert!(file_owner(b"thumbnail.png") == FileOwner::Device);
    assert!(file_owner(b"turntable.plist") == FileOwner::Device);
    assert!(file_owner(b"tile.plist") == FileOwner::Device);
    assert!(file_owner(b".git/config") == FileOwner::Device);
    assert!(file_owner(b".tau/scene/main.usda") == FileOwner::Device);
}

/// The Finder and Git leave the same names in the folders of the model.
#[kani::proof]
#[kani::unwind(20)]
fn notes_of_the_finder_are_nobodys() {
    assert!(file_owner(b".DS_Store") == FileOwner::Device);
    assert!(file_owner(b"parts/.DS_Store") == FileOwner::Device);
    assert!(file_owner(b"parts/.git/HEAD") == FileOwner::Device);
}

/// What describes the project goes with it, and is no part of the model. A file of the same name further in is one.
#[kani::proof]
#[kani::unwind(30)]
fn the_description_goes_with_the_project() {
    assert!(file_owner(b"tau.json") == FileOwner::Project);
    assert!(file_owner(b".tau/parameters/main.json") == FileOwner::Project);
    assert!(file_owner(b".gitignore") == FileOwner::Project);
    assert!(file_owner(b"parts/tau.json") == FileOwner::Model);
    assert!(file_owner(b"reports/strength/report.md") == FileOwner::Model);
}
