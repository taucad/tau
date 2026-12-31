//! What becomes of the packages of a project when two lines of work on it are joined: an idea is taken in, or two devices bring
//! their work together (docs/decisions/warehouse.md, D733).
//!
//! Packages that can need each other are one group and go together, because a board with another chip than it needs is worth
//! nothing. What the joined project uses is kept.

use super::{PartLine, PartLock, PartMarks, PartNeed, PartPlaces, part_first, part_some};

/// One package after two sides met, by its pin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartMet<P = super::PartPin> {
    /// The project holds this, or does not hold the package.
    Settled(Option<P>),
    /// Both changed it, each in another way. No rule can choose, so the person does.
    Differs,
}

/// The side that changed a package since the version both have is right about it.
pub fn part_met<P: Copy + PartialEq>(mine: Option<P>, theirs: Option<P>, base: Option<P>) -> PartMet<P> {
    if mine == theirs || theirs == base {
        PartMet::Settled(mine)
    } else if mine == base {
        PartMet::Settled(theirs)
    } else {
        PartMet::Differs
    }
}

/// One of the two that meet. If a project is brought in from the cloud, `Theirs` is the cloud's, and if an idea is taken in, it is
/// the idea's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PartSide {
    Mine,
    Theirs,
}

/// What a meet comes to: some lines of the one lock file and some of the other. The project's own parts are in none of it, because
/// their lines are written from their datasheets.
///
/// A place is that of a line in mine, or behind those that of a line in theirs. What a mark says of a group stands at all its
/// lines.
#[derive(Clone, Debug)]
pub struct PartMeeting<'a, N = String, P = super::PartPin, F = Vec<super::PartFile>> {
    pub mine: PartLock<'a, N, P, F>,
    pub theirs: PartLock<'a, N, P, F>,
    /// Of each line, whether it is in the new lock file.
    pub stays: PartMarks,
    /// The number of its group.
    pub group: PartPlaces,
    /// Whether one side was taken for the whole group.
    pub whole: PartMarks,
    /// Whether that is mine.
    pub is_mine: PartMarks,
    /// Whether the person still has to choose it. Until then it is theirs.
    pub asks: PartMarks,
    /// Whether this package is used and the other side does not hold it, so that taking that side leaves something without it.
    pub alone: PartMarks,
}

/// A group of which the person has to choose a side.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PartQuestion<'a, N = String> {
    pub group: Vec<&'a N>,
    /// What is used and is not held if my side is taken, so that what is made of it is missing.
    pub without_mine: Vec<&'a N>,
    /// The same for the other side.
    pub without_theirs: Vec<&'a N>,
}

