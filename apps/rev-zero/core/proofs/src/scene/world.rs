//! Any state of the owner of up to three views, and any answers from the rules that read the history.
//!
//! `history` and `commit` prove what those rules answer. The step only puts them together, so here each of them answers
//! anything it could: a [`World`] holds the answers and the functions below give them in the rules' place. What is proved
//! this way is proved for a history of any length.

use super::line::{K, V};
use crate::protocol::scene::*;

pub const FIRST: View = View(1);
pub const SECOND: View = View(2);
pub const AGENT: Actor = Actor(1);

/// What the rules answer.
#[derive(Clone, Copy)]
pub struct World {
    /// Whether the versions that an ask can name are ones its view has passed through.
    pub held: [bool; 2],
    pub touched: bool,
    pub stale: bool,
    /// Whether Undo, Redo, going back and taking in find something to write.
    pub undo: bool,
    pub redo: bool,
    pub back: bool,
    pub adopt: bool,
    pub conflict: bool,
    /// The newest event of each view.
    pub change: bool,
    pub request: Word,
    pub step: Word,
    pub depth: u8,
}

/// A version that an ask can name.
pub fn named(index: usize) -> Version {
    Some(Address(6, index as Word))
}

/// The version of a view before the ask.
pub fn version_of(view: View) -> Version {
    Some(Address(7, view.0))
}

/// The address of a new event. No two of one step share it, because the second is deeper or in another view.
pub fn address_of(event: &Event<K, V>) -> Address {
    Address(9 + event.view.0, event.depth as Word)
}

const TOUCHED: Word = 0;
const STALE: Word = 1;
const UNDO: Word = 2;
const REDO: Word = 3;
const BACK: Word = 4;
const ADOPT: Word = 5;
const CONFLICT: Word = 6;

/// Asks the world, through whatever stands in front of it.
fn says<A, B>(past: &impl Past<A, B>, question: Word) -> bool {
    past.undone(None, Address(1, question)) == 1
}

fn one<A, B>(past: &impl Past<A, B>, there: bool) -> List<A> {
    let mut list = List::new();
    if there {
        if let Some(register) = past.written(Address(1, 0), 0) {
            list.push(register);
        }
    }
    list
}

pub fn touched_since<A: PartialEq, B>(past: &impl Past<A, B>, at: Version, base: Version) -> Option<List<A>> {
    if at == base {
        return Some(List::new());
    }
    match base {
        Some(base) if base.0 == 6 && past.undone(None, base) == 0 => None,
        _ => Some(one(past, says(past, TOUCHED))),
    }
}

pub fn stale_reads<A: Thing, B: PartialEq>(
    past: &impl Past<A, B>,
    _winners: &Winners<A>,
    _reads: &List<Entry<A, B>>,
    _listed: Option<&List<A>>,
) -> List<A> {
    one(past, says(past, STALE))
}

pub fn apply<A: Clone + PartialEq, B>(_past: &impl Past<A, B>, _winners: &mut Winners<A>, _event: Address) {}

pub fn winner<A, B>(_past: &impl Past<A, B>, _at: Version, _register: &A) -> Version {
    None
}

pub fn written_by<A: PartialEq, B>(past: &impl Past<A, B>, _changes: &List<Address>) -> List<A> {
    one(past, true)
}

fn marks<A, B>(past: &impl Past<A, B>, question: Word) -> Marks {
    let mut marks = Marks::new();
    if says(past, question) {
        marks.push((Address(7, 0), 1));
    }
    marks
}

pub fn undo_plan<A, B>(past: &impl Past<A, B>, _at: Version) -> Marks {
    marks(past, UNDO)
}

pub fn redo_plan<A, B>(past: &impl Past<A, B>, _at: Version) -> Marks {
    marks(past, REDO)
}

fn plan<A, B>(past: &impl Past<A, B>, question: Word) -> Plan<A, B> {
    let mut writes = List::new();
    if says(past, question) {
        if let Some(register) = past.written(Address(1, 0), 0) {
            writes.push((register, None));
        }
    }
    Plan { writes, reads: List::new() }
}

pub fn restore_plan<A: Clone + PartialEq, B: PartialEq>(
    past: &impl Past<A, B>,
    _winners: &Winners<A>,
    _touched: &List<A>,
    _to: Version,
) -> Plan<A, B> {
    plan(past, BACK)
}

pub fn read_since<A: PartialEq, B>(_past: &impl Past<A, B>, _at: Version, _start: Version) -> List<A> {
    List::new()
}

