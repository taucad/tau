//! What a content pack says about one model, by how the model's name begins.
//!
//! Nothing here decides: `protocol/pack.rs` says which beginning counts.

use crate::protocol::longest_fit;

/// The place of the beginning that counts for this model, or `None` when none fits.
#[uniffi::export]
pub fn beginning_for(model: String, beginnings: Vec<String>) -> Option<u32> {
    let fits: Vec<Option<u32>> = beginnings.iter().map(|one| model.starts_with(one.as_str()).then_some(one.len() as u32)).collect();
    longest_fit(&fits).map(|place| place as u32)
}