/// Joins the packages of two lock files that both came from `base`.
///
/// `own` has what the project's own parts need after their files were joined, and `used` what the joined scene and the joined
/// files have placed. `chosen` has the person's answers, each by any package of its group.
pub fn part_meet<'a, N: PartialEq, P: Copy + PartialEq, F>(
    base: PartLock<N, P, F>,
    mine: PartLock<'a, N, P, F>,
    theirs: PartLock<'a, N, P, F>,
    own: &[PartNeed<N, P>],
    used: &[N],
    chosen: &[(N, PartSide)],
) -> PartMeeting<'a, N, P, F> {
    let group = grouped(mine, theirs);
    let is_used = |name: &N| part_some(used.len(), |at| used[at] == *name) || part_some(own.len(), |at| own[at].name == *name);
    let both = Both { mine, theirs };
    // Package by package first: what the side has that changed it.
    let (mut stays, mut torn, mut alone, mut at) = (PartMarks::new(), PartMarks::new(), PartMarks::new(), 0);
    while at < both.count() {
        let line = both.line(at);
        let (here, there) = if both.is_mine(at) { (mine, theirs) } else { (theirs, mine) };
        let (has, other) = (state(here, &line.name), state(there, &line.name));
        let (kept, pin) = (is_used(&line.name), |state: Option<(P, u64)>| state.map(|(pin, _)| pin));
        let met = part_met(pin(has), pin(other), pin(state(base, &line.name)));
        let stay = match met {
            PartMet::Differs => false,
            // The same content under two numbers is as new as the higher one says.
            _ if has.is_some() && pin(has) == pin(other) => newer(has, other, both.is_mine(at)),
            PartMet::Settled(None) => kept && has.is_some(),
            PartMet::Settled(settled) => settled == pin(has),
        };
        stays.push(stay);
        torn.push(met == PartMet::Differs && has.is_some());
        alone.push(kept && has.is_some() && other.is_none());
        at += 1;
    }
    // Then what does not come out whole like that.
    both.tear_open(&stays, &mut torn);
    let (mut whole, mut is_mine, mut asks, mut at) = (PartMarks::new(), PartMarks::new(), PartMarks::new(), 0);
    while at < both.count() {
        let in_group = |other: usize| group[other] == group[at];
        whole.push(part_some(both.count(), |other| in_group(other) && torn[other]));
        let (mut without_mine, mut without_theirs, mut other) = (false, false, 0);
        while other < both.count() {
            without_mine |= in_group(other) && alone[other] && !both.is_mine(other);
            without_theirs |= in_group(other) && alone[other] && both.is_mine(other);
            other += 1;
        }
        let (mut answer, mut pick) = (None, 0);
        while pick < chosen.len() {
            let about = part_some(both.count(), |other| in_group(other) && both.line(other).name == chosen[pick].0);
            answer = if about { Some(chosen[pick].1) } else { answer };
            pick += 1;
        }
        let forced = without_mine != without_theirs;
        is_mine.push(if forced { without_theirs } else { answer == Some(PartSide::Mine) });
        asks.push(whole[at] && !forced && answer.is_none());
        at += 1;
    }
    let mut at = 0;
    while at < both.count() {
        if whole[at] {
            stays[at] = both.line(at).added.is_some() && both.is_mine(at) == is_mine[at];
        }
        at += 1;
    }
    PartMeeting { mine, theirs, stays, group, whole, is_mine, asks, alone }
}

/// The pin and the number of a package that was added.
fn state<N: PartialEq, P: Copy, F>(lock: PartLock<N, P, F>, name: &N) -> Option<(P, u64)> {
    let (mut state, mut at) = (None, 0);
    while at < lock.lines.len() {
        if let (true, Some(added)) = (lock.lines[at].name == *name, &lock.lines[at].added) {
            state = Some((added.pin, added.number));
        }
        at += 1;
    }
    state
}

/// Whether this line stays, of two with one content. Of two with one number too, it is mine.
fn newer<P>(has: Option<(P, u64)>, other: Option<(P, u64)>, is_mine: bool) -> bool {
    match (has, other) {
        (Some((_, has)), Some((_, other))) => has > other || has == other && is_mine,
        _ => true,
    }
}

/// The lines of both, mine first.
struct Both<'a, N, P, F> {
    mine: PartLock<'a, N, P, F>,
    theirs: PartLock<'a, N, P, F>,
}

impl<'a, N: PartialEq, P: Copy + PartialEq, F> Both<'a, N, P, F> {
    fn count(&self) -> usize {
        self.mine.lines.len() + self.theirs.lines.len()
    }

    fn is_mine(&self, at: usize) -> bool {
        at < self.mine.lines.len()
    }

    fn line(&self, at: usize) -> &'a PartLine<N, P, F> {
        if self.is_mine(at) { &self.mine.lines[at] } else { &self.theirs.lines[at - self.mine.lines.len()] }
    }

    /// Marks each line that stays and lacks what it needs.
    fn tear_open(&self, stays: &PartMarks, torn: &mut PartMarks) {
        let mut tear = |needs: &[PartNeed<N, P>], is_mine: bool| {
            let mut need = 0;
            while need < needs.len() {
                let met = part_some(self.count(), |at| stays[at] && needs[need].is_met_by(self.line(at)));
                let mut at = 0;
                while at < self.count() {
                    torn[at] |= !met && stays[at] && self.is_mine(at) == is_mine && self.line(at).name == needs[need].by;
                    at += 1;
                }
                need += 1;
            }
        };
        tear(self.mine.needs, true);
        tear(self.theirs.needs, false);
    }
}

