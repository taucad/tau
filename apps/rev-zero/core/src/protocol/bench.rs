//! A board on the person's desk: when it may move things, what the panel says of it, and the steps that put Rev0 on it.
//!
//! [`step`] is the rule for the person's word (ELC-I14). It keeps no byte and no name of a pin. `electronics/bench.rs` gives it
//! what the open circuit and the link say, and does what it answers. Whether a board may move is `circuit::may_move`, asked
//! before every beat, so a condition that no longer holds ends the word before the next one goes.
//!
//! The link's own rule (`core/link/src/app.rs`) says once more that nothing is armed unless the board has named the sum of the
//! open circuit's program. The proofs run the two together.

use super::circuit::{Bench, Stands, may_move};

/// 16 bytes that name what is plugged where: `Keys::joined` of the open circuit.
pub type Wired = [u8; 16];

/// What is worked out of a circuit, at one moment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Checked {
    pub wired: Wired,
    pub safety: [Stands; 4],
    /// [`as_meant`].
    pub as_meant: Option<Stands>,
}

/// How what is built stands against what is meant. `None` where no net says what is meant: then the rules of safety and the
/// person's list decide alone. `says_both`: the circuit also says what is plugged where. `is_unlike`: the two differ anywhere.
///
/// The rules of safety pass for a wire that is in the wrong hole and harms nothing, such as a servo's signal in the 5 V. The
/// file itself says that this is not the circuit that was meant, so nothing moves.
pub fn as_meant(has_nets: bool, says_both: bool, is_unlike: bool) -> Option<Stands> {
    match (has_nets, says_both, is_unlike) {
        (false, ..) => None,
        (true, false, _) => Some(Stands::NotKnown),
        (true, true, true) => Some(Stands::Failed),
        (true, true, false) => Some(Stands::Passed),
    }
}

/// What the app keeps of the open circuit while a board is on the desk.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Desk {
    /// What is plugged where, in the circuit as it is open. `None` while it is read, and when it is no circuit.
    pub wired: Option<Wired>,
    /// The list that the person said the bench is like.
    pub confirmed: Option<Wired>,
    /// The four rules of safety as they were worked out last. A tap does not read it.
    pub safety: [Stands; 4],
    /// The same for [`as_meant`]. What was not read is not known, which is not the same as `None`.
    pub as_meant: Option<Stands>,
    /// The word ended and nobody took it back: the board stopped by itself, or its link is gone.
    pub has_lapsed: bool,
}

impl Desk {
    pub const START: Desk = Desk { wired: None, confirmed: None, safety: [Stands::NotKnown; 4], as_meant: Some(Stands::NotKnown), has_lapsed: false };
}

/// What the link says at this moment.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Linked {
    /// The person's word for this link stands.
    pub is_allowed: bool,
    pub is_same_kind: bool,
    /// The board has reported the sum of the open circuit's program. The bound behind `survives` is of a controller that runs
    /// and holds its program, so nothing less will do.
    pub is_same_program: bool,
}

/// A kind of board, and the sum of a program.
pub type Runs = (u16, [u8; 16]);

/// Compares what the board said last, its kind and the sum that it holds, with the controller of the open circuit.
pub fn linked(is_allowed: bool, told: Option<(u16, Option<[u8; 16]>)>, open: Option<Runs>) -> Linked {
    let (is_same_kind, is_same_program) = match (told, open) {
        (Some((kind, holds)), Some((wanted, sum))) => (kind == wanted, holds == Some(sum)),
        _ => (false, false),
    };
    Linked { is_allowed, is_same_kind, is_same_program }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Happens {
    /// Another circuit is open or the open one was edited, however little. First with nothing, then with what was read.
    Edited(Option<Checked>),
    /// "The bench is like this", under the list with this name.
    Confirmed(Wired),
    /// "Let it move", with everything as it was worked out for this tap.
    Tapped(Option<Checked>),
    /// The board said something.
    Heard,
    /// A slider moved.
    Slid,
    /// The person stopped it.
    Stopped,
    /// The app left the screen.
    Left,
}

/// What the link is asked to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Ask {
    Nothing,
    /// `App::open`, which ends the word.
    Open,
    /// `App::allow`.
    Allow,
    /// `App::take_back`.
    TakeBack,
}

