//! The open circuit beside a board on the person's desk, for the app: what the panel reads, the link's bytes, and the file that
//! puts Rev0 on a board.
//!
//! Nothing here decides: `protocol/bench.rs` says when a board may move and what is shown, `core/link` what is said to it, and
//! `protocol/wiring_rules.rs` how the rules stand. This hands each of them what the others say.
//!
//! The app sends the packets of every [`BenchAnswer`] in their order, and leaves the board when one says so.

use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use rev_zero_link::app::{App, Heard, Open};
use rev_zero_link::frame::{Mode, Packet, VERSION, is_wide_enough};
use rev_zero_link::hmac::{Key, Sum, sum};
use rev_zero_link::table::{self, ONE, VALUES};
use rev_zero_link::take::Refused;
use rev_zero_link::{board, uf2};
use sha2::{Digest, Sha256};

use super::circuit::{Circuit, Meant, Rule, Sets, Stands};
use super::usd::{self, Reading};
use super::wiring::{all_laws, meant, says_both};
use super::wiring_rules::{self, Names, RULES};
use super::{find, keys, lines, part_name, pin_name, program, rule_stands, sentences};
use crate::protocol::bench::{self, *};
use crate::protocol::units::ModelUnit;
use crate::values::{ValueScale, value_scale_between};

// ---- The open circuit

/// How a rule stands, with a sentence for each place where it is broken or cannot be said.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BenchRule {
    pub rule: Rule,
    pub stands: Stands,
    pub is_safety: bool,
    pub sentences: Vec<String>,
}

/// A value of the program that a person moves.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BenchSlider {
    /// Its place in the board's table.
    pub value: u8,
    pub name: String,
    /// Where the file names one that the app has words for.
    pub unit: Option<ModelUnit>,
    pub scale: ValueScale,
}

/// What the panel says of the open circuit.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BenchPage {
    /// The worst of the rules, and of whether what is built is what is meant.
    pub stands: Stands,
    /// Those that have not passed.
    pub rules: Vec<BenchRule>,
    /// `None`: the file does not say what is meant.
    pub as_meant: Option<Stands>,
    /// Where what is built is not what is meant.
    pub unlike: Vec<String>,
    /// What is plugged where.
    pub plugged: Vec<String>,
    pub sliders: Vec<BenchSlider>,
    /// Why no board can run it.
    pub no_program: Option<String>,
}

struct Program {
    open: Open,
    /// The table's bytes, as the board takes them.
    bytes: Vec<u8>,
    starts: [i64; VALUES],
    /// `Some` for a value that a person moves.
    ends: [Option<[i64; 2]>; VALUES],
}

/// The open circuit, read once after an edit.
#[derive(uniffi::Object)]
pub struct BenchReading {
    circuit: Circuit,
    wired: Wired,
    program: Option<Program>,
    page: BenchPage,
}

/// Why a circuit cannot be shown beside a board.
#[derive(Debug, Clone, thiserror::Error, uniffi::Error)]
pub enum BenchProblem {
    #[error("{reason}")]
    Reading { reason: String },
}

pub(crate) fn problem(reason: impl ToString) -> BenchProblem {
    BenchProblem::Reading { reason: reason.to_string() }
}

/// Whether a file of a project says that something in it is a circuit. It is asked of every file, so it only looks for the name,
/// or for the words that a circuit's script begins with (D970).
#[uniffi::export]
pub fn bench_is_in(text: &str) -> bool {
    ["TauElecCircuitAPI", "<board", "<group", "<subcircuit"].iter().any(|word| text.contains(word))
}

/// How what is built stands against what is meant. `None` for a circuit whose file does not say what is meant.
pub fn wired_as_meant(circuit: &Circuit, sets: &Sets) -> Option<Stands> {
    let says_both = says_both(circuit);
    bench::as_meant(!circuit.nets.is_empty(), says_both, says_both && meant(circuit, sets) != Meant::default())
}