/// A taking in depends on the first register, whatever it writes.
pub fn adoption<A: Clone + PartialEq, B: Clone + PartialEq>(
    past: &impl Past<A, B>,
    _touched: &List<A>,
    _met: &List<Entry<A, B>>,
    _reads: List<A>,
    _start: Version,
    _theirs: &Winners<A>,
    _ours: &Winners<A>,
) -> Adoption<A, B> {
    Adoption { plan: plan(past, ADOPT), depends: one(past, true) }
}

pub fn conflicts<A: Thing, B: PartialEq>(
    past: &impl Past<A, B>,
    _depends: &List<A>,
    _met: &List<Entry<A, B>>,
    _start: Version,
    _theirs: &Winners<A>,
    _ours: &Winners<A>,
) -> List<A> {
    one(past, says(past, CONFLICT))
}

impl Past<K, V> for World {
    fn head(&self, event: Address) -> Head {
        let origin = Origin { actor: AGENT, request: Request(self.request), task: None, step: Step(self.step) };
        Head { follows: None, depth: self.depth as u64, view: View(event.1), origin, change: self.change }
    }

    fn written(&self, _event: Address, _place: usize) -> Option<K> {
        Some(0)
    }

    fn given(&self, _event: Address, _register: &K) -> Option<V> {
        None
    }

    fn behind(&self, _event: Address, _place: usize) -> Option<K> {
        None
    }

    fn marked(&self, _event: Address, _place: usize) -> Option<(Address, u32)> {
        None
    }

    fn writer(&self, _at: Version, _register: &K) -> Version {
        None
    }

    fn undone(&self, _at: Version, question: Address) -> u32 {
        let yes = if question.0 == 6 {
            self.held[question.1 as usize]
        } else {
            match question.1 {
                TOUCHED => self.touched,
                STALE => self.stale,
                UNDO => self.undo,
                REDO => self.redo,
                BACK => self.back,
                ADOPT => self.adopt,
                _ => self.conflict,
            }
        };
        yes as u32
    }
}

impl World {
    pub fn any() -> World {
        World {
            held: [kani::any(), kani::any()],
            touched: kani::any(),
            stale: kani::any(),
            undo: kani::any(),
            redo: kani::any(),
            back: kani::any(),
            adopt: kani::any(),
            conflict: kani::any(),
            change: kani::any(),
            request: kani::any(),
            step: kani::any(),
            depth: kani::any(),
        }
    }
}

pub fn any_view() -> View {
    View(crate::any_below(3) as Word)
}

pub fn any_right() -> Right {
    match kani::any::<u8>() % 3 {
        0 => Right::Fork,
        1 => Right::Write,
        _ => Right::Close,
    }
}

pub fn any_who() -> Who {
    let actor = if kani::any() { Actor::PERSON } else { AGENT };
    Who { actor, request: Request(kani::any()), task: None }
}

fn any_end(target: View) -> Option<End> {
    match kani::any::<u8>() % 3 {
        0 => None,
        1 => Some(End::GivenUp),
        _ => Some(End::TakenInto(target)),
    }
}

/// The main view, an alternative started in it, and one started in either of them. Any view is in front, any work but the
/// main view's may have ended, the table has up to two lines, and a hand may be on a register of the view in front.
pub fn any_state() -> State<K, V> {
    let by = Who { actor: Actor(kani::any()), request: Request(kani::any()), task: None };
    let shown = |name: View, from: View, end| {
        Shown { name, from, by, start: version_of(from), newest: version_of(name), winners: Winners::new(), end }
    };
    let from = if kani::any() { View::MAIN } else { FIRST };
    let mut state = State::default();
    state.views = List::new();
    state.views.push(shown(View::MAIN, View::MAIN, None));
    state.views.push(shown(FIRST, View::MAIN, any_end(View::MAIN)));
    state.views.push(shown(SECOND, from, any_end(from)));
    state.front = any_view();
    for _ in 0..2 {
        if kani::any() {
            let view = if kani::any() { Some(any_view()) } else { None };
            state.rights.rows.push(Row { actor: AGENT, right: any_right(), view, gives: kani::any() });
        }
    }
    if kani::any() {
        kani::assume(open(&state, state.front));
        let (mut before, mut now) = (List::new(), List::new());
        let register: K = crate::any_below(2) as K;
        before.push((register, None));
        now.push((register, kani::any()));
        state.draft = Some(Draft { view: state.front, base: version_of(state.front), request: Request(kani::any()), before, now });
    }
    state
}

pub fn view_of(state: &State<K, V>, name: View) -> &Shown<K> {
    match find_view(&state.views, name) {
        Some(shown) => shown,
        None => unreachable!(),
    }
}

pub fn open(state: &State<K, V>, name: View) -> bool {
    view_of(state, name).end.is_none()
}
