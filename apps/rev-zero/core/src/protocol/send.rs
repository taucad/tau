//! Sending a project's changes back to its repository on GitHub: when a branch there may be moved.
//!
//! A project remembers, for each branch it has to do with, the last version of it that its own work contains. Only
//! from exactly that version may the branch move, so nothing somebody else put there is ever lost. Where it stands at
//! another one, what others changed is brought into the project first.

/// What is known about the branch the changes go to, as GitHub says just before they are sent.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
pub struct BranchFacts {
    pub is_there: bool,
    /// It is a branch that was there before Rev0, such as the main one.
    pub is_shared: bool,
    /// The project has sent to it before, or was opened from it.
    pub is_known: bool,
    /// It stands at the last version of it that the project contains.
    pub is_unmoved: bool,
    /// It stands at a version that was being sent when the answer got lost.
    pub is_attempt: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
pub enum SendStep {
    /// Make the branch.
    Create,
    /// Move it on from where it stands.
    Move,
    /// What was sent before did arrive. Go on from there.
    Arrived,
    /// Somebody else has a branch of this name. Take another name.
    Rename,
    /// Somebody else changed it. Bring that into the project, and look again.
    Bring,
    /// It is not known what somebody else changed in it, so nothing is sent.
    Changed,
    /// A branch that was there before Rev0 is gone, and it is not for Rev0 to make it again.
    Gone,
}

#[cfg_attr(not(kani), uniffi::export)]
pub fn send_step(branch: BranchFacts) -> SendStep {
    match branch {
        BranchFacts { is_there: false, is_shared: true, .. } => SendStep::Gone,
        BranchFacts { is_there: false, .. } => SendStep::Create,
        BranchFacts { is_attempt: true, .. } => SendStep::Arrived,
        BranchFacts { is_known: true, is_unmoved: true, .. } => SendStep::Move,
        BranchFacts { is_known: true, .. } => SendStep::Bring,
        BranchFacts { is_shared: false, .. } => SendStep::Rename,
        _ => SendStep::Changed,
    }
}

/// The versions that the project's work goes on from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WorkGround<V> {
    /// The next change is made from this one.
    pub version: V,
    /// Its work contains this one too, and the version may not. The next change names both.
    pub also: Option<V>,
}

/// After what others put in a branch was brought into the project. `stand` is the last version of the branch that its work
/// contained, and `news` where the branch is now.
pub fn after_bringing<V: PartialEq>(ground: WorkGround<V>, stand: &V, news: V) -> WorkGround<V> {
    // What was behind the news goes on in it. Work that is in another branch does not.
    let also = if ground.version == *stand { ground.also } else { Some(ground.version) };
    WorkGround { version: news, also }
}

/// After a branch moved to `version`, which the project sent. `is_new` when that was made for this, and so names `also`.
pub fn after_sending<V>(ground: WorkGround<V>, version: V, is_new: bool) -> WorkGround<V> {
    WorkGround { version, also: if is_new { None } else { ground.also } }
}

/// What a file was before both sides changed it. `before` is the file in the branch when the project's work last contained
/// it, `sent` as the project sent it to another branch since, and `now` as the branch has it.
pub fn common<T: PartialEq>(before: T, sent: T, now: T) -> T {
    // The branch took in what was sent. Only what the project changed after that is new.
    if now == sent { now } else { before }
}

/// Whether a file of a repository is one that a model starts in, judged by its folder alone. Repositories hold much
/// that is no model, and a script is one only where the folder says so.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FolderFacts {
    /// It has a description of a Tau project.
    pub is_project: bool,
    /// It has a file with the name a model usually starts in.
    pub has_main: bool,
    /// How many files it has that can only be models.
    pub models: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FolderOffer {
    /// The folder is one project.
    Project,
    /// Each model in it can be opened.
    EachModel,
    Nothing,
}

/// `is_inside` means that a folder around it is a project already.
pub fn folder_offer(folder: FolderFacts, is_inside: bool) -> FolderOffer {
    match folder {
        FolderFacts { is_project: true, .. } | FolderFacts { has_main: true, .. } => FolderOffer::Project,
        FolderFacts { models: 0, .. } => FolderOffer::Nothing,
        _ if is_inside => FolderOffer::Nothing,
        _ => FolderOffer::EachModel,
    }
}
