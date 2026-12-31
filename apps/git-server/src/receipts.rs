//! Tells tau-api what changed after an answer has gone out. What is lost here is not lost: the next request finds that
//! the API is behind and repeats it.

use crate::contract::{Keys, ReceiptFacts};
use crate::log;
use std::sync::Arc;
use std::time::Duration;

const ATTEMPTS: u32 = 3;
/// What the API reads.
const MOST_BYTES: usize = 1 << 20;

pub struct Receipts {
    pub keys: Arc<Keys>,
    url: Option<String>,
    client: reqwest::Client,
}

impl Receipts {
    pub fn new(keys: Arc<Keys>, url: Option<String>) -> Result<Self, String> {
        let client = reqwest::Client::builder().timeout(Duration::from_secs(10)).build();
        Ok(Self { keys, url, client: client.map_err(|_| "no HTTP client can be made".to_owned())? })
    }

    pub async fn post(&self, facts: &ReceiptFacts) {
        let about = |cause: String| [("projectId", facts.project.clone().into()), ("cause", cause.into())];
        let Some(url) = &self.url else { return };
        let receipt = self.keys.sign_receipt(facts);
        if receipt.len() > MOST_BYTES {
            return log::warn("A receipt is longer than the API reads", &about(receipt.len().to_string()));
        }
        let body = serde_json::json!({ "receipt": receipt });
        let mut cause = String::new();
        for attempt in 1..=ATTEMPTS {
            let mut wait = Duration::from_millis(500) * attempt;
            match self.client.post(url).json(&body).send().await {
                Ok(answer) if answer.status().is_success() => return,
                Ok(answer) => {
                    cause = answer.status().to_string();
                    if answer.status().as_u16() == 429 {
                        let after =
                            answer.headers().get("retry-after").and_then(|after| after.to_str().ok()?.parse().ok());
                        wait = Duration::from_secs(after.unwrap_or(1).clamp(1, 60));
                    } else if answer.status().is_client_error() {
                        break;
                    }
                }
                Err(error) => cause = error.without_url().to_string(),
            }
            if attempt < ATTEMPTS {
                tokio::time::sleep(wait).await;
            }
        }
        log::warn("A receipt could not be delivered", &about(cause));
    }
}
