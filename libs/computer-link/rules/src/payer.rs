//! Who answers, who pays, and where a request of a turn goes.
//!
//! The steps are the actions of `../specs/turn/FarTurn.tla` that touch the payer: `Write`, `Choose`, `Ask`, `Send`,
//! `Answer`, `Fail`, `AccountLimit`, `Limited`, `Stop` and the pauses. This is one thread. Stops on the wire, the clock of
//! a turn and the computer's log are other rules.
//!
//! What a program on a computer does on its own, such as going over from the plan to a key, is not seen here. The payer
//! of such a turn is what the computer reported before the turn began.

/// A vendor, by its row in the table of what vendors allow.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Vendor(pub u8);

/// A linked computer, by its place in the account's list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Computer(pub u16);

/// Which kind of credential of the person's is active, as reported.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Credential {
    Plan,
    Key,
}

/// The class of a model id: who answers.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Answerer {
    /// Tau's gateway.
    Tau,
    /// A model on the device.
    Device,
    /// The person's own account with a vendor, straight from the device.
    Account(Vendor, Credential),
    /// An agent program on a computer, signed in by the person.
    Program(Computer, Vendor, Credential),
}

/// A model: its class, and which one of that class.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Model {
    pub answerer: Answerer,
    pub which: u32,
}

/// Who pays for a turn's model.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Payer {
    TauCredit,
    Nobody,
    /// The person, at this vendor, with their plan or their key.
    Person(Vendor, Credential),
}

/// Where a request is asked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Place {
    Gateway,
    Device,
    Vendor(Vendor),
    Computer(Computer),
}

/// `Payer(m)` of the model.
pub const fn payer(answerer: Answerer) -> Payer {
    match answerer {
        Answerer::Tau => Payer::TauCredit,
        Answerer::Device => Payer::Nobody,
        Answerer::Account(vendor, credential) | Answerer::Program(_, vendor, credential) => {
            Payer::Person(vendor, credential)
        }
    }
}

/// `Place(m)` of the model.
pub const fn place(answerer: Answerer) -> Place {
    match answerer {
        Answerer::Tau => Place::Gateway,
        Answerer::Device => Place::Device,
        Answerer::Account(vendor, _) => Place::Vendor(vendor),
        Answerer::Program(computer, _, _) => Place::Computer(computer),
    }
}

/// Where the request of a running turn is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum At {
    /// It is still to be made.
    Owed,
    /// It stands in Tau's credit line.
    Line,
    /// It is out, at the place of the model that it asks.
    Out,
}

/// A turn that runs. Its payer is written once, at its start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Turn {
    pub payer: Payer,
    /// The model that the turn asks now.
    pub asks: Model,
    pub at: At,
}

/// One thread: the model that the person chose, and the turn that runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Talk {
    pub chosen: Model,
    pub turn: Option<Turn>,
}

/// What Tau's credit says to a request now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Credit {
    There,
    /// None is left, and a request that it paid for is still out.
    LastOneOut,
    Gone,
}

/// What goes wrong.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Trouble {
    /// The limit of the person's own plan or key.
    Limit,
    /// The program or the account at the vendor is signed out.
    SignedOut,
    /// The request failed for good.
    Failed,
    /// The computer is away.
    Away,
    /// Tau refused for want of credit.
    NoCredit,
    /// The device has no network.
    Offline,
    /// Tau does not answer.
    TauDown,
    /// The Tau sign-in has ended.
    TauSignedOut,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Event {
    /// The person chose a model. Only this changes the choice.
    Choose(Model),
    /// The person wrote, and a turn begins.
    Write,
    /// The thread's next request may go out, if it needs no credit or credit allows it.
    Ask(Credit),
    /// A side request of the turn, such as a title or a summary, wants this model.
    Side(Model),
    /// The request is answered, and the turn makes another one or ends.
    Answer {
        more: bool,
    },
    Trouble(Trouble),
    /// The person stopped the turn.
    Stop,
}

/// A request that goes out. Whoever sends it reads the place and the payer here and nowhere else.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Request {
    pub model: Model,
    pub place: Place,
    pub payer: Payer,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Act {
    Nothing,
    Send(Request),
    /// The side request is not made: its model has another payer or another place.
    NotMade,
    /// It waits in Tau's credit line.
    StandInLine,
    /// It waits for credit, and the thread says so.
    WaitForCredit,
    Answered,
    /// The turn ended without an answer. The thread says why and offers the other choices.
    EndedBy(Trouble),
    Stopped,
}

/// A guard that a proof takes away to see the proof fail. In the code that ships every guard stands.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Guard {
    /// A change that alters payer or place waits for the next turn.
    ChangeWaits,
    /// The payer stays when such a change is taken in at once.
    PayerStays,
    /// A side request has the turn's payer.
    SideHasPayer,
    /// A limit ends the turn.
    LimitEnds,
    /// Only Tau credit stands in the line.
    LineIsTaus,
    /// A limit leaves the choice alone.
    ChoiceStays,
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

fn same_payer_and_place(one: Model, other: Model) -> bool {
    payer(one.answerer) == payer(other.answerer) && place(one.answerer) == place(other.answerer)
}