/// What `may_move` reads, from what is kept and what the link says.
pub fn bench(desk: &Desk, linked: &Linked) -> Bench {
    Bench {
        is_allowed: linked.is_allowed,
        safety: desk.safety,
        as_meant: desk.as_meant,
        is_same_kind: linked.is_same_kind,
        is_same_program: linked.is_same_program,
        is_confirmed: match (&desk.wired, &desk.confirmed) {
            (Some(wired), Some(confirmed)) => *wired == *confirmed,
            _ => false,
        },
    }
}

/// Whether it may move once the person's word is there.
fn waits_for_word(desk: &Desk, linked: &Linked) -> bool {
    may_move(&Bench { is_allowed: true, ..bench(desk, linked) })
}

pub fn step(desk: Desk, linked: Linked, happens: Happens) -> (Desk, Ask) {
    match happens {
        Happens::Edited(read) => {
            let next = with(desk, read);
            // What was confirmed before an edit stands while the same is plugged where it was.
            let confirmed = match read {
                Some(read) if desk.confirmed != Some(read.wired) => None,
                _ => desk.confirmed,
            };
            (Desk { confirmed, has_lapsed: false, ..next }, Ask::Open)
        }
        Happens::Tapped(read) => {
            let next = with(desk, read);
            match (waits_for_word(&next, &linked), linked.is_allowed) {
                (true, true) => (next, Ask::Nothing),
                (true, false) => (Desk { has_lapsed: false, ..next }, Ask::Allow),
                (false, true) => (next, Ask::TakeBack),
                (false, false) => (next, Ask::Nothing),
            }
        }
        Happens::Stopped => (Desk { has_lapsed: false, ..desk }, Ask::TakeBack),
        Happens::Left => (desk, Ask::TakeBack),
        Happens::Confirmed(wired) if desk.wired == Some(wired) => {
            let next = Desk { confirmed: Some(wired), ..desk };
            (next, stays(&next, &linked))
        }
        Happens::Confirmed(_) | Happens::Heard | Happens::Slid => (desk, stays(&desk, &linked)),
    }
}

fn with(desk: Desk, read: Option<Checked>) -> Desk {
    match read {
        Some(Checked { wired, safety, as_meant }) => Desk { wired: Some(wired), safety, as_meant, ..desk },
        None => Desk { wired: None, safety: [Stands::NotKnown; 4], as_meant: Some(Stands::NotKnown), ..desk },
    }
}

/// The word goes as soon as something that it needs does.
fn stays(desk: &Desk, linked: &Linked) -> Ask {
    if linked.is_allowed && !may_move(&bench(desk, linked)) { Ask::TakeBack } else { Ask::Nothing }
}

/// What the assistant asks of a board. To let one move and to say that the bench is like the list are the person's alone, so
/// there is no word for them here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum AssistantAsks {
    /// Another number for a value that a person moves.
    Value,
    Stop,
}

/// What becomes of it, for [`step`]. `None`: it is refused and nothing happens. A value goes only while the board may move by the
/// person's word, which is asked anew here, and "stop" always counts.
pub fn assistant(desk: &Desk, linked: &Linked, asks: AssistantAsks) -> Option<Happens> {
    match asks {
        AssistantAsks::Stop => Some(Happens::Stopped),
        AssistantAsks::Value if may_move(&bench(desk, linked)) => Some(Happens::Slid),
        AssistantAsks::Value => None,
    }
}

/// After the board has said something, and after its link is gone: whether the word was there before that and is now.
pub fn after(desk: Desk, had_word: bool, has_word: bool) -> Desk {
    Desk { has_lapsed: !has_word && (had_word || desk.has_lapsed), ..desk }
}

// ---- What the panel shows

/// Bluetooth on this device.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum BenchRadio {
    /// The system has not said yet.
    Unknown,
    On,
    Off,
    /// The person has not let Rev0 use it.
    Refused,
    /// This device has none.
    Missing,
}

/// A board near that this Rev0 has no link with.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Other {
    /// Another Rev0 installed it.
    Stranger,
    OlderBoard,
    OlderApp,
}

