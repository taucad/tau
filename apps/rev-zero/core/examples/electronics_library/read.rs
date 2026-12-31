//! The worked example of circuits, `content/examples/servo-on-a-pico`, read from its files by the app's own reader.

use std::error::Error;
use std::fs;
use std::io::{self, Cursor};
use std::path::Path;

use openusd::ar::{Asset, ResolvedPath, Resolver};
use openusd::usd::Stage;
use rev_zero_core::electronics::circuit::Circuit;
use rev_zero_core::electronics::{Model, Written, seat_part};

pub type Done<T> = Result<T, Box<dyn Error>>;

pub const PROJECT: &str = "../content/examples/servo-on-a-pico";
pub const ENTRY: &str = "servo-on-a-pico.usda";
pub const LIBRARY: &str = "../content/electronics";

/// A file as it is, for a reader that needs no engine.
struct Bytes(Cursor<Vec<u8>>);

impl io::Read for Bytes {
    fn read(&mut self, to: &mut [u8]) -> io::Result<usize> {
        self.0.read(to)
    }
}

impl io::Seek for Bytes {
    fn seek(&mut self, to: io::SeekFrom) -> io::Result<u64> {
        self.0.seek(to)
    }
}

impl Asset for Bytes {
    fn size(&self) -> io::Result<u64> {
        Ok(self.0.get_ref().len() as u64)
    }
}

/// The example with some of its words changed. A shape is left empty: no circuit follows from one.
struct Changed<'a>(&'a [(&'a str, &'a str)]);

impl Resolver for Changed<'static> {
    fn create_identifier(&self, path: &str, _anchor: Option<&ResolvedPath>) -> String {
        let path = path.trim_start_matches("./");
        if path.ends_with(".scad") { format!("{path}.usda") } else { path.to_owned() }
    }

    fn resolve(&self, path: &str) -> Option<ResolvedPath> {
        Some(ResolvedPath::new(path))
    }

    fn resolve_for_new_asset(&self, _path: &str) -> Option<ResolvedPath> {
        None
    }

    fn open_asset(&self, path: &ResolvedPath) -> io::Result<Box<dyn Asset>> {
        let path = path.to_string();
        let text = if path.ends_with(".scad.usda") {
            "#usda 1.0\n(\n    defaultPrim = \"Shape\"\n)\n\ndef Xform \"Shape\"\n{\n}\n".to_owned()
        } else if let Some(part) = path.strip_prefix("electronics/") {
            fs::read_to_string(Path::new(LIBRARY).join(part))?
        } else {
            let mut text = fs::read_to_string(Path::new(PROJECT).join(&path))?;
            for (from, to) in self.0 {
                if text.matches(from).count() != 1 {
                    return Err(io::Error::other(format!("{path} should have “{from}” once")));
                }
                text = text.replace(from, to);
            }
            text
        };
        Ok(Box::new(Bytes(Cursor::new(text.into_bytes()))))
    }
}

/// Which pin of a seated part is in which hole, by the app's own rule.
fn seats(circuit: &Circuit, places: &[[f64; 3]]) -> Vec<[u32; 2]> {
    let places: Vec<_> = places.iter().copied().map(Some).collect();
    let seated = (0..).zip(&circuit.parts).filter_map(|(part, of)| Some((part, of.seated_in?)));
    seated.flat_map(|(part, board)| seat_part(circuit, &places, part, board).joins).map(|join| [join.a, join.b]).collect()
}

/// The example with some of its words changed.
pub fn read(changes: &'static [(&'static str, &'static str)]) -> Done<Written> {
    let stage = Stage::builder().resolver(Changed(changes)).schema_registry(openusd_schemas::schema_registry()).open(ENTRY)?;
    if let Some(error) = stage.composition_errors().first() {
        return Err(error.to_string().into());
    }
    let mut read = Model::from_usd(&stage, &seats)?;
    // Two pins of the Pico are pulled to a rail that no pin of it names, and no law comes of that.
    if let Some(told) = read.told.iter().map(ToString::to_string).find(|told| !told.contains("Pico/Pins/P3V3_EN and 1 more: tau:elec:pin:pull ")) {
        return Err(told.into());
    }
    match (read.circuits.pop(), read.circuits.len()) {
        (Some(one), 0) => Ok(one),
        _ => Err("the example is one circuit".into()),
    }
}
