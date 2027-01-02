//! Whether an agent program may be offered as "an agent that answers".
//!
//! The first event of the program lists its tools, its servers and its plugins. The program is offered only if all three
//! lists are there, none is cut short, and every name is one of ours. Nobody has modelled an order here: it is one look
//! at one event, made again each time the program is started.
//!
//! The shell hashes the names and adds them one by one. Hooks are not in the event, so nothing here speaks of them.

/// A name as the program wrote it, hashed by the shell to 256 bits, in two halves. Two names with one hash are taken to
/// be the same name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Name(pub u128, pub u128);

/// A list of names with room for `N`. It remembers how many names there were, also when they did not fit.
#[derive(Clone, Copy, Debug)]
pub struct Names<const N: usize> {
    pub(crate) names: [Name; N],
    pub(crate) said: u32,
}

impl<const N: usize> Names<N> {
    pub const fn empty() -> Self {
        Self {
            names: [Name(0, 0); N],
            said: 0,
        }
    }

    /// One more name of the list. A name without room is counted, so that the list is known to be cut short.
    pub fn and(mut self, name: Name) -> Self {
        if let Some(place) = self.names.get_mut(self.said as usize) {
            *place = name;
        }
        self.said = self.said.saturating_add(1);
        self
    }

    /// Whether every name there was is still here.
    fn is_whole(&self) -> bool {
        self.said as usize <= N
    }

    fn holds(&self, name: Name) -> bool {
        self.names
            .iter()
            .enumerate()
            .any(|(at, own)| at < self.said as usize && *own == name)
    }
}

/// Three lists of names, one of each kind. A tool of ours is not a server of ours.
#[derive(Clone, Copy, Debug)]
pub struct Three<L> {
    pub tools: L,
    pub servers: L,
    pub plugins: L,
}

/// Why a program is not offered.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The event has no such list. That does not say that there is nothing.
    Missing,
    /// A list, the program's or ours, is longer than what was kept of it.
    CutShort,
    /// A name that is not ours.
    NotOurs(Name),
}

/// A guard that a proof takes away to see the proof fail. In the code that ships every guard stands.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Guard {
    Plugins,
    CutShort,
    Missing,
    OwnKind,
}

#[cfg(not(kani))]
const fn without(_: Guard) -> bool {
    false
}

#[cfg(kani)]
pub(crate) static TAKEN: core::sync::atomic::AtomicU8 = core::sync::atomic::AtomicU8::new(u8::MAX);

#[cfg(kani)]
fn without(guard: Guard) -> bool {
    TAKEN.load(core::sync::atomic::Ordering::Relaxed) == guard as u8
}

/// LC-I37. Whether the program that reported these lists may be offered as "an agent that answers".
pub fn only_ours<const N: usize, const M: usize>(
    reported: &Three<Option<Names<N>>>,
    ours: &Three<Names<M>>,
) -> Result<(), Refusal> {
    list_is_ours(&reported.tools, &ours.tools)?;
    list_is_ours(
        &reported.servers,
        if without(Guard::OwnKind) {
            &ours.tools
        } else {
            &ours.servers
        },
    )?;
    if without(Guard::Plugins) {
        return Ok(());
    }
    list_is_ours(&reported.plugins, &ours.plugins)
}

fn list_is_ours<const N: usize, const M: usize>(reported: &Option<Names<N>>, ours: &Names<M>) -> Result<(), Refusal> {
    let Some(reported) = reported else {
        return if without(Guard::Missing) {
            Ok(())
        } else {
            Err(Refusal::Missing)
        };
    };
    if !(reported.is_whole() && ours.is_whole()) && !without(Guard::CutShort) {
        return Err(Refusal::CutShort);
    }
    for (at, name) in reported.names.iter().enumerate() {
        if at < reported.said as usize && !ours.holds(*name) {
            return Err(Refusal::NotOurs(*name));
        }
    }
    Ok(())
}
