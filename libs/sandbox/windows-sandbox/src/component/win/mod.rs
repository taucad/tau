//! The component's Windows code: the runner, `setup`, `revoke` and `plan`, beside the shared helpers under the names
//! they use (`super::util`, ...).

#[allow(unused_imports)]
pub use tau_windows_sandbox::win::{
    container, dpapi, firewall, job, lowbox, pipe, profile, record, sid, util, volume, wfp,
};

pub mod account;
pub mod environment;
pub mod layout;
pub mod legacy;
pub mod lock;
pub mod runner;
pub mod setup;