impl BenchReading {
    /// The first of the circuits that were read. `None` when there is none.
    pub(crate) fn of(read: Result<Reading, usd::Refused>) -> Result<Option<Self>, BenchProblem> {
        let read = read.map_err(problem)?;
        if let Some(newer) = read.newer.first() {
            return Err(problem(newer));
        }
        let Some(written) = read.circuits.into_iter().next() else { return Ok(None) };
        let (model, root) = (&written.model, written.path.as_str());
        let circuit = &model.circuit;
        let found = find(circuit).map_err(|_| problem("Two of its parts feed each other in a circle."))?;
        let pin = |pin: u32| pin_name(model, root, pin);
        let part = |part: u32| part_name(model, root, part).to_owned();
        let mut rules: Vec<BenchRule> = RULES
            .iter()
            .map(|rule| {
                let (stands, found) = rule_stands(*rule, circuit, &found);
                let names = Names { pin: &pin, part: &part };
                let mut sentences: Vec<String> = found.iter().map(|one| wiring_rules::sentence(circuit, one, &names)).collect();
                sentences.dedup();
                BenchRule { rule: *rule, stands, is_safety: rule.is_safety(), sentences }
            })
            .collect();
        let as_meant = wired_as_meant(circuit, &found.sets);
        let unlike = if as_meant == Some(Stands::Failed) { sentences(model, root, &meant(circuit, &found.sets)) } else { Vec::new() };
        let mut stands = as_meant.unwrap_or(Stands::Passed);
        for rule in &rules {
            stands = wiring_rules::worse(stands, rule.stands);
        }
        rules.retain(|rule| rule.stands != Stands::Passed);

        let (program, sliders, no_program) = match written.programs.as_slice() {
            [] => (None, Vec::new(), Some("Nothing in this circuit runs a program.".to_owned())),
            [one] => match runs(one, circuit) {
                Ok((program, sliders)) => (Some(program), sliders, None),
                Err(why) => (None, Vec::new(), Some(why)),
            },
            _ => (None, Vec::new(), Some("This circuit has more than one board with a program. Rev0 can only link to one.".to_owned())),
        };
        let page = BenchPage { stands, rules, as_meant, unlike, plugged: lines(model, root), sliders, no_program };
        let wired = keys(model, root, &found).joined.0;
        Ok(Some(BenchReading { circuit: written.model.circuit, wired, program, page }))
    }

    /// The four rules of safety, and whether it is wired as meant, worked out now.
    fn checked(&self) -> Checked {
        let sets = super::wiring::sets(&self.circuit);
        Checked {
            wired: self.wired,
            safety: wiring_rules::safety(&self.circuit, &sets, &all_laws(&self.circuit)),
            as_meant: wired_as_meant(&self.circuit, &sets),
        }
    }

    fn open(&self) -> Option<Open> {
        self.program.as_ref().map(|program| program.open)
    }
}

#[uniffi::export]
impl BenchReading {
    pub fn page(&self) -> BenchPage {
        self.page.clone()
    }
}

fn unit_named(name: &str) -> Option<ModelUnit> {
    match name {
        "deg" => Some(ModelUnit::Degree),
        "rad" => Some(ModelUnit::Radian),
        "s" => Some(ModelUnit::Second),
        "mm" => Some(ModelUnit::Millimetre),
        "m" => Some(ModelUnit::Metre),
        _ => None,
    }
}

fn runs(program: &program::Program, circuit: &Circuit) -> Result<(Program, Vec<BenchSlider>), String> {
    let kind = board::kind_of(&program.board).ok_or_else(|| format!("Rev0 has nothing for the board “{}” yet.", program.board))?;
    let (table, order) = program.table_in_order(circuit).map_err(|why| format!("No board can run its program: {why}."))?;
    let mut bytes = [0; table::BYTES];
    let length = table::write(&table, &mut bytes);
    let bytes = bytes[..length].to_vec();
    let mut starts = [0; VALUES];
    let mut ends = [None; VALUES];
    let mut sliders = Vec::new();
    for (place, from) in order.iter().enumerate() {
        let (value, said) = (&table.value[place], &program.values[*from]);
        starts[place] = value.start;
        if !value.is_live {
            continue;
        }
        ends[place] = Some([value.least, value.most]);
        // One without ends has no slider, and stays at its start.
        let (Some(least), Some(most)) = (said.least, said.most) else { continue };
        let unit = said.unit.as_deref().and_then(unit_named);
        let scale = value_scale_between(least, most, None, unit, None);
        sliders.push(BenchSlider { value: place as u8, name: said.name.clone(), unit, scale });
    }
    Ok((Program { open: Open { kind, sum: sum(&bytes) }, bytes, starts, ends }, sliders))
}