/// `Next1`. The model of the turn's next request. A new choice with the same payer and place counts now. Any other counts
/// from the next turn.
pub fn next_model(asks: Model, chosen: Model) -> Model {
    if same_payer_and_place(asks, chosen) || without(Guard::ChangeWaits) || without(Guard::PayerStays) {
        chosen
    } else {
        asks
    }
}

impl Turn {
    fn starts(model: Model) -> Self {
        Self {
            payer: payer(model.answerer),
            asks: model,
            at: At::Owed,
        }
    }

    /// The request of this turn to one model. The turn's own payer stands on it.
    fn request(self, model: Model) -> Request {
        Request {
            model,
            place: place(model.answerer),
            payer: self.payer,
        }
    }
}

impl Talk {
    pub const fn new(chosen: Model) -> Self {
        Self { chosen, turn: None }
    }

    /// What is true of every thread: the turn's payer and place are those of the model it asks, and only a turn of Tau's
    /// stands in the line.
    pub fn valid(&self) -> bool {
        self.turn.is_none_or(|turn| {
            turn.payer == payer(turn.asks.answerer) && (turn.at != At::Line || turn.payer == Payer::TauCredit)
        })
    }

    pub fn step(mut self, event: Event) -> (Self, Act) {
        let act = match event {
            Event::Choose(model) => {
                self.chosen = model;
                Act::Nothing
            }
            Event::Write => {
                if self.turn.is_none() {
                    self.turn = Some(Turn::starts(self.chosen));
                }
                Act::Nothing
            }
            Event::Ask(credit) => self.ask(credit),
            Event::Side(model) => self.side(model),
            Event::Answer { more } => self.answer(more),
            Event::Trouble(trouble) => self.trouble(trouble),
            Event::Stop => match self.turn.take() {
                Some(_) => Act::Stopped,
                None => Act::Nothing,
            },
        };
        (self, act)
    }

    /// `Ask` and `Send`. Only what Tau credit pays looks at the credit.
    fn ask(&mut self, credit: Credit) -> Act {
        let Some(turn) = self.turn.as_mut().filter(|turn| turn.at != At::Out) else {
            return Act::Nothing;
        };
        if turn.payer == Payer::TauCredit || without(Guard::LineIsTaus) {
            match credit {
                Credit::There => {}
                Credit::LastOneOut => {
                    turn.at = At::Line;
                    return Act::StandInLine;
                }
                Credit::Gone => {
                    turn.at = At::Owed;
                    return Act::WaitForCredit;
                }
            }
        }
        turn.at = At::Out;
        Act::Send(turn.request(turn.asks))
    }

    /// A side request gets the turn's payer and place, or it is not made. Without a turn there is none. One that Tau
    /// credit pays for passes the credit line after this.
    fn side(&self, model: Model) -> Act {
        match self.turn {
            Some(turn) if same_payer_and_place(turn.asks, model) || without(Guard::SideHasPayer) => {
                Act::Send(turn.request(model))
            }
            _ => Act::NotMade,
        }
    }

    fn answer(&mut self, more: bool) -> Act {
        let chosen = self.chosen;
        let Some(turn) = self.turn.as_mut().filter(|turn| turn.at == At::Out) else {
            return Act::Nothing;
        };
        if !more {
            self.turn = None;
            return Act::Answered;
        }
        turn.asks = next_model(turn.asks, chosen);
        if without(Guard::PayerStays) {
            turn.payer = payer(turn.asks.answerer);
        }
        turn.at = At::Owed;
        Act::Nothing
    }

    /// Nothing here names a model or a payer: trouble ends the turn, sends its request back to be made again, or leaves
    /// it alone.
    fn trouble(&mut self, trouble: Trouble) -> Act {
        let Some(turn) = self.turn.as_mut() else {
            return Act::Nothing;
        };
        let place = place(turn.asks.answerer);
        let void = match trouble {
            // `Fail`, `AccountLimit`, `Limited`. A request that is not out cannot fail.
            Trouble::Limit | Trouble::SignedOut | Trouble::Failed => {
                if turn.at != At::Out {
                    return Act::Nothing;
                }
                if trouble == Trouble::Limit && without(Guard::LimitEnds) {
                    *turn = Turn::starts(Model {
                        answerer: Answerer::Tau,
                        which: 0,
                    });
                    return Act::Nothing;
                }
                if trouble == Trouble::Limit && without(Guard::ChoiceStays) {
                    self.chosen = Model {
                        answerer: Answerer::Tau,
                        which: 0,
                    };
                }
                self.turn = None;
                return Act::EndedBy(trouble);
            }
            // The turn on a computer goes on there, and the device asks for its rows when it can.
            Trouble::Away => false,
            Trouble::NoCredit | Trouble::TauDown | Trouble::TauSignedOut => place == Place::Gateway,
            Trouble::Offline => matches!(place, Place::Gateway | Place::Vendor(_)),
        };
        if void {
            turn.at = At::Owed;
        }
        Act::Nothing
    }
}
