//! Where a formula in an answer begins and ends, what is seen of one that is still being given, and where a long one may go
//! on in the next line.

/// What stands around a formula that is written in LaTeX.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Fence {
    /// `$`, which is also the sign of a price.
    Dollar,
    /// `$$`
    Dollars,
    /// `\(` and `\)`
    Round,
    /// `\[` and `\]`
    Square,
    /// `\begin{align}` and `\end{align}`
    Named,
}

impl Fence {
    /// Whether the formula was written to stand in a line of its own.
    pub fn is_display(self) -> bool {
        matches!(self, Fence::Dollars | Fence::Square | Fence::Named)
    }
}

/// What stands beside a sign.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Beside {
    /// The words begin or end there.
    Nothing,
    Space,
    Digit,
    Letter,
    Other,
}

/// What comes next while the end of a formula is looked for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Next {
    /// The end of a fence, with what stands on both sides of it.
    End { fence: Fence, before: Beside, after: Beside },
    /// An empty line. No formula goes on after it.
    EmptyLine,
    /// The sign of code.
    Tick,
    Else,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sought {
    /// Look further.
    On,
    /// The formula ends here.
    End,
    /// It was no formula.
    Never,
}

/// Whether a sign can begin a formula. A dollar has to touch what it begins.
pub fn begins_formula(fence: Fence, after: Beside) -> bool {
    fence != Fence::Dollar || !matches!(after, Beside::Nothing | Beside::Space)
}

pub fn sought(fence: Fence, next: Next) -> Sought {
    match next {
        Next::EmptyLine => Sought::Never,
        Next::Tick if fence == Fence::Dollar => Sought::Never,
        Next::End { fence: end, before, after } if end == fence => {
            // A dollar has to touch what it ends, and `$5 to $10` are two prices.
            let is_end = fence != Fence::Dollar || (before != Beside::Space && !matches!(after, Beside::Digit | Beside::Letter));
            if is_end { Sought::End } else { Sought::On }
        }
        _ => Sought::On,
    }
}

/// Whether what stands between two dollars, or after one that has no partner yet, is meant as a formula. `has_signs`: something
/// in it is only written in formulas. `is_one_word`: no space is in it.
pub fn is_meant(fence: Fence, has_signs: bool, is_one_word: bool, begins_with_digit: bool, is_ended: bool) -> bool {
    fence != Fence::Dollar || has_signs || (is_one_word && (is_ended || !begins_with_digit))
}

/// Whether a formula stands in a line of its own. `can`: it is among words, and not in a heading or a table. One that is
/// wider than a line of a phone does, although it was written to stand among words.
pub fn has_own_line(is_display: bool, is_wide: bool, can: bool) -> bool {
    can && (is_display || is_wide)
}

/// What a formula has at a place, when it is about how it is set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Link {
    /// `=` and its like.
    Relation,
    /// `+` and its like.
    Operator,
    Else,
}

/// Whether a line may end after what stands at `place` of `count`. The sign stays in the line that ends, as in a book. A sign
/// at the very start is one of the number after it, and so is one right after another sign. `is_short`: a formula such as `K = 1`, which goes into the next line whole.
pub fn may_end_line(is_short: bool, before: Option<Link>, here: Link, place: usize, count: usize) -> bool {
    let is_between = place > 0 && place + 1 < count;
    !is_short
        && is_between
        && match here {
            Link::Relation => true,
            Link::Operator => before == Some(Link::Else),
            Link::Else => false,
        }
}