/// Which side is older, when a board speaks another version of the link.
pub const fn older(boards: u8, own: u8) -> Other {
    if boards < own { Other::OlderBoard } else { Other::OlderApp }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum BoardIs {
    Idle,
    Armed,
    Safe,
}

/// Everything that the sign of the board follows from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Sight {
    pub radio: BenchRadio,
    /// This device has put Rev0 on a board before.
    pub has_key: bool,
    pub other: Option<Other>,
    /// What the board said last on this link. `None`: no link.
    pub board: Option<BoardIs>,
    pub linked: Linked,
    /// The open circuit has one program that a board can run.
    pub has_program: bool,
    /// The board refused the program, and sending it again would not help.
    pub is_refused: bool,
    pub has_lapsed: bool,
}

/// The one sign in the row of the board.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum BenchSign {
    BluetoothOff,
    BluetoothRefused,
    BluetoothMissing,
    /// Rev0 was never put on a board from here.
    NoBoard,
    Looking,
    /// It was moving when its link went.
    Lost,
    Stranger,
    OlderBoard,
    OlderApp,
    /// It is linked and the open circuit asks nothing of it.
    NoProgram,
    OtherKind,
    ProgramRefused,
    Sending,
    Linked,
    /// The word was given and the board has not answered yet.
    Starting,
    Moves,
    /// The word is gone and the board has not said yet that it stands still.
    Stopping,
    StoppedByItself,
}

pub fn sign(sight: &Sight) -> BenchSign {
    match sight.radio {
        BenchRadio::Off => return BenchSign::BluetoothOff,
        BenchRadio::Refused => return BenchSign::BluetoothRefused,
        BenchRadio::Missing => return BenchSign::BluetoothMissing,
        BenchRadio::On | BenchRadio::Unknown => {}
    }
    let Some(board) = sight.board else {
        return match (sight.has_lapsed, sight.other, sight.has_key) {
            (true, ..) => BenchSign::Lost,
            (_, Some(Other::Stranger), _) => BenchSign::Stranger,
            (_, Some(Other::OlderBoard), _) => BenchSign::OlderBoard,
            (_, Some(Other::OlderApp), _) => BenchSign::OlderApp,
            (_, None, false) => BenchSign::NoBoard,
            (_, None, true) => BenchSign::Looking,
        };
    };
    if sight.linked.is_allowed {
        return if board == BoardIs::Armed { BenchSign::Moves } else { BenchSign::Starting };
    }
    if board == BoardIs::Armed {
        return BenchSign::Stopping;
    }
    if board == BoardIs::Safe || sight.has_lapsed {
        return BenchSign::StoppedByItself;
    }
    if !sight.has_program {
        BenchSign::NoProgram
    } else if !sight.linked.is_same_kind {
        BenchSign::OtherKind
    } else if sight.linked.is_same_program {
        BenchSign::Linked
    } else if sight.is_refused {
        BenchSign::ProgramRefused
    } else {
        BenchSign::Sending
    }
}

/// The first thing that a tap on "Let it move" still needs. `None`: nothing, and the switch can be tapped.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum BenchNeeds {
    /// The open project is no circuit, or it is being read.
    Circuit,
    /// A rule of safety is broken.
    Safety,
    /// A rule of safety cannot be said. That is not a pass.
    SafetyKnown,
    /// It is not wired as its nets say.
    Meant,
    /// Its nets say what is meant, and nothing says what is plugged where.
    MeantKnown,
    Board,
    SameKind,
    /// The board has not said that it holds the program.
    Program,
    Confirmed,
}

pub fn needs(desk: &Desk, linked: &Linked, is_linked: bool) -> Option<BenchNeeds> {
    let bench = bench(desk, linked);
    if desk.wired.is_none() {
        Some(BenchNeeds::Circuit)
    } else if bench.safety.contains(&Stands::Failed) {
        Some(BenchNeeds::Safety)
    } else if bench.safety.contains(&Stands::NotKnown) {
        Some(BenchNeeds::SafetyKnown)
    } else if bench.as_meant == Some(Stands::Failed) {
        Some(BenchNeeds::Meant)
    } else if bench.as_meant == Some(Stands::NotKnown) {
        Some(BenchNeeds::MeantKnown)
    } else if !is_linked {
        Some(BenchNeeds::Board)
    } else if !bench.is_same_kind {
        Some(BenchNeeds::SameKind)
    } else if !bench.is_same_program {
        Some(BenchNeeds::Program)
    } else if !bench.is_confirmed {
        Some(BenchNeeds::Confirmed)
    } else {
        None
    }
}

