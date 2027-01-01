//! Writes the index of the app's library, which is not checked in: `scripts/warehouse-index.sh`. It takes no kernel, so it is made
//! wherever the app is. What a part must measure is checked by `warehouse.rs`.
//!
//! `cargo run --example warehouse_index -- <content/parts> <library.json>`

use std::collections::BTreeMap;
use std::error::Error;
use std::path::Path;

use rev_zero_core::warehouse::index::Index;
use rev_zero_core::warehouse::pin::read_folder;
use rev_zero_core::warehouse::store::{APP_LIBRARY, Files, index_of};

fn main() -> Result<(), Box<dyn Error>> {
    let mut paths = std::env::args().skip(1);
    let (Some(root), Some(file)) = (paths.next(), paths.next()) else { return Err("name the folder of the parts and the file to write".into()) };
    let root = Path::new(&root);
    let number = std::fs::read_to_string(root.join("number"))?;
    let number = number.lines().next().unwrap_or_default().trim().parse()?;
    let mut shelf = Files::new();
    for entry in std::fs::read_dir(root)? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            let part = entry.file_name().into_string().map_err(|_| "a folder's name is no text")?;
            for listed in read_folder(&entry.path())?.files {
                shelf.insert(format!("{APP_LIBRARY}/{part}/{}", listed.name), std::fs::read(entry.path().join(&listed.name))?);
            }
        }
    }
    let (index, wrong) = index_of(APP_LIBRARY, number, shelf);
    if !wrong.is_empty() {
        return Err(wrong.join("\n").into());
    }
    let mut usual = BTreeMap::new();
    for (id, part) in index.parts.iter().filter(|(_, part)| part.usual) {
        if let Some(other) = usual.insert(&part.category, id) {
            return Err(format!("{other} and {id} both say that they are the usual one of {}", part.category).into());
        }
    }
    let text = index.text();
    if Index::read(&text)? != index {
        return Err("the index does not read back as it was written".into());
    }
    std::fs::write(file, text)?;
    println!("The index of number {number} has {} parts", index.parts.len());
    Ok(())
}
