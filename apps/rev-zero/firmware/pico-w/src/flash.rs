//! What the board keeps in its flash: its key, which only an install writes, and the two copies of the session's number.

use embassy_rp::Peri;
use embassy_rp::flash::Flash;
use embassy_rp::mode::Blocking;
use embassy_rp::peripherals::FLASH;
use rev_zero_link::board::PICO_W;
use rev_zero_link::hmac::Key;
use rev_zero_link::session::{self, Copy};
use rev_zero_link::uf2::{self, KEY_PAGE, SECTOR};

const SIZE: usize = 2 << 20;

pub struct Memory {
    flash: Flash<'static, Blocking, SIZE>,
    places: uf2::Flash,
}

impl Memory {
    pub fn new(flash: Peri<'static, FLASH>) -> Memory {
        let places = uf2::flash(PICO_W).unwrap();
        assert!(places.length as usize == SIZE);
        Memory {
            flash: Flash::new_blocking(flash),
            places,
        }
    }

    fn read<const N: usize>(&mut self, address: u32) -> [u8; N] {
        let mut bytes = [0; N];
        self.flash
            .blocking_read(address - self.places.start, &mut bytes)
            .unwrap();
        bytes
    }

    pub fn key(&mut self) -> Option<Key> {
        uf2::read_key(&self.read::<KEY_PAGE>(self.places.key()))
    }

    fn copies(&mut self) -> [Copy; 2] {
        [self.read(self.places.copy(0)), self.read(self.places.copy(1))]
    }

    /// The next session's number, when it is in flash. The processor stands still while the sector is erased.
    pub fn number(&mut self) -> Option<u32> {
        let next = session::next(&self.copies())?;
        let at = self.places.copy(next.place) - self.places.start;
        self.flash.blocking_erase(at, at + SECTOR).ok()?;
        self.flash.blocking_write(at, &next.copy).ok()?;
        (session::newest(&self.copies()) == Some(next.number)).then_some(next.number)
    }
}
