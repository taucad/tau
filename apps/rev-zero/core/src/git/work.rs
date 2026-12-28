//! What to do next with a project's versions. The rules are proved in Lean and generated from there (`libs/git-engine`).
//! The app reports what happened and does what it is told.

use std::sync::{Mutex, PoisonError};

use tau_git_rules::{Deleted, Device, DeviceEffect, DeviceEvent, Landing, Net, decide, device_step, may_save, on_deleted};

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum WorkEvent {
    /// The screen holds something the files do not.
    Edited,
    /// The files have what the screen had when it was last changed.
    Saved,
    /// A finger is on a control, or the assistant works on the model.
    BusyBegan,
    BusyEnded,
    /// The files are a version, or were one already.
    Recorded,
    SendStarted,
    SendDone,
    SendRefused,
    /// No answer came, so the cloud may have it or not.
    SendLost,
    /// Another device sent something.
    News,
    FetchStarted,
    FetchedNothing,
    /// The cloud's newest version is here, and this device's does not hold it.
    FetchedNewer,
    FetchFailed,
    /// `Versions.note` is done.
    TargetNoted,
    /// The files are the cloud's newest version.
    Landed,
    /// They are a new one, of both.
    LandedMerge,
    /// Signed out, or the project is not the cloud's.
    Paused,
    Resumed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, uniffi::Enum)]
pub enum WorkStep {
    /// Wait for the next event.
    Nothing,
    Record,
    Send,
    Fetch,
    /// Bring together what both have, and note it.
    NoteTarget,
    WriteFiles,
}

/// Where one project stands.
#[derive(uniffi::Object)]
pub struct Work(Mutex<Device>);

#[uniffi::export]
impl Work {
    /// From what is on the disk. The app may have ended between a save and its version, when the files have changes that no
    /// version has, and between a note and its files. `is_ahead` says that the newest version was not sent.
    #[uniffi::constructor]
    pub fn new(is_landing: bool, is_ahead: bool, has_changes: bool) -> Self {
        Self(Mutex::new(Device {
            live: false,
            unsaved: false,
            unrecorded: has_changes,
            busy: false,
            ahead: is_ahead,
            sent_newest: false,
            behind: false,
            net: Net::Idle,
            landing: if is_landing { Landing::Noted } else { Landing::None },
        }))
    }

    /// Report an event, and learn what to do now.
    pub fn after(&self, event: WorkEvent) -> WorkStep {
        let mut device = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        *device = device_step(
            *device,
            match event {
                WorkEvent::Edited => DeviceEvent::Edited,
                WorkEvent::Saved => DeviceEvent::Saved,
                WorkEvent::BusyBegan => DeviceEvent::BusyBegan,
                WorkEvent::BusyEnded => DeviceEvent::BusyEnded,
                WorkEvent::Recorded => DeviceEvent::Recorded,
                WorkEvent::SendStarted => DeviceEvent::SendStarted,
                WorkEvent::SendDone => DeviceEvent::SendDone,
                WorkEvent::SendRefused => DeviceEvent::SendRefused,
                WorkEvent::SendLost => DeviceEvent::SendLost,
                WorkEvent::News => DeviceEvent::News,
                WorkEvent::FetchStarted => DeviceEvent::FetchStarted,
                WorkEvent::FetchedNothing => DeviceEvent::FetchedNothing,
                WorkEvent::FetchedNewer => DeviceEvent::FetchedNewer,
                WorkEvent::FetchFailed => DeviceEvent::FetchFailed,
                WorkEvent::TargetNoted => DeviceEvent::TargetNoted,
                WorkEvent::Landed => DeviceEvent::Landed,
                WorkEvent::LandedMerge => DeviceEvent::LandedMerge,
                WorkEvent::Paused => DeviceEvent::Paused,
                WorkEvent::Resumed => DeviceEvent::Resumed,
            },
        );
        step(*device)
    }

    pub fn now(&self) -> WorkStep {
        step(self.device())
    }

    /// Whether the screen may be written to the files now.
    pub fn may_save(&self) -> bool {
        may_save(self.device())
    }

    /// The project was deleted on another device. Whether it stays here, as another project, because something in it was
    /// never sent.
    pub fn stays_after_deletion(&self) -> bool {
        on_deleted(self.device()) == Deleted::KeepAsCopy
    }
}

impl Work {
    fn device(&self) -> Device {
        *self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn step(device: Device) -> WorkStep {
    match decide(device) {
        DeviceEffect::Nothing => WorkStep::Nothing,
        DeviceEffect::Record => WorkStep::Record,
        DeviceEffect::Send => WorkStep::Send,
        DeviceEffect::Fetch => WorkStep::Fetch,
        DeviceEffect::NoteTarget => WorkStep::NoteTarget,
        DeviceEffect::WriteFiles => WorkStep::WriteFiles,
    }
}
