//! Writes the firmware's file for a board: whole blocks, each inside its flash and each once. The last block is the board's own
//! key, so a copy that was cut short has none and speaks to nobody.
//!
//! The form is [UF2](https://github.com/microsoft/uf2): blocks of 512 bytes, each with 256 bytes for one page of flash.

use super::board::PICO_W;
use super::hmac::Key;

pub const BLOCK: usize = 512;
/// A page of flash, the least that is written at once.
pub const PAGE: usize = 256;
/// A sector of flash, the least that is erased at once.
pub const SECTOR: u32 = 4096;

/// The flash of a kind of board. The firmware's image comes first. The last three sectors are the key's and those of the two
/// copies of the session's number, which no file ever writes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Flash {
    /// Which chips take the file. Others ignore every block of it.
    pub family: u32,
    pub start: u32,
    pub length: u32,
}

/// The flash of a kind of board, or `None` for one that no file is written for.
pub fn flash(kind: u16) -> Option<Flash> {
    match kind {
        PICO_W => Some(Flash { family: 0xE48B_FF56, start: 0x1000_0000, length: 2 << 20 }),
        _ => None,
    }
}

impl Flash {
    /// Where the page of the key is, and where the image has to have ended.
    pub fn key(&self) -> u32 {
        self.start + self.length - 3 * SECTOR
    }

    /// Where a copy of the session's number is: `place` is `session::Next::place`.
    pub fn copy(&self, place: usize) -> u32 {
        self.start + self.length - if place == 0 { 2 * SECTOR } else { SECTOR }
    }

    /// How many blocks the file has for an image of so many bytes. `None` for no image, and for one that would reach the key.
    pub fn blocks(&self, image: usize) -> Option<u32> {
        if image == 0 || image > (self.key() - self.start) as usize {
            return None;
        }
        Some(image.div_ceil(PAGE) as u32 + 1)
    }

    /// Where the block of a number goes.
    pub fn address(&self, block: u32, blocks: u32) -> u32 {
        if block + 1 == blocks { self.key() } else { self.start + block * PAGE as u32 }
    }

    /// One block of the file. The app writes them all, from nought to `blocks(image.len())`, one after the other. `image` is what
    /// the flash holds from its start. `false`, and nothing written, when there is no such block.
    pub fn write(&self, image: &[u8], key: &Key, block: u32, to: &mut [u8; BLOCK]) -> bool {
        let Some(blocks) = self.blocks(image.len()) else { return false };
        if block >= blocks {
            return false;
        }
        *to = [0; BLOCK];
        let head =
            [0x0A32_4655, 0x9E5D_5157, HAS_FAMILY, self.address(block, blocks), PAGE as u32, block, blocks, self.family];
        let mut at = 0;
        while at < 8 {
            put(to, at * 4, head[at]);
            at += 1;
        }
        put(to, BLOCK - 4, 0x0AB1_6F30);
        if block + 1 == blocks {
            to[32..32 + KEY_PAGE].copy_from_slice(&key_page(key));
        } else {
            let from = block as usize * PAGE;
            let end = if from + PAGE < image.len() { from + PAGE } else { image.len() };
            to[32..32 + end - from].copy_from_slice(&image[from..end]);
        }
        true
    }
}

const HAS_FAMILY: u32 = 0x2000;

fn put(to: &mut [u8; BLOCK], from: usize, number: u32) {
    to[from..from + 4].copy_from_slice(&number.to_le_bytes());
}

/// The used bytes of the key's page.
pub const KEY_PAGE: usize = 72;
const MARK: [u8; 8] = *b"Rev0 key";

fn key_page(key: &Key) -> [u8; KEY_PAGE] {
    let mut page = [0; KEY_PAGE];
    let mut at = 0;
    while at < 32 {
        if at < 8 {
            page[at] = MARK[at];
        }
        page[8 + at] = key[at];
        page[40 + at] = !key[at];
        at += 1;
    }
    page
}

/// The key that a board finds in its flash, from the first bytes of the key's page. `None` when there is none or it is not
/// whole; the board then speaks to nobody.
pub fn read_key(page: &[u8; KEY_PAGE]) -> Option<Key> {
    let mut key = [0; 32];
    let mut at = 0;
    while at < 32 {
        if (at < 8 && page[at] != MARK[at]) || page[40 + at] != !page[8 + at] {
            return None;
        }
        key[at] = page[8 + at];
        at += 1;
    }
    Some(key)
}
