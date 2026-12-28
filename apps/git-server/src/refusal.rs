//! Why a request gets no answer, in the words tau-api and shipped clients know.

use tau_git_engine as engine;

#[derive(Debug)]
pub struct Refusal {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
    pub retry_after: Option<u64>,
    /// For the log only.
    pub cause: Option<String>,
}

impl Refusal {
    pub fn new(status: u16, code: &'static str, message: impl Into<String>) -> Self {
        Self { status, code, message: message.into(), retry_after: None, cause: None }
    }

    fn because(mut self, cause: impl ToString) -> Self {
        self.cause = Some(cause.to_string());
        self
    }

    pub fn raced() -> Self {
        Self::new(503, "GIT_PUSH_RACE_LOST", "Another push for this project committed first; retry.")
    }

    /// The same for one that does not exist and one that no branch leads to, so that the answer tells nobody more.
    pub fn no_version() -> Self {
        Self::new(404, "GIT_VERSION_NOT_FOUND", "This project has no such version or folder.")
    }

    pub fn deleted() -> Self {
        Self::new(410, "GIT_REPOSITORY_DELETED", "This project has been deleted.")
    }

    pub fn frozen() -> Self {
        let message = "This repository is being moved; retry in a moment.";
        Self { retry_after: Some(1), ..Self::new(429, "GIT_REPOSITORY_FROZEN", message) }
    }

    pub fn restarting(message: &str) -> Self {
        Self::new(503, "GIT_SERVICE_RESTARTING", message)
    }

    /// The bucket lacks something the manifest lists, or holds something else there.
    pub fn damaged(cause: impl ToString) -> Self {
        let message = "Tau: this project's cloud copy is damaged — it is missing data only an operator restore brings \
                       back; retrying will not help.";
        Self::new(500, "GIT_REPOSITORY_INCOMPLETE", message).because(cause)
    }

    pub fn failed(cause: impl ToString) -> Self {
        Self::new(500, "GIT_STORAGE_ERROR", "The storage service failed this request.").because(cause)
    }

    pub fn too_slow() -> Self {
        let message = "The push arrived too slowly and was abandoned; retry on a faster connection.";
        Self::new(408, "GIT_REQUEST_BODY_TOO_SLOW", message)
    }

    pub fn bad_read(message: &str) -> Self {
        Self::new(400, "GIT_READ_REFUSED", message)
    }
}

/// Of a stored repository: an object that should be there is not, or is not what it should be.
impl From<engine::Error> for Refusal {
    fn from(error: engine::Error) -> Self {
        Self::damaged(error)
    }
}

impl From<object_store::Error> for Refusal {
    fn from(error: object_store::Error) -> Self {
        Self::failed(error)
    }
}

impl From<tokio::task::JoinError> for Refusal {
    fn from(error: tokio::task::JoinError) -> Self {
        Self::failed(error)
    }
}

impl From<std::io::Error> for Refusal {
    fn from(error: std::io::Error) -> Self {
        Self::failed(error)
    }
}
