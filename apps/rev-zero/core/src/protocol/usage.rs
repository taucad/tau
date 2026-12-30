//! What a project has used, and who used it. A token is counted once, whoever is gone since and however long the list is.

/// Tokens by kind, as Tau's books have them. Each token is in one kind only.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Record))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct TokenUse {
    /// Read in full, neither taken from the supplier's cache nor written to it.
    pub input: u64,
    pub output: u64,
    pub written: u64,
    pub read: u64,
}

/// Sums stop at the largest number rather than begin again at nothing.
#[cfg_attr(not(kani), uniffi::export)]
pub fn tokens_total(tokens: TokenUse) -> u64 {
    tokens.input.saturating_add(tokens.output).saturating_add(tokens.written).saturating_add(tokens.read)
}

pub fn tokens_added(one: TokenUse, other: TokenUse) -> TokenUse {
    TokenUse {
        input: one.input.saturating_add(other.input),
        output: one.output.saturating_add(other.output),
        written: one.written.saturating_add(other.written),
        read: one.read.saturating_add(other.read),
    }
}

/// What a line of the books means: what it adds, and whether it was charged without Tau knowing for how many tokens.
/// `counts` has the kinds in the order of `TokenUse`. A correction changes credits and has no tokens of its own.
pub fn line_adds(is_correction: bool, is_settled: bool, counts: [Option<u64>; 4]) -> (TokenUse, bool) {
    if is_correction {
        return (TokenUse::default(), false);
    }
    let [input, output, written, read] = counts;
    let is_unknown = input.is_none() || output.is_none() || written.is_none() || read.is_none();
    let known = |count: Option<u64>| count.unwrap_or(0);
    (TokenUse { input: known(input), output: known(output), written: known(written), read: known(read) }, is_unknown && is_settled)
}

/// An agent beside the assistant, as far as its use needs it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Worker {
    /// Its place in the list of all.
    pub place: usize,
    pub starter: u32,
    pub is_helper: bool,
}

/// Whose use it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Whose {
    Main,
    /// The session at this place of the list.
    Session(usize),
    /// Of one that is gone.
    Gone,
}

/// A helper's work is that of the session it helped. `known` finds an agent by a number it has or had, among `count` of
/// them. It ends whatever the file says, also when two helpers are each other's.
pub fn whose(agent: u32, count: usize, known: impl Fn(u32) -> Option<Worker>) -> Whose {
    let mut number = agent;
    // At most once through everybody.
    for _ in 0..=count {
        if number == 0 {
            return Whose::Main;
        }
        match known(number) {
            None => return Whose::Gone,
            Some(worker) if !worker.is_helper => return Whose::Session(worker.place),
            Some(worker) => number = worker.starter,
        }
    }
    Whose::Gone
}

/// How many rows the list has at most, without the one for all others.
pub const MOST_ROWS: usize = 10;

/// How many of `count` rows, the largest first, have a place of their own, and `gone` with what `add` makes of each of the
/// others.
pub fn rows_and_rest<Sum>(count: usize, most: usize, gone: Sum, add: impl Fn(Sum, usize) -> Sum) -> (usize, Sum) {
    let shown = if count < most { count } else { most };
    let (mut rest, mut place) = (gone, shown);
    while place < count {
        rest = add(rest, place);
        place += 1;
    }
    (shown, rest)
}
