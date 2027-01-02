//! The small values every family names things by. They are numbers of a fixed size, so that a state is a fixed size.

/// A device of the account, by its place in the account's list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Device(pub u16);

/// A thread of a project, as the device numbers it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Thread(pub u32);

/// The random key of one command or one call. Whoever makes it never makes it twice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Key(pub [u8; 16]);

/// The number of a row in a thread's log on the computer, from 1. 0 means none.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Row(pub u64);

/// Seconds since 1970, as the shell read them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Time(pub u64);