// ---- The link

/// Everything that the panel and the sheet show of the board.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BenchShown {
    pub sign: BenchSign,
    /// What a tap on the switch still needs.
    pub needs: Option<BenchNeeds>,
    /// The switch is on.
    pub is_allowed: bool,
    pub shows_stop: bool,
    /// A board is linked.
    pub is_linked: bool,
    pub is_confirmed: bool,
    pub install: BenchInstallStep,
    /// Where each slider stands, by its place in the board's table.
    pub at: Vec<f64>,
}

#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BenchAnswer {
    /// What goes to the board, one write each, in this order.
    pub packets: Vec<Vec<u8>>,
    /// End this connection, and do not come back to this board for a while.
    pub leaves: bool,
    pub shown: BenchShown,
}

/// The key of one file, and what the Keychain has to have before that file goes anywhere.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BenchKey {
    pub key: Vec<u8>,
    pub keeps: Vec<u8>,
}

struct Inner {
    keys: Vec<Key>,
    desk: Desk,
    reading: Option<Arc<BenchReading>>,
    radio: BenchRadio,
    other: Option<Other>,
    link: Option<App>,
    /// The key of the board that is linked.
    linked_with: Option<Key>,
    /// Where the sliders stand, and what was said to the board on this link.
    wanted: [i64; VALUES],
    sent: [Option<i64>; VALUES],
    install: Install,
    installs: Option<Key>,
}

/// One board on the desk.
#[derive(uniffi::Object)]
pub struct BenchLink(Mutex<Inner>);

/// What a board offers and where frames go, as the system's Bluetooth wants them.
#[derive(uniffi::Record, Clone, Debug, PartialEq)]
pub struct BenchService {
    pub service: String,
    pub to_board: String,
    pub from_board: String,
}

#[uniffi::export]
pub fn bench_service() -> BenchService {
    BenchService { service: uuid(board::SERVICE), to_board: uuid(board::TO_BOARD), from_board: uuid(board::FROM_BOARD) }
}

fn uuid(number: u128) -> String {
    let all = format!("{number:032X}");
    [&all[..8], &all[8..12], &all[12..16], &all[16..20], &all[20..]].join("-")
}

/// Bytes of the system's generator, as many as the core asked for. Others are not random enough to be taken.
fn random<const N: usize>(bytes: &[u8]) -> Option<[u8; N]> {
    bytes.try_into().ok()
}

impl Inner {
    fn told(&self) -> Option<rev_zero_link::frame::Told> {
        self.link.as_ref().and_then(App::told)
    }

    fn linked(&self) -> Linked {
        let is_allowed = self.link.as_ref().is_some_and(App::is_allowed);
        let open = self.reading.as_ref().and_then(|reading| reading.open());
        bench::linked(is_allowed, self.told().map(|told| (told.kind, told.holds)), open.map(|open| (open.kind, open.sum)))
    }

    fn board(&self) -> Option<BoardIs> {
        self.told().map(|told| match told.mode {
            Mode::Idle => BoardIs::Idle,
            Mode::Armed => BoardIs::Armed,
            Mode::Safe => BoardIs::Safe,
        })
    }

    /// Asks the rule, and has the link do what it says.
    fn happens(&mut self, happens: Happens, packets: &mut Vec<Packet>) {
        let (desk, ask) = step(self.desk, self.linked(), happens);
        self.desk = desk;
        let open = self.reading.as_ref().and_then(|reading| reading.open());
        let Some(link) = &mut self.link else { return };
        packets.extend(match ask {
            Ask::Nothing => None,
            Ask::Open => link.open(open),
            Ask::Allow => {
                link.allow();
                None
            }
            Ask::TakeBack => link.take_back(),
        });
    }

