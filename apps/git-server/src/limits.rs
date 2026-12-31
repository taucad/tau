//! The numbers this server keeps to. They are those of `apps/libs/api-git-core/src/store/limits.ts`: both servers work
//! on the same stored files, so a sweep of one must spare what the other is still writing.

pub const MB: u64 = 1 << 20;

/// The largest file in a project.
pub const FILE_BYTES: u64 = 100 * MB;
/// All listed packs of one repository.
pub const REPOSITORY_BYTES: u64 = 1024 * MB;
/// How much further than its room a push is read, so that it is refused with a reason and a list of files.
pub const OVERRUN_BYTES: u64 = 64 * MB;
/// Everything in one pack together, unpacked.
pub const UNPACKED_BYTES: u64 = 16 * 1024 * MB;
/// `want` and `have` lines.
pub const NEGOTIATION_BYTES: u64 = 64 * MB;
pub const READ_BODY_BYTES: u64 = 9 * MB;
pub const PREVIEW_BYTES: u64 = MB;
/// The branches and options before a push's pack.
pub const COMMAND_BYTES: usize = 16 << 20;

/// With more listed packs than this, some are joined.
pub const PACKS: usize = 8;

/// The largest pack that travels in the manifest, and how much may travel there together. Everyone who reads the
/// manifest pays for it.
pub const CARRIED_BYTES: u64 = 64 << 10;
pub const ALL_CARRIED_BYTES: u64 = 128 << 10;

/// From the first stored byte of a push to its manifest.
pub const COMMIT_DEADLINE_MS: u64 = 5 * 60 * 1000;
/// How old a file no manifest ever listed must be before it is deleted. Much longer than the deadline.
pub const GRACE_MS: u64 = 24 * 60 * 60 * 1000;
/// How long what a manifest stopped listing is kept.
pub const RETENTION_MS: u64 = 30 * 24 * 60 * 60 * 1000;
/// Up to how much content packs are compressed anew when they are joined. It is all in memory for that time.
pub const REPACKED_BYTES: usize = 32 << 20;
/// What a question about a version may take, a long folder name included.
pub const QUESTION_BYTES: u64 = 64 << 10;
/// What a version sent for a link may take unpacked. Rev0 takes no more.
pub const VERSION_BYTES: usize = 50_000_000;

/// The artifacts of one project. They travel in the manifest, so everyone who reads it pays for them.
pub const ARTIFACTS: u64 = 100;
/// The files of one artifact, and what they take together.
pub const ARTIFACT_FILES: u64 = 200;
pub const ARTIFACT_BYTES: u64 = 50 * MB;
/// Bytes of its title and of its path.
pub const ARTIFACT_TITLE: usize = 200;
pub const ARTIFACT_PATH: usize = 1024;
