//! Whose a project is, where else it is, and what is lost when it is deleted (D446).

/// The account whose cloud has a project, next to the one that is signed in here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum ProjectAccount {
    /// It is in no cloud.
    Nobody,
    /// The one that is signed in, and keeps its projects in the cloud.
    Owner,
    /// Another one, or nobody is signed in.
    Other,
}

/// Whether an open project is sent to the cloud of whoever is signed in. `is_taus` is whether it was made in Tau.
#[cfg_attr(not(kani), uniffi::export)]
pub fn goes_to_cloud(has_owner: bool, account: ProjectAccount, is_taus: bool) -> bool {
    has_owner && account != ProjectAccount::Other && !is_taus
}

/// Whether the cloud is asked to delete a project with the one here. `can_delete` is what the cloud says about it, and
/// missing for one that it does not list yet.
#[cfg_attr(not(kani), uniffi::export)]
pub fn is_deleted_in_cloud(account: ProjectAccount, can_delete: Option<bool>) -> bool {
    account == ProjectAccount::Owner && can_delete != Some(false)
}

/// What to do with a project of this device once the cloud says where it was made.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum MadeWhere {
    /// It is known already.
    Known,
    /// Tell the cloud that it was made here.
    Claim,
    /// It was made in Tau. Keep it, and do not show it.
    Hide,
    Show,
}

/// `is_ours` is what the cloud says, `came_from_there` whether the project has the id that its name there gives, and
/// `is_hidden` whether it is taken for one of Tau's here.
#[cfg_attr(not(kani), uniffi::export)]
pub fn made_where(is_ours: bool, came_from_there: bool, is_hidden: bool) -> MadeWhere {
    if !is_ours && !came_from_there {
        MadeWhere::Claim
    } else if is_ours && is_hidden {
        MadeWhere::Show
    } else if !is_ours && !is_hidden {
        MadeWhere::Hide
    } else {
        MadeWhere::Known
    }
}

/// What becomes of one project that is deleted.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum Deletion {
    /// It is nowhere else.
    Gone,
    /// It goes from the cloud and all devices.
    Everywhere,
    /// The cloud and other devices keep it.
    CloudKeeps,
    /// GitHub keeps what was sent there.
    GitHubKeeps,
}

/// `has_source` is whether it came from GitHub.
#[cfg_attr(not(kani), uniffi::export)]
pub fn deletion(account: ProjectAccount, can_delete: Option<bool>, has_source: bool) -> Deletion {
    if account != ProjectAccount::Nobody {
        if is_deleted_in_cloud(account, can_delete) { Deletion::Everywhere } else { Deletion::CloudKeeps }
    } else if has_source {
        Deletion::GitHubKeeps
    } else {
        Deletion::Gone
    }
}

/// What the person is told before they delete several projects at once.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum DeletionTold {
    /// The same becomes of all of them.
    Same { deletion: Deletion },
    /// Not the same, and something of it cannot be undone.
    Mixed,
}

/// With one project more. Begin with what becomes of the first.
#[cfg_attr(not(kani), uniffi::export)]
pub fn deletion_told(so_far: Option<DeletionTold>, next: Deletion) -> DeletionTold {
    match so_far {
        None => DeletionTold::Same { deletion: next },
        Some(DeletionTold::Same { deletion }) if deletion == next => DeletionTold::Same { deletion },
        Some(_) => DeletionTold::Mixed,
    }
}

/// Whether the question says that it cannot be undone.
pub fn says_final(told: DeletionTold) -> bool {
    told != DeletionTold::Same { deletion: Deletion::CloudKeeps }
}
