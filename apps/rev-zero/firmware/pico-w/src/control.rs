//! The one owner of the board, its pins and the watchdog. The Bluetooth side sends it what happened and gets packets back.

use core::sync::atomic::{AtomicBool, Ordering::Relaxed};

use embassy_futures::select::{Either, select};
use embassy_rp::Peri;
use embassy_rp::clocks::RoscRng;
use embassy_rp::peripherals::WATCHDOG;
use embassy_rp::watchdog::Watchdog;
use embassy_sync::blocking_mutex::raw::CriticalSectionRawMutex;
use embassy_sync::channel::Channel;
use embassy_sync::signal::Signal;
use embassy_time::{Duration, Instant, Timer};
use heapless::Vec;
use rev_zero_link::board::{Board, LEASE_TICKS, PICO_W, TICK_MILLIS};
use rev_zero_link::frame::{LONGEST, Packet};
use rev_zero_link::table::STEP_MILLIS;

use crate::flash::Memory;
use crate::pins::Pins;

pub enum Said {
    /// Nobody is connected, and the board asks whether it may be found.
    Alone,
    /// A central has connected and listens, over packets that are wide enough.
    Connected,
    /// The bytes of one write.
    Frame(Vec<u8, LONGEST>),
    Gone,
}

pub static SAID: Channel<CriticalSectionRawMutex, Said, 4> = Channel::new();
/// The newest packet. One that the radio had no time for is worth nothing once the next is there.
pub static SEND: Signal<CriticalSectionRawMutex, Packet> = Signal::new();
/// The board may be found.
pub static MAY_BE_FOUND: Signal<CriticalSectionRawMutex, ()> = Signal::new();

static IS_LINKED: AtomicBool = AtomicBool::new(false);
static HAS_KEY: AtomicBool = AtomicBool::new(true);
static IS_ALIVE: AtomicBool = AtomicBool::new(false);

pub fn is_linked() -> bool {
    IS_LINKED.load(Relaxed)
}

pub fn has_key() -> bool {
    HAS_KEY.load(Relaxed)
}

/// The radio has answered. Without this for [`SILENT_STEPS`] the chip starts anew.
pub fn alive() {
    IS_ALIVE.store(true, Relaxed);
}

const STEP: Duration = Duration::from_millis(STEP_MILLIS as u64);
/// The watchdog starts the chip anew when the loop below has not come round for so long. It is within the lease.
const WATCHDOG_MILLIS: u32 = 200;
const _: () = assert!(WATCHDOG_MILLIS >= 5 * STEP_MILLIS && WATCHDOG_MILLIS <= LEASE_TICKS as u32 * TICK_MILLIS);
/// Erasing a sector takes 45 ms, and 400 at the worst (W25Q16JV). No pin is driven then.
const FLASH_MILLIS: u32 = 2000;
/// 10 seconds. Starting the radio takes less than three.
const SILENT_STEPS: u32 = 10_000 / STEP_MILLIS;
/// How often the board tries to write a number before it stays silent until it is plugged in again. Flash that fails wears out.
const TRIES: u8 = 3;

fn feed(watchdog: &mut Watchdog<'static>, millis: u32) {
    watchdog.feed(Duration::from_millis(millis as u64));
}

/// Until the loop below runs, the pins are inputs, as at every start of the chip.
pub fn start(watchdog: Peri<'static, WATCHDOG>) -> Watchdog<'static> {
    let mut watchdog = Watchdog::new(watchdog);
    watchdog.start(Duration::from_millis(WATCHDOG_MILLIS as u64));
    watchdog
}

#[embassy_executor::task]
pub async fn run(mut memory: Memory, mut watchdog: Watchdog<'static>) -> ! {
    let mut board = Board::new(PICO_W, crate::FIRMWARE, memory.key());
    let mut pins = Pins::new();
    let (mut tries, mut silent) = (0, 0);
    let mut next = Instant::now() + STEP;
    HAS_KEY.store(memory.key().is_some(), Relaxed);
    loop {
        // The step is asked first, so frames cannot keep it waiting.
        match select(Timer::at(next), SAID.receive()).await {
            Either::First(()) => {
                if let Some(packet) = board.step() {
                    SEND.signal(packet);
                }
                silent = if IS_ALIVE.load(Relaxed) { 0 } else { silent + 1 };
                IS_ALIVE.store(false, Relaxed);
                if silent < SILENT_STEPS {
                    feed(&mut watchdog, WATCHDOG_MILLIS);
                }
                // Steps that were missed are not made up for: a value would go faster than it may.
                next = (next + STEP).max(Instant::now());
            }
            Either::Second(Said::Alone) => {
                while board.wants_number() && tries < TRIES {
                    tries += 1;
                    feed(&mut watchdog, FLASH_MILLIS);
                    if let Some(number) = memory.number() {
                        board.number(number);
                        tries = 0;
                    }
                    feed(&mut watchdog, WATCHDOG_MILLIS);
                }
                // Without a key it has nothing to say to anybody.
                if has_key() && !board.wants_number() {
                    MAY_BE_FOUND.signal(());
                }
            }
            Either::Second(Said::Connected) => {
                let mut noise = [0; 8];
                RoscRng.fill_bytes(&mut noise);
                board.connected(noise);
            }
            Either::Second(Said::Frame(bytes)) => board.hear(&bytes),
            Either::Second(Said::Gone) => {
                board.gone();
                SEND.reset();
            }
        }
        pins.put(&board);
        IS_LINKED.store(board.is_linked(), Relaxed);
    }
}
