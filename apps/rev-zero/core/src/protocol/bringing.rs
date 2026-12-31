//! When the files of another version may be written into a project, and whose name a version of this device has.

/// How it stands with a project that something newer is to be written into.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct BringFacts {
    /// It may be open again elsewhere in the app, so its files are left alone.
    pub is_closed: bool,
    /// A finger is on a control, or the assistant changes the model.
    pub is_busy: bool,
    /// Saves on their way to the disk.
    pub saves: u32,
    /// Everything on the screen is in the files.
    pub is_saved: bool,
}

/// Whether what this device's other versions do not have may come in now. What is not saved yet becomes a version first,
/// where `keeps_unsaved` says that the store sees to that.
#[cfg_attr(not(kani), uniffi::export)]
pub fn may_bring(now: BringFacts, keeps_unsaved: bool) -> bool {
    !now.is_closed && !now.is_busy && now.saves == 0 && (now.is_saved || keeps_unsaved)
}

/// The name on a version. It goes wherever the project goes, so it is never the address of the account, which stands in
/// place of a name that was not given.
pub fn is_name_to_show(name: &[u8], address: &[u8]) -> bool {
    !name.is_empty() && !name.eq_ignore_ascii_case(address) && !name.contains(&b'@')
}