    fn hear(&mut self, bytes: &[u8], own: Sum, packets: &mut Vec<Packet>) -> bool {
        self.happens(Happens::Heard, packets);
        let had_word = self.linked().is_allowed;
        let heard = match &mut self.link {
            Some(link) => link.hear(bytes, own),
            None => self.find(bytes, own),
        };
        self.desk = after(self.desk, had_word, self.linked().is_allowed);
        match heard {
            Heard::Nothing => false,
            // Whoever is linked has proved it, so this is not from the board.
            Heard::Stranger | Heard::Version(_) if self.link.is_some() => false,
            Heard::Stranger => {
                self.other = Some(Other::Stranger);
                true
            }
            Heard::Version(version) => {
                self.other = Some(older(version, VERSION));
                true
            }
            Heard::Taken(packet) => {
                packets.extend(packet);
                self.other = None;
                if self.installs.is_some() && self.installs == self.linked_with {
                    self.install = install(self.install, Installs::Spoke);
                }
                self.says_what_is_open(packets);
                false
            }
        }
    }

    /// The first bytes of a board: which of the kept keys it has.
    fn find(&mut self, bytes: &[u8], own: Sum) -> Heard {
        let open = self.reading.as_ref().and_then(|reading| reading.open());
        for key in &self.keys {
            let mut link = App::new(*key);
            link.open(open);
            let heard = link.hear(bytes, own);
            if let Heard::Taken(_) = heard {
                (self.link, self.linked_with) = (Some(link), Some(*key));
                return heard;
            }
        }
        // Without its key: whether it is a board at all, and of which version.
        App::new([0; 32]).hear(bytes, own)
    }

    /// The program while the board does not hold it, and then each slider that it has not been told of. With every tick, so that
    /// a finger that moves fast does not fill the way to the board.
    fn says_what_is_open(&mut self, packets: &mut Vec<Packet>) {
        let (Some(link), Some(reading)) = (&mut self.link, &self.reading) else { return };
        let Some(program) = &reading.program else { return };
        if !link.agrees() {
            self.sent = [None; VALUES];
            while let Some(piece) = link.piece(&program.bytes) {
                packets.push(piece);
            }
            return;
        }
        for (place, (wanted, sent)) in self.wanted.iter().zip(&mut self.sent).enumerate() {
            if program.ends[place].is_some() && *sent != Some(*wanted) {
                if let Some(packet) = link.set(place as u8, *wanted) {
                    packets.push(packet);
                    *sent = Some(*wanted);
                }
            }
        }
    }

    fn slide(&mut self, value: u8, to: f64) {
        let ends = self.reading.as_ref().and_then(|reading| *reading.program.as_ref()?.ends.get(value as usize)?);
        if let (Some([least, most]), Ok(to)) = (ends, program::counted(to)) {
            self.wanted[value as usize] = to.clamp(least, most);
        }
    }

    fn gone(&mut self) {
        let had_word = self.linked().is_allowed;
        if let Some(link) = &mut self.link {
            link.gone();
        }
        (self.link, self.linked_with, self.sent) = (None, None, [None; VALUES]);
        self.desk = after(self.desk, had_word, false);
    }

    fn shown(&self) -> BenchShown {
        let (linked, told, board) = (self.linked(), self.told(), self.board());
        let sight = Sight {
            radio: self.radio,
            has_key: !self.keys.is_empty(),
            other: self.other,
            board,
            linked,
            has_program: self.reading.as_ref().is_some_and(|reading| reading.program.is_some()),
            is_refused: told.and_then(|told| Refused::read(told.refused)).is_some_and(|why| !why.is_of_the_way()),
            has_lapsed: self.desk.has_lapsed,
        };
        BenchShown {
            sign: sign(&sight),
            needs: needs(&self.desk, &linked, board.is_some()),
            is_allowed: linked.is_allowed,
            shows_stop: shows_stop(linked.is_allowed, board),
            is_linked: board.is_some(),
            is_confirmed: bench::bench(&self.desk, &linked).is_confirmed,
            install: self.install.step,
            at: self.wanted.iter().map(|wanted| *wanted as f64 / ONE as f64).collect(),
        }
    }

    fn answer(&self, packets: Vec<Packet>, leaves: bool) -> BenchAnswer {
        BenchAnswer { packets: packets.iter().map(|packet| packet.bytes().to_vec()).collect(), leaves, shown: self.shown() }
    }
}