/// Whether "Stop" stands on the screen, whatever else is open there: while the word stands, and until the board says that it
/// stands still.
pub fn shows_stop(is_allowed: bool, board: Option<BoardIs>) -> bool {
    is_allowed || board == Some(BoardIs::Armed)
}

// ---- Putting Rev0 on a board

/// Where the sheet stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(kani), derive(uniffi::Enum))]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum BenchInstallStep {
    /// This build of the app has no firmware in it.
    NotInBuild,
    /// Take the servo's supply wire out.
    SupplyOut,
    /// Hold the button and plug the board in.
    HoldAndPlug,
    /// Choose the drive.
    Choose,
    /// The file is on the drive, and the board starts.
    Waiting,
    /// The board spoke with the key of this very file.
    Installed,
    DidNotStart,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub struct Install {
    pub step: BenchInstallStep,
    /// Seconds since the file was copied.
    pub waited: u32,
    /// A file with a key was handed to the system, and no board has spoken with that key yet.
    pub is_key_out: bool,
}

/// How many seconds a board has to start after the copy.
pub const STARTS_WITHIN: u32 = 30;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(kani, derive(kani::Arbitrary))]
pub enum Installs {
    Begin { has_firmware: bool },
    Next,
    Back,
    /// The file goes to the system's picker. Its key is kept from before that.
    HandedOver,
    /// The system says that the file is copied. When it says otherwise, nothing is concluded from that: the drive is gone as
    /// soon as the last block is on it, which can look like a copy that failed.
    Copied,
    Second,
    /// A board proved that it has the key of this file.
    Spoke,
}

/// The step of the sheet.
pub fn install(now: Install, happens: Installs) -> Install {
    use BenchInstallStep::*;
    let at = |step| Install { step, waited: 0, ..now };
    match (now.step, happens) {
        // A file that nobody copied can still go to a board. One that was copied is that board's alone.
        (step, Installs::Begin { has_firmware }) => {
            let is_copied = matches!(step, Waiting | Installed | DidNotStart);
            let step = if has_firmware { SupplyOut } else { NotInBuild };
            Install { step, waited: 0, is_key_out: now.is_key_out && !is_copied }
        }
        // Before all others: a board that speaks has started, however late and whatever the system said of the copy.
        (_, Installs::Spoke) if now.is_key_out => Install { step: Installed, waited: 0, is_key_out: false },
        (SupplyOut, Installs::Next) => at(HoldAndPlug),
        (HoldAndPlug, Installs::Next) => at(Choose),
        (HoldAndPlug, Installs::Back) => at(SupplyOut),
        (Choose, Installs::Back) => at(HoldAndPlug),
        (Choose, Installs::HandedOver) => Install { is_key_out: true, ..now },
        (Choose, Installs::Copied) if now.is_key_out => at(Waiting),
        (Waiting, Installs::Second) if now.waited + 1 >= STARTS_WITHIN => at(DidNotStart),
        (Waiting, Installs::Second) => Install { waited: now.waited + 1, ..now },
        _ => now,
    }
}

/// How many boards this device keeps the keys of.
pub const KEYS: usize = 16;
pub const KEY: usize = 32;

/// The keys that are kept, one after the other, with a new one first. The oldest goes when there are more than [`KEYS`].
pub fn with_key(kept: &[u8], key: &[u8; KEY]) -> Vec<u8> {
    let mut all = Vec::with_capacity(kept.len() + KEY);
    all.extend_from_slice(key);
    let whole = kept.len() / KEY;
    let count = if whole < KEYS { whole } else { KEYS - 1 };
    all.extend_from_slice(&kept[..count * KEY]);
    all
}
