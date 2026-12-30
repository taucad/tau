//! When a slider has a rate, and how far it holds. `core/proofs/src/moves_proofs.rs` proves it.
//!
//! One side of a value is looked at by building the model a little to that side, twice as far, and then further and
//! further out. The numbers only come from the builds; what is said about them is decided here.

/// What one more build of a part showed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Seen {
    /// The faces are those of the first build beside the value, and none of them moved from where they are at the value.
    Still,
    /// The faces are the same and some of them moved.
    Moved,
    /// Other faces, or another number of parts.
    Other,
    /// The model does not build there.
    Fails,
}

/// Why there is no rate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Why {
    /// The part gets other faces as soon as the value changes.
    Faces,
    /// The model does not build beside the value.
    Fails,
    /// The slider ends at the value.
    End,
    /// The part jumps, or changes infinitely fast.
    Jumps,
    /// The value counts something, so there is nothing between one and the next.
    Counts,
    /// What the surface does and what the volume does are not the same.
    Volume,
}

/// How often the first two builds may move closer to the value.
pub const CLOSER: u8 = 2;
/// How often it is built further out.
pub const FURTHER: u8 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Search {
    /// Build one step out. `closer` says how small the step is.
    First { closer: u8 },
    /// Build two steps out. `still` is whether nothing has moved so far.
    Second { closer: u8, still: bool },
    /// Build further out: the second step, `out` times eight times as far.
    Further { closer: u8, still: bool, out: u8 },
    Done(Found),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Found {
    /// The first two builds have the same faces, and the surface moves evenly from the one to the other. `still` is
    /// whether it does not move at all, as far as this holds.
    Rate { closer: u8, still: bool },
    None(Why),
}

impl Search {
    pub const START: Self = Self::First { closer: 0 };

    /// The next step after a build. `even` is whether the second build went twice as far as the first; it is only read
    /// then.
    pub fn next(self, seen: Seen, even: bool) -> Self {
        let why = if matches!(seen, Seen::Fails) { Why::Fails } else { Why::Faces };
        let same = matches!(seen, Seen::Still | Seen::Moved);
        match self {
            Self::First { closer } if same => Self::Second { closer, still: matches!(seen, Seen::Still) },
            Self::Second { closer, still } if same && even => {
                Self::Further { closer, still: still && matches!(seen, Seen::Still), out: 1 }
            }
            // A step that was too long may have passed an edge.
            Self::First { closer } | Self::Second { closer, .. } if closer < CLOSER => Self::First { closer: closer + 1 },
            Self::First { .. } => Self::Done(Found::None(why)),
            Self::Second { .. } => Self::Done(Found::None(if same { Why::Jumps } else { why })),
            Self::Further { closer, still, out } if self.keeps(seen) && out < FURTHER => {
                Self::Further { closer, still, out: out + 1 }
            }
            Self::Further { closer, still, .. } => Self::Done(Found::Rate { closer, still }),
            Self::Done(_) => self,
        }
    }

    /// Whether a build shows that the rate holds out to where it was made, if there is one at all.
    pub fn keeps(self, seen: Seen) -> bool {
        match self {
            Self::Second { .. } | Self::Further { still: false, .. } => matches!(seen, Seen::Still | Seen::Moved),
            Self::Further { still: true, .. } => matches!(seen, Seen::Still),
            Self::First { .. } | Self::Done(_) => false,
        }
    }

    /// The slider ends before the next build, so nobody can go there.
    pub fn end(self) -> Self {
        match self {
            Self::First { closer } | Self::Second { closer, .. } if closer < CLOSER => Self::First { closer: closer + 1 },
            Self::First { .. } | Self::Second { .. } => Self::Done(Found::None(Why::End)),
            Self::Further { closer, still, .. } => Self::Done(Found::Rate { closer, still }),
            Self::Done(_) => self,
        }
    }
}

/// Whether a value counts things, such as holes: it is a whole number, and a hair to one side of it the model has
/// something more or less and on the other it has not. Going up it then keeps its faces almost until the next whole number
/// and no further. `almost` is whether it did at the last look before that, and `after` at the first behind it.
pub fn counts(whole: bool, turns: [bool; 2], almost: bool, after: bool) -> bool {
    whole && turns[0] != turns[1] && almost && !after
}

/// Whether a side has no rate because the model becomes another one right there.
pub fn turns(found: Found) -> bool {
    matches!(found, Found::None(Why::Faces | Why::Fails | Why::Jumps))
}

/// How much a second build may miss twice the way of the first, as a share of the longest way.
pub const UNEVEN: f64 = 0.05;
/// How much a volume may miss what the surface sweeps, as a share of all that it sweeps in and out. The triangles are
/// chords, so a little is always theirs.
pub const ASTRAY: f64 = 0.01;

/// Whether two amounts are no further apart than `share` of `size`, or than `least`. What is no
/// number agrees with nothing.
pub fn agree(a: f64, b: f64, [size, share]: [f64; 2], least: f64) -> bool {
    if !a.is_finite() || !b.is_finite() {
        return false;
    }
    let off = (a - b).abs();
    off <= least || off <= size * share
}
