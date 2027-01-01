//! The list as a table for other programs (D1032). Nothing here decides: `protocol/bom_table.rs` writes each row.

use super::{BomEntry, BomList, BomStock, BomUnread};
use crate::protocol::{BOM_TABLE_START, BomLine, BomPlaced, PartWay, bom_row};

/// The list as comma-separated values, one row for each line and for each thing that is missing from it. `project` is what a model of
/// one part is called, which has no name of its own.
#[uniffi::export]
pub fn bom_table(list: &BomList, project: &str) -> Vec<u8> {
    let mut out = BOM_TABLE_START.to_vec();
    let mut row = |fields: [String; 12]| {
        let fields: Vec<&[u8]> = fields.iter().map(String::as_bytes).collect();
        bom_row(&fields, |byte| out.push(byte));
    };
    row(["List", "Name", "Count", "How", "Material", "Size", "Goes to", "Order number", "Link", "In a pack", "Packs", "Note"].map(str::to_owned));
    let number = |count: Option<u32>| count.map(|count| count.to_string()).unwrap_or_default();
    let text = |text: &Option<String>| text.clone().unwrap_or_default();
    let to = |to: &Option<String>, placed: BomPlaced| match placed {
        BomPlaced::Given => text(to),
        BomPlaced::Nobody | BomPlaced::Open => String::new(),
        BomPlaced::Missing => format!("{} (not in the project)", text(to)),
        BomPlaced::Unfit => format!("{} (does not make or sell this)", text(to)),
    };
    let named = |title: &str| if title.is_empty() { project.to_owned() } else { title.to_owned() };
    for entry in &list.entries {
        let BomEntry { title, count, line, way, material, is_assumed, size, trouble, package, .. } = entry;
        let part = match line {
            BomLine::Inside | BomLine::Buy => "To buy",
            BomLine::Make => "To make",
            BomLine::Unclear => "Not known how",
            BomLine::NotBuilt => "Not built",
        };
        let package = package.as_ref();
        let order = package.and_then(|package| package.mpn.clone());
        let material = material.as_ref().map(|material| if *is_assumed { format!("{material} (assumed)") } else { material.clone() });
        let size = [package.and_then(|package| package.designation.clone()), size.clone()].into_iter().flatten().collect::<Vec<_>>().join(", ");
        let note = [trouble.clone(), entry.note.clone()].into_iter().flatten().collect::<Vec<_>>().join(" ");
        row([
            part.to_owned(),
            named(title),
            count.to_string(),
            way.map(PartWay::word).unwrap_or_default().to_owned(),
            material.unwrap_or_default(),
            size,
            to(&entry.to, entry.placed),
            entry.sku.clone().or(order).unwrap_or_default(),
            text(&entry.url),
            number(entry.pack),
            number(entry.packs),
            note,
        ]);
    }
    for stock in &list.stock {
        let BomStock { title, amount, count, .. } = stock;
        let (none, buy) = (String::new, "Material to buy".to_owned());
        let missing = (stock.missing > 0).then(|| format!("{} of the parts could not be measured.", stock.missing));
        let note = [missing, stock.note.clone()].into_iter().flatten().collect::<Vec<_>>().join(" ");
        row([buy, title.clone(), number(*count), none(), none(), amount.clone(), to(&stock.to, stock.placed), text(&stock.sku), text(&stock.url), none(), none(), note]);
    }
    for extra in &list.extras {
        let none = String::new;
        row(["To buy".to_owned(), extra.name.clone(), number(extra.count), none(), none(), text(&extra.unit), to(&extra.to, extra.placed), text(&extra.sku), text(&extra.url), none(), none(), text(&extra.note)]);
    }
    // Short by one part, it would look whole.
    let mut gap = |title: &str, why: &str| {
        let mut fields: [String; 12] = Default::default();
        (fields[0], fields[1], fields[11]) = ("Missing from this list".to_owned(), named(title), why.to_owned());
        row(fields);
    };
    list.gaps.iter().for_each(|one| gap(&one.title, &one.why));
    match list.unread {
        None => {}
        Some(BomUnread::Newer) => gap("bom.json", "A newer app wrote who makes and sells these parts."),
        Some(BomUnread::Broken) => gap("bom.json", "What was said of these parts cannot be read."),
    }
    out
}