/// For each line the number of its group. Two packages are in one group if one needs the other, straight or through others, on
/// either side.
fn grouped<N: PartialEq, P: Copy + PartialEq, F>(mine: PartLock<N, P, F>, theirs: PartLock<N, P, F>) -> PartPlaces {
    let both = Both { mine, theirs };
    let (mut group, mut at) = (PartPlaces::new(), 0);
    while at < both.count() {
        group.push(part_first(both.count(), |other| both.line(other).name == both.line(at).name).unwrap_or(at));
        at += 1;
    }
    let mut join = |needs: &[PartNeed<N, P>]| {
        let mut need = 0;
        while need < needs.len() {
            let (mut by, mut name, mut at) = (None, None, 0);
            while at < both.count() {
                by = if both.line(at).name == needs[need].by { Some(group[at]) } else { by };
                name = if both.line(at).name == needs[need].name { Some(group[at]) } else { name };
                at += 1;
            }
            // What a part of the project's own needs goes by whatever is there.
            if let (Some(by), Some(name), true) = (by, name, needs[need].pin.is_some()) {
                let mut at = 0;
                while at < both.count() {
                    group[at] = if group[at] == by { name } else { group[at] };
                    at += 1;
                }
            }
            need += 1;
        }
    };
    join(mine.needs);
    join(theirs.needs);
    group
}

impl<'a, N: PartialEq, P: Copy + PartialEq, F> PartMeeting<'a, N, P, F> {
    fn both(&self) -> Both<'a, N, P, F> {
        Both { mine: self.mine, theirs: self.theirs }
    }

    fn staying(&self) -> impl Iterator<Item = usize> + '_ {
        (0..self.both().count()).filter(|at| self.stays[*at])
    }

    /// The lines of the new lock file, without those of the project's own parts.
    pub fn lines(&self) -> impl Iterator<Item = &'a PartLine<N, P, F>> + '_ {
        self.staying().map(|at| self.both().line(at))
    }

    /// What they need.
    pub fn needs(&self) -> impl Iterator<Item = &'a PartNeed<N, P>> + '_ {
        let by = |need: &PartNeed<N, P>, is_mine: bool| {
            self.staying().any(|at| self.both().is_mine(at) == is_mine && self.both().line(at).name == need.by)
        };
        let mine = self.mine.needs.iter().filter(move |need| by(need, true));
        mine.chain(self.theirs.needs.iter().filter(move |need| by(need, false)))
    }

    /// The lines whose folders have to be copied from theirs. Where mine has the same content, its folder stays as it is.
    pub fn brings(&self) -> impl Iterator<Item = &'a PartLine<N, P, F>> + '_ {
        self.lines().filter(|line| state(self.mine, &line.name).map(|(pin, _)| pin) != line.pin())
    }

    /// The packages of mine that are gone.
    pub fn removes(&self) -> impl Iterator<Item = &'a N> + '_ {
        let gone = |line: &&PartLine<N, P, F>| line.added.is_some() && !self.lines().any(|stays| stays.name == line.name);
        self.mine.lines.iter().filter(gone).map(|line| &line.name)
    }

    /// What is used and has no line, because neither side of its group holds all that is used of it.
    pub fn missing(&self) -> impl Iterator<Item = &'a N> + '_ {
        let both = self.both();
        (0..both.count()).filter(|at| self.alone[*at] && !self.stays[*at]).map(move |at| &self.both().line(at).name)
    }

    /// What the person has to choose, once for each group.
    pub fn questions(&self) -> Vec<PartQuestion<'a, N>> {
        let both = self.both();
        let mut questions = Vec::new();
        for at in 0..both.count() {
            if !self.asks[at] || (0..at).any(|before| self.group[before] == self.group[at]) {
                continue;
            }
            let mut question = PartQuestion { group: Vec::new(), without_mine: Vec::new(), without_theirs: Vec::new() };
            for other in (0..both.count()).filter(|other| self.group[*other] == self.group[at]) {
                let name = &both.line(other).name;
                if !question.group.contains(&name) {
                    question.group.push(name);
                }
                if self.alone[other] {
                    let without = if both.is_mine(other) { &mut question.without_theirs } else { &mut question.without_mine };
                    without.push(name);
                }
            }
            questions.push(question);
        }
        questions
    }
}