impl BenchLink {
    fn inner(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn does(&self, does: impl FnOnce(&mut Inner, &mut Vec<Packet>) -> bool) -> BenchAnswer {
        let (mut inner, mut packets) = (self.inner(), Vec::new());
        let leaves = does(&mut inner, &mut packets);
        inner.answer(packets, leaves)
    }
}

#[uniffi::export]
impl BenchLink {
    /// `keys` is what the Keychain has: the keys of every board that this device put Rev0 on, one after the other.
    #[uniffi::constructor]
    pub fn new(keys: Vec<u8>) -> Arc<Self> {
        Arc::new(BenchLink(Mutex::new(Inner {
            keys: keys.chunks_exact(KEY).filter_map(random).collect(),
            desk: Desk::START,
            reading: None,
            radio: BenchRadio::Unknown,
            other: None,
            link: None,
            linked_with: None,
            wanted: [0; VALUES],
            sent: [None; VALUES],
            install: Install { step: BenchInstallStep::SupplyOut, waited: 0, is_key_out: false },
            installs: None,
        })))
    }

    pub fn shown(&self) -> BenchShown {
        self.inner().shown()
    }

    pub fn radio(&self, radio: BenchRadio) -> BenchAnswer {
        self.does(|inner, _| {
            inner.radio = radio;
            if radio != BenchRadio::On {
                inner.gone();
            }
            false
        })
    }

    /// The project was edited, in any way. First with nothing, at once, and with what was read when that is there.
    pub fn edited(&self, reading: Option<Arc<BenchReading>>) -> BenchAnswer {
        self.does(|inner, packets| {
            if let Some(reading) = &reading {
                let program = reading.program.as_ref();
                // A slider stays where it is while the program is the same, and begins where a new one says.
                let is_same = |before: &Arc<BenchReading>| before.open() == reading.open();
                if !inner.reading.as_ref().is_some_and(is_same) {
                    inner.wanted = program.map_or([0; VALUES], |program| program.starts);
                }
                inner.sent = [None; VALUES];
            }
            let read = reading.as_ref().map(|reading| reading.checked());
            // The one from before stays for the sliders, and is not open.
            if let Some(reading) = reading {
                inner.reading = Some(reading);
                inner.happens(Happens::Edited(read), packets);
            } else {
                let before = inner.reading.take();
                inner.happens(Happens::Edited(None), packets);
                inner.reading = before;
            }
            false
        })
    }

    /// A board is connected and will say what it has to say. `carries`: how many bytes one packet takes.
    pub fn connected(&self, carries: u32) -> BenchAnswer {
        self.does(|inner, _| {
            inner.gone();
            !is_wide_enough(carries as usize)
        })
    }

    pub fn gone(&self) -> BenchAnswer {
        self.does(|inner, _| {
            inner.gone();
            false
        })
    }

    /// The bytes of one notification. `own` is 16 new bytes from the system's generator.
    pub fn hear(&self, bytes: &[u8], own: &[u8]) -> BenchAnswer {
        self.does(|inner, packets| random(own).is_some_and(|own| inner.hear(bytes, own, packets)))
    }

    /// "The bench is like this", under the list of this reading.
    pub fn confirm(&self, reading: Arc<BenchReading>) -> BenchAnswer {
        self.does(|inner, packets| {
            inner.happens(Happens::Confirmed(reading.wired), packets);
            false
        })
    }

    /// "Let it move". The rules of safety, and whether it is wired as meant, are worked out anew here.
    pub fn tap(&self) -> BenchAnswer {
        self.does(|inner, packets| {
            // Nothing is open while an edit is being read, whatever is still shown.
            let open = inner.reading.as_ref().filter(|_| inner.desk.wired.is_some());
            let read = open.map(|reading| reading.checked());
            inner.happens(Happens::Tapped(read), packets);
            false
        })
    }

    pub fn stop(&self) -> BenchAnswer {
        self.does(|inner, packets| {
            inner.happens(Happens::Stopped, packets);
            false
        })
    }

    /// The app left the screen.
    pub fn left(&self) -> BenchAnswer {
        self.does(|inner, packets| {
            inner.happens(Happens::Left, packets);
            false
        })
    }

    /// A slider moved. The board hears of it with its next tick.
    pub fn slide(&self, value: u8, to: f64) -> BenchAnswer {
        self.does(|inner, packets| {
            inner.slide(value, to);
            inner.happens(Happens::Slid, packets);
            false
        })
    }

