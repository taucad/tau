//! Writes the files a project shares, reads them back, and says so for a person or Tau's own readers to look at.
//!
//! cargo run --example shared -- <folder>

use rev_zero_core::{ParameterOverride, read_manifest, read_values, write_manifest, write_values};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let folder = std::path::PathBuf::from(std::env::args().nth(1).ok_or("Which folder?")?);
    std::fs::create_dir_all(&folder)?;
    let literals = ["77", "0.1", "-2.5e-7", "0.30000000000000004", "123456789.123", "1e300", "true", "\"Ada \\\"and\\\" \\\\ é\\n\"", "[1, 2.5, -3]", "[]", "width * 2", "inf"];
    let values: Vec<_> = literals.iter().enumerate().map(|(at, literal)| ParameterOverride { name: format!("value_{at:02}"), literal: (*literal).into() }).collect();
    let written = write_values(values.clone(), None);
    let file = written.file.ok_or("No file of values")?;
    std::fs::write(folder.join("values.json"), &file)?;
    let mut found = read_values(file.clone()).ok_or("The values cannot be read")?;
    let kept_apart: Vec<_> = written.apart.iter().map(|entry| entry.literal.clone()).collect();
    found.extend(written.apart);
    found.sort_by(|one, other| one.name.cmp(&other.name));
    println!("written another way: {:?}", found.iter().zip(&values).filter(|(one, other)| one != other).collect::<Vec<_>>());
    println!("kept apart: {kept_apart:?}");
    println!("same bytes again: {}", write_values(read_values(file.clone()).unwrap_or_default(), Some(file.clone())).file == Some(file.clone()));
    println!("no values, no file: {}", write_values(Vec::new(), Some(file)).file.is_none());

    // One that Tau wrote, with more than Rev0 shows.
    let theirs = r#"{"activeGroup":"b","groups":{"z":{"values":{"a":1}},"b":{"values":{"list":[{"x":1}],"inch":2,"wide":5,"old":1},"units":{"/inch":"in","/wide":"cm"},"sourceUnits":{"/inch":"in"}}}}"#;
    println!("shown of Tau's: {:?}", read_values(theirs.into()));
    let ours = vec![ParameterOverride { name: "wide".into(), literal: "6".into() }];
    let file = write_values(ours, Some(theirs.into())).file.ok_or("Tau's file is gone")?;
    std::fs::write(folder.join("theirs.json"), &file)?;
    println!("{}", String::from_utf8(file)?);

    let manifest = write_manifest("Cup “é”".into(), "main.scad".into(), None);
    std::fs::write(folder.join("tau.json"), &manifest)?;
    println!("{}{:?}", String::from_utf8(manifest.clone())?, read_manifest(manifest.clone()));
    let long = write_manifest("😀".repeat(150), "parts/lid.ts".into(), Some(manifest));
    println!("a long name: {:?}", read_manifest(long).map(|found| (found.name.chars().count(), found.start)));
    let outside = r#"{"$schema":"https://tau.new/schemas/tau-v1.json","name":"x","description":"","tags":[],"assets":{"main":{"entryPath":"../x.scad"}}}"#;
    println!("outside the project: {:?}", read_manifest(outside.into()));
    Ok(())
}
