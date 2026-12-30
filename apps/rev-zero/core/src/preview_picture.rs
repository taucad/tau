//! The picture of a project in the form that Tau Cloud keeps, WebP. Apple's systems read it and cannot write it.
//!
//! Nothing here decides: when a picture is sent is in `protocol/previews.rs`, and this only writes the same pixels in
//! another form.

use std::io::Cursor;

use image_webp::{ColorType, WebPEncoder};

/// What Tau Cloud takes at most, in bytes and pixels (`project-preview-key.ts`).
const MOST_BYTES: usize = 1024 * 1024;
const MOST_WIDE: u32 = 1536;
const MOST_HIGH: u32 = 1152;

/// The PNG of a project as WebP, without any loss. `None` for what is no such picture, or is too large for Tau Cloud.
#[uniffi::export]
pub fn preview_picture(png: Vec<u8>) -> Option<Vec<u8>> {
    let mut decoder = png::Decoder::new(Cursor::new(png));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().ok()?;
    let (width, height) = reader.info().size();
    if width > MOST_WIDE || height > MOST_HIGH {
        return None;
    }
    let mut pixels = vec![0; reader.output_buffer_size()];
    let frame = reader.next_frame(&mut pixels).ok()?;
    pixels.truncate(frame.buffer_size());
    let color = match frame.color_type {
        png::ColorType::Rgba => ColorType::Rgba8,
        png::ColorType::Rgb => ColorType::Rgb8,
        png::ColorType::GrayscaleAlpha => ColorType::La8,
        png::ColorType::Grayscale => ColorType::L8,
        png::ColorType::Indexed => return None,
    };
    let mut webp = Vec::new();
    WebPEncoder::new(&mut webp).encode(&pixels, width, height, color).ok()?;
    (webp.len() <= MOST_BYTES).then_some(webp)
}