    /// The assistant sets a value, as a person moves its slider. `None`: the person does not let the board move now, and nothing
    /// was changed.
    pub fn assistant_sets(&self, value: u8, to: f64) -> Option<BenchAnswer> {
        let mut inner = self.inner();
        let happens = assistant(&inner.desk, &inner.linked(), AssistantAsks::Value)?;
        let mut packets = Vec::new();
        inner.slide(value, to);
        inner.happens(happens, &mut packets);
        Some(inner.answer(packets, false))
    }

    /// The assistant stops the board, which nothing refuses.
    pub fn assistant_stops(&self) -> BenchAnswer {
        self.does(|inner, packets| {
            if let Some(happens) = assistant(&inner.desk, &inner.linked(), AssistantAsks::Stop) {
                inner.happens(happens, packets);
            }
            false
        })
    }

    /// Boards that were left are looked at again.
    pub fn looks_again(&self) -> BenchShown {
        let mut inner = self.inner();
        inner.other = None;
        inner.shown()
    }

    // ---- Putting Rev0 on a board

    pub fn install_begins(&self, has_firmware: bool) -> BenchShown {
        self.installs(Installs::Begin { has_firmware })
    }

    pub fn install_next(&self) -> BenchShown {
        self.installs(Installs::Next)
    }

    pub fn install_back(&self) -> BenchShown {
        self.installs(Installs::Back)
    }

    /// The key of the file that is about to go to the picker: `new`, 32 new bytes from the system's generator, or that of a
    /// file which was handed over before and never copied. `None` for what is no key.
    pub fn install_key(&self, new: &[u8]) -> Option<BenchKey> {
        let inner = self.inner();
        if let Some(key) = inner.installs.filter(|_| inner.install.is_key_out) {
            return Some(BenchKey { key: key.to_vec(), keeps: inner.keys.concat() });
        }
        random(new).map(|key| BenchKey { key: key.to_vec(), keeps: with_key(&inner.keys.concat(), &key) })
    }

    /// The file goes to the system's picker, and the Keychain has its key.
    pub fn install_hands_over(&self, key: BenchKey) -> BenchShown {
        let mut inner = self.inner();
        inner.keys = key.keeps.chunks_exact(KEY).filter_map(random).collect();
        inner.installs = random(&key.key);
        inner.install = install(inner.install, Installs::HandedOver);
        inner.shown()
    }

    pub fn install_copied(&self) -> BenchShown {
        self.installs(Installs::Copied)
    }

    /// Asked once a second while the sheet waits.
    pub fn install_waited(&self) -> BenchShown {
        self.installs(Installs::Second)
    }
}

impl BenchLink {
    fn installs(&self, happens: Installs) -> BenchShown {
        let mut inner = self.inner();
        inner.install = install(inner.install, happens);
        inner.shown()
    }
}

// ---- The file

/// The sum of the image that this app was made with. The build of the firmware holds its own result against the same file.
const IMAGE: &str = include_str!("../../../firmware/pico-w/image.sha256");

/// Whether these bytes are the image that belongs to this app.
#[uniffi::export]
pub fn bench_is_firmware(image: &[u8]) -> bool {
    let sum: String = Sha256::digest(image).iter().map(|byte| format!("{byte:02x}")).collect();
    // The chip erases whole sectors, and what is written of one alone is lost.
    image.len().is_multiple_of(uf2::SECTOR as usize) && IMAGE.split_whitespace().next() == Some(sum.as_str())
}

/// The file for one board: the image and this board's own key. `None` when either is not what it should be.
#[uniffi::export]
pub fn bench_file(image: &[u8], key: &[u8]) -> Option<Vec<u8>> {
    let key: Key = random(key)?;
    if !bench_is_firmware(image) {
        return None;
    }
    let flash = uf2::flash(board::PICO_W)?;
    let blocks = flash.blocks(image.len())?;
    let mut file = Vec::with_capacity(blocks as usize * uf2::BLOCK);
    let mut one = [0; uf2::BLOCK];
    for block in 0..blocks {
        if !flash.write(image, &key, block, &mut one) {
            return None;
        }
        file.extend_from_slice(&one);
    }
    Some(file)
}
