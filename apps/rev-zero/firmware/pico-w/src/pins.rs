//! Puts what [`Board::pin`] says on the pins, and makes every other pin that is free an input.
//!
//! Each of the eight wave makers counts microseconds. It runs from the start and is never stopped: it takes a new length and a
//! new period only where one wave ends and the next begins (RP2040 datasheet, 4.5.2.3), so no wave is ever cut or doubled. A pin
//! that is to be low after a wave therefore gets a wave of nought: the pulse that has begun ends as it was meant. A servo that got
//! a piece of one would turn to where the piece says.

use embassy_rp::clocks::clk_sys_freq;
use embassy_rp::pac;
use rev_zero_link::board::Board;
use rev_zero_link::table::{CHANNELS, Out};

const WAVE: u8 = 4;
const PLAIN: u8 = 5;
const NOBODY: u8 = 31;

pub struct Pins {
    now: [Option<(u8, Out)>; CHANNELS],
}

impl Pins {
    /// The pins are inputs with their pulls down, as the chip's start leaves them.
    pub fn new() -> Pins {
        for slice in 0..8 {
            let maker = pac::PWM.ch(slice);
            maker.div().write(|w| w.set_int((clk_sys_freq() / 1_000_000) as u8));
            // Until a program says how long its waves are it looks for one every millisecond.
            maker.top().write(|w| w.set_top(999));
            maker.csr().write(|w| w.set_en(true));
        }
        Pins { now: [None; CHANNELS] }
    }

    pub fn put(&mut self, board: &Board) {
        let next = core::array::from_fn(|channel| board.pin(channel));
        if next == self.now {
            return;
        }
        for (pin, _) in self.now.iter().flatten() {
            if !next.iter().flatten().any(|(other, _)| other == pin) {
                input(*pin);
            }
        }
        for (one, before) in next.iter().zip(&self.now) {
            if let (Some((pin, out)), true) = (one, one != before) {
                put(*pin, *out);
            }
        }
        self.now = next;
    }
}

fn control(pin: u8) -> pac::common::Reg<pac::io::regs::GpioCtrl, pac::common::RW> {
    pac::IO_BANK0.gpio(pin as usize).ctrl()
}

/// How long the waves on a pin are high, from the next one on.
fn high(pin: u8, micros: u16) {
    pac::PWM.ch(pin as usize / 2 % 8).cc().modify(|w| {
        if pin.is_multiple_of(2) {
            w.set_a(micros)
        } else {
            w.set_b(micros)
        }
    });
}

fn is_wave(pin: u8) -> bool {
    control(pin).read().funcsel() == WAVE
}

fn input(pin: u8) {
    let was_wave = is_wave(pin);
    control(pin).write(|w| w.set_funcsel(NOBODY));
    pac::SIO.gpio_oe(0).value_clr().write_value(1 << pin);
    if was_wave {
        high(pin, 0);
    }
}

fn put(pin: u8, out: Out) {
    match out {
        Out::Open => input(pin),
        Out::Level(false) if is_wave(pin) => high(pin, 0),
        Out::Level(is_high) => {
            let level = pac::SIO.gpio_out(0);
            if is_high { level.value_set() } else { level.value_clr() }.write_value(1 << pin);
            pac::SIO.gpio_oe(0).value_set().write_value(1 << pin);
            let was_wave = is_wave(pin);
            control(pin).write(|w| w.set_funcsel(PLAIN));
            if was_wave {
                high(pin, 0);
            }
        }
        // `board::fits` has let by only a period of at most 65,535, and `table::out` a wave that is high for no more than that. At
        // the whole period the pin stays high.
        Out::Wave { period, high: micros } => {
            pac::PWM
                .ch(pin as usize / 2 % 8)
                .top()
                .write(|w| w.set_top((period - 1) as u16));
            high(pin, micros as u16);
            control(pin).write(|w| w.set_funcsel(WAVE));
        }
    }
}
