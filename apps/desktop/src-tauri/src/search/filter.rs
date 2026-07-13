//! v0.9 D4: the shared FilterSpec engine — one compiler, two consumers (Search's
//! post-filter, Timeline's query). Tags/Collections/Types are OR-within their own
//! list; a date range is inclusive on both ends when present.

use rusqlite::types::Value;
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilterSpec {
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub collections: Vec<String>,
    #[serde(default)]
    pub types: Vec<String>,
    #[serde(default)]
    pub date_from: Option<i64>,
    #[serde(default)]
    pub date_to: Option<i64>,
}

impl FilterSpec {
    /// Compiles to a WHERE fragment (assumes the `objects` table is aliased `o`)
    /// plus its bound params, in the same order the `?`s appear. Always ANDs
    /// `o.deleted_at IS NULL` (D4) — every caller gets Trash-exclusion for free.
    pub fn where_clause(&self) -> (String, Vec<Value>) {
        let mut clauses = vec!["o.deleted_at IS NULL".to_string()];
        let mut params: Vec<Value> = Vec::new();

        if !self.types.is_empty() {
            let ph = self.types.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            clauses.push(format!("o.type IN ({ph})"));
            params.extend(self.types.iter().cloned().map(Value::from));
        }
        if !self.collections.is_empty() {
            let ph = self.collections.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            clauses.push(format!("o.primary_collection_id IN ({ph})"));
            params.extend(self.collections.iter().cloned().map(Value::from));
        }
        if !self.tags.is_empty() {
            let ph = self.tags.iter().map(|_| "?").collect::<Vec<_>>().join(",");
            clauses.push(format!(
                "EXISTS (SELECT 1 FROM object_tags ot WHERE ot.object_id = o.id AND ot.tag_id IN ({ph}))"
            ));
            params.extend(self.tags.iter().cloned().map(Value::from));
        }
        if let Some(from) = self.date_from {
            clauses.push("o.created_at >= ?".to_string());
            params.push(Value::from(from));
        }
        if let Some(to) = self.date_to {
            clauses.push("o.created_at <= ?".to_string());
            params.push(Value::from(to));
        }

        (clauses.join(" AND "), params)
    }
}
