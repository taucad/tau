//! The account's list of devices, GitHub's marks and what stands in the way of a link, in names and words.
//!
//! Nothing here decides: the rules are in `protocol/signatures.rs` and `protocol/github.rs`.

use crate::protocol::{DeviceStanding, GitHubMark, standing_among};
use crate::version::{VersionFinding, VersionObstacle};

/// A device on the account's list.
#[derive(uniffi::Record, Clone, Debug)]
pub struct ListedDevice {
    pub id: String,
    pub is_removed: bool,
}

#[uniffi::export]
pub fn device_standing(list: Vec<ListedDevice>, own: String) -> DeviceStanding {
    standing_among(list.iter().filter(|device| device.id == own).map(|device| device.is_removed))
}

/// The places of the others that are still on the list. There is nothing left to do with one that was removed.
#[uniffi::export]
pub fn other_devices(list: Vec<ListedDevice>, own: String) -> Vec<u32> {
    (0u32..).zip(&list).filter(|(_, device)| device.id != own && !device.is_removed).map(|(place, _)| place).collect()
}

/// As Tau names it. `None` for a name from a newer Tau, so that nothing is signed then.
#[uniffi::export]
pub fn github_mark_named(name: String) -> Option<GitHubMark> {
    match name.as_str() {
        "on" => Some(GitHubMark::On),
        "permission" => Some(GitHubMark::Permission),
        "address" => Some(GitHubMark::Address),
        "deleted" => Some(GitHubMark::Deleted),
        _ => None,
    }
}

/// GitHub's own address for an account, which shows nothing private.
#[uniffi::export]
pub fn github_mail(login: String, subject: Option<i64>) -> String {
    let number = subject.map(|number| format!("{number}+")).unwrap_or_default();
    format!("{number}{login}@users.noreply.github.com")
}

/// Why a project behind a link does not open.
#[derive(uniffi::Enum, Clone, Debug, PartialEq, Eq)]
pub enum LinkTrouble {
    Missing,
    Busy,
    Unreachable,
    NoModel,
    Obstructed { finding: VersionFinding },
}

/// The same for the person.
#[uniffi::export]
pub fn link_trouble_words(trouble: LinkTrouble) -> String {
    let finding = match trouble {
        LinkTrouble::Missing => return "This version is not on GitHub, or its repository is private.".into(),
        LinkTrouble::Busy => return "GitHub has had too many requests from this network. Try again in a few minutes.".into(),
        LinkTrouble::Unreachable => return "GitHub could not be reached. Try again.".into(),
        LinkTrouble::NoModel => return "This project is made in a way that Rev0 cannot open yet.".into(),
        LinkTrouble::Obstructed { finding } => finding,
    };
    let path = finding.path;
    match finding.obstacle {
        VersionObstacle::OtherRepository => format!("“{path}” belongs to another repository, so this project cannot be opened from a link."),
        VersionObstacle::Pointer => format!("“{path}” only points at another file, so this project cannot be opened from a link."),
        VersionObstacle::LargeFile => format!("“{path}” is kept outside the project's versions, so this project cannot be opened from a link yet."),
        VersionObstacle::Name => "A file in this project has a name that cannot be used here.".into(),
        VersionObstacle::SameName => "Two files in this project have the same name but for capital letters, so it cannot be opened here.".into(),
        VersionObstacle::TooMany => "This project has too many files to open from a link.".into(),
    }
}
