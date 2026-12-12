//! Local `.amed` version control — the SQL half of `spec_hard.md` §H2.
//!
//! This module persists what `src/engine/version/repo.ts` computes and nothing
//! more. **All the policy lives in TypeScript**: version numbering, content
//! addressing, the `pdf_hash` refusal, schema-version handling and the diff.
//! That split is deliberate — it is what makes the model testable without Tauri
//! — so resist the pull to be clever down here.
//!
//! Two things this layer DOES own, because only it can:
//!
//! 1. **Atomicity.** `version_put_commit` writes blobs, entries and the commit
//!    row in one transaction. Split up, a failure between them leaves
//!    `commit_entries` referencing blobs that were never written: a history
//!    that looks intact and cannot be checked out.
//! 2. **Not ordering.** ⚠ There is deliberately no `ORDER BY version` anywhere
//!    here. SQLite compares those strings lexically, so it sorts `v0.10.001`
//!    before `v0.9.001` and `v0.04.1000` before `v0.04.999` — §H2.2's
//!    string-compare bug, in the one place TypeScript cannot see it. Rows come
//!    back unordered and `listCommits()` sorts them numerically.

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommitRow {
    pub hash: String,
    pub parent_hash: Option<String>,
    pub version: String,
    pub message: String,
    pub author: String,
    pub timestamp: i64,
    pub pdf_hash: String,
    pub schema_version: i64,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EntryRow {
    pub markup_id: String,
    pub blob_hash: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct BlobRow {
    pub hash: String,
    pub json: String,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TagRow {
    pub name: String,
    pub commit_hash: String,
}

/// Create the §H2.3 tables if they are not there yet.
///
/// ⚠ `commit_entries` is keyed `(commit_hash, markup_id)`, which is what makes
/// a duplicate markup id in one commit a silent data loss rather than an error
/// — `repo.ts` refuses those before they ever reach here, and the key is why.
///
/// ⚠ **`PRAGMA foreign_keys = ON` is redundant on this build and is kept
/// anyway.** Measured: `rusqlite`'s `bundled` feature compiles SQLite with
/// foreign keys already enabled, so a fresh connection reports `1` before the
/// pragma runs — deleting the line breaks no test. It stays because the
/// guarantee is load-bearing (the atomicity test depends on the entry→blob key
/// being enforced) and because the default is a property of the *vendored
/// build*, not of SQLite: a system `libsqlite3` has foreign keys OFF, and
/// dropping `bundled` would silently turn `a_failed_commit_writes_nothing_at_all`
/// from a guarantee into a coincidence.
pub fn ensure_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         CREATE TABLE IF NOT EXISTS commits (
           hash           TEXT PRIMARY KEY,
           parent_hash    TEXT REFERENCES commits(hash),
           version        TEXT NOT NULL,
           message        TEXT NOT NULL,
           author         TEXT NOT NULL,
           timestamp      INTEGER NOT NULL,
           pdf_hash       TEXT NOT NULL,
           schema_version INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS blobs (
           hash TEXT PRIMARY KEY,
           json TEXT NOT NULL
         );
         CREATE TABLE IF NOT EXISTS commit_entries (
           commit_hash TEXT NOT NULL REFERENCES commits(hash),
           markup_id   TEXT NOT NULL,
           blob_hash   TEXT NOT NULL REFERENCES blobs(hash),
           PRIMARY KEY (commit_hash, markup_id)
         );
         CREATE TABLE IF NOT EXISTS tags (
           name        TEXT PRIMARY KEY,
           commit_hash TEXT NOT NULL REFERENCES commits(hash)
         );",
    )
    .map_err(|e| e.to_string())
}

fn open(path: &str) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(|e| e.to_string())?;
    ensure_schema(&conn)?;
    Ok(conn)
}

/// Every commit in the document's history, **unordered** — see the module note.
#[tauri::command]
pub fn version_list_commits(path: String) -> Result<Vec<CommitRow>, String> {
    let conn = open(&path)?;
    let mut stmt = conn
        .prepare(
            "SELECT hash, parent_hash, version, message, author, timestamp, pdf_hash, schema_version
             FROM commits",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(CommitRow {
                hash: r.get(0)?,
                parent_hash: r.get(1)?,
                version: r.get(2)?,
                message: r.get(3)?,
                author: r.get(4)?,
                timestamp: r.get(5)?,
                pdf_hash: r.get(6)?,
                schema_version: r.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// Insert a commit, its entries and its new blobs — **atomically**.
#[tauri::command]
pub fn version_put_commit(
    path: String,
    commit: CommitRow,
    entries: Vec<EntryRow>,
    new_blobs: Vec<BlobRow>,
) -> Result<(), String> {
    let mut conn = open(&path)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;

    // ⚠ Blobs FIRST. `commit_entries.blob_hash` has a foreign key onto them, so
    // this order is not a style preference — the insert fails without it.
    for b in &new_blobs {
        tx.execute(
            "INSERT INTO blobs (hash, json) VALUES (?1, ?2) ON CONFLICT(hash) DO NOTHING",
            params![b.hash, b.json],
        )
        .map_err(|e| e.to_string())?;
    }

    tx.execute(
        "INSERT INTO commits (hash, parent_hash, version, message, author, timestamp, pdf_hash, schema_version)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            commit.hash,
            commit.parent_hash,
            commit.version,
            commit.message,
            commit.author,
            commit.timestamp,
            commit.pdf_hash,
            commit.schema_version
        ],
    )
    .map_err(|e| e.to_string())?;

    for e in &entries {
        tx.execute(
            "INSERT INTO commit_entries (commit_hash, markup_id, blob_hash) VALUES (?1, ?2, ?3)",
            params![commit.hash, e.markup_id, e.blob_hash],
        )
        .map_err(|e| e.to_string())?;
    }

    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn version_get_entries(path: String, commit_hash: String) -> Result<Vec<EntryRow>, String> {
    let conn = open(&path)?;
    let mut stmt = conn
        .prepare("SELECT markup_id, blob_hash FROM commit_entries WHERE commit_hash = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![commit_hash], |r| {
            Ok(EntryRow { markup_id: r.get(0)?, blob_hash: r.get(1)? })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

/// Of `hashes`, the ones already stored. This is what makes an unchanged markup
/// cost zero bytes.
#[tauri::command]
pub fn version_existing_blobs(path: String, hashes: Vec<String>) -> Result<Vec<String>, String> {
    if hashes.is_empty() {
        return Ok(vec![]);
    }
    let conn = open(&path)?;
    let mut out = Vec::new();
    // ⚠ One prepared statement reused, not an `IN (...)` list built by string
    // concatenation: a commit on a real set carries thousands of hashes, which
    // blows past SQLite's variable limit and is an injection shape besides.
    let mut stmt = conn
        .prepare("SELECT 1 FROM blobs WHERE hash = ?1")
        .map_err(|e| e.to_string())?;
    for h in hashes {
        let found = stmt.exists(params![h]).map_err(|e| e.to_string())?;
        if found {
            out.push(h);
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn version_get_blobs(path: String, hashes: Vec<String>) -> Result<Vec<BlobRow>, String> {
    if hashes.is_empty() {
        return Ok(vec![]);
    }
    let conn = open(&path)?;
    let mut stmt = conn
        .prepare("SELECT hash, json FROM blobs WHERE hash = ?1")
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for h in hashes {
        let mut rows = stmt
            .query_map(params![h], |r| Ok(BlobRow { hash: r.get(0)?, json: r.get(1)? }))
            .map_err(|e| e.to_string())?;
        if let Some(row) = rows.next() {
            out.push(row.map_err(|e| e.to_string())?);
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn version_list_tags(path: String) -> Result<Vec<TagRow>, String> {
    let conn = open(&path)?;
    let mut stmt = conn
        .prepare("SELECT name, commit_hash FROM tags")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok(TagRow { name: r.get(0)?, commit_hash: r.get(1)? }))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn version_put_tag(path: String, name: String, commit_hash: String) -> Result<(), String> {
    let conn = open(&path)?;
    conn.execute(
        "INSERT INTO tags (name, commit_hash) VALUES (?1, ?2)
         ON CONFLICT(name) DO UPDATE SET commit_hash = ?2",
        params![name, commit_hash],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> String {
        let p = std::env::temp_dir().join(format!("amalgative_version_{name}.amed"));
        let _ = std::fs::remove_file(&p);
        p.to_string_lossy().to_string()
    }

    fn commit_row(hash: &str, parent: Option<&str>, version: &str) -> CommitRow {
        CommitRow {
            hash: hash.into(),
            parent_hash: parent.map(|s| s.to_string()),
            version: version.into(),
            message: "m".into(),
            author: "dev".into(),
            timestamp: 1_700_000_000_000,
            pdf_hash: "pdf".into(),
            schema_version: 1,
        }
    }

    #[test]
    fn a_commit_round_trips_with_its_entries_and_blobs() {
        let path = tmp("roundtrip");
        version_put_commit(
            path.clone(),
            commit_row("c1", None, "v0.00.001"),
            vec![
                EntryRow { markup_id: "m1".into(), blob_hash: "b1".into() },
                EntryRow { markup_id: "m2".into(), blob_hash: "b2".into() },
            ],
            vec![
                BlobRow { hash: "b1".into(), json: "{\"id\":\"m1\"}".into() },
                BlobRow { hash: "b2".into(), json: "{\"id\":\"m2\"}".into() },
            ],
        )
        .unwrap();

        let commits = version_list_commits(path.clone()).unwrap();
        assert_eq!(commits.len(), 1);
        assert_eq!(commits[0].version, "v0.00.001");
        assert_eq!(commits[0].parent_hash, None);

        let mut entries = version_get_entries(path.clone(), "c1".into()).unwrap();
        entries.sort_by(|a, b| a.markup_id.cmp(&b.markup_id));
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].blob_hash, "b1");

        let blobs = version_get_blobs(path.clone(), vec!["b2".into()]).unwrap();
        assert_eq!(blobs.len(), 1);
        assert_eq!(blobs[0].json, "{\"id\":\"m2\"}");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn an_unchanged_markup_costs_zero_bytes() {
        // §H2.6's gate, at the storage layer: a second commit reusing a blob
        // stores nothing new, and `version_existing_blobs` is what tells the
        // TypeScript side so.
        let path = tmp("dedup");
        version_put_commit(
            path.clone(),
            commit_row("c1", None, "v0.00.001"),
            vec![EntryRow { markup_id: "m1".into(), blob_hash: "b1".into() }],
            vec![BlobRow { hash: "b1".into(), json: "{}".into() }],
        )
        .unwrap();

        let present = version_existing_blobs(path.clone(), vec!["b1".into(), "b2".into()]).unwrap();
        assert_eq!(present, vec!["b1".to_string()], "b1 is known, b2 is not");

        version_put_commit(
            path.clone(),
            commit_row("c2", Some("c1"), "v0.00.002"),
            vec![EntryRow { markup_id: "m1".into(), blob_hash: "b1".into() }],
            vec![], // nothing new — the markup did not change
        )
        .unwrap();

        let conn = Connection::open(&path).unwrap();
        let blob_count: i64 = conn.query_row("SELECT COUNT(*) FROM blobs", [], |r| r.get(0)).unwrap();
        assert_eq!(blob_count, 1, "the second commit must not re-store the markup");
        let entry_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM commit_entries", [], |r| r.get(0)).unwrap();
        assert_eq!(entry_count, 2, "but both commits still contain the markup");
        drop(conn);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn a_failed_commit_writes_nothing_at_all() {
        // ⚠ The reason `version_put_commit` is one call. The entry references a
        // blob that was never supplied, so the foreign key rejects it — and the
        // commit row inserted moments earlier must go with it. A partially
        // written commit is a history that looks intact and cannot be checked
        // out.
        let path = tmp("atomic");
        let err = version_put_commit(
            path.clone(),
            commit_row("c1", None, "v0.00.001"),
            vec![EntryRow { markup_id: "m1".into(), blob_hash: "missing".into() }],
            vec![],
        );
        let msg = err.expect_err("an entry pointing at an absent blob must fail");
        // ⚠ Assert WHY it failed. Without this the test passes if the call fails
        // for any reason at all — a typo in the SQL, a missing table — and the
        // foreign key it exists to prove would not have to be enforced. SQLite's
        // `PRAGMA foreign_keys` is per-connection and OFF by default, so this is
        // a real thing to get wrong.
        assert!(
            msg.to_uppercase().contains("FOREIGN KEY"),
            "expected a foreign-key violation, got: {msg}"
        );

        let conn = Connection::open(&path).unwrap();
        let commits: i64 = conn.query_row("SELECT COUNT(*) FROM commits", [], |r| r.get(0)).unwrap();
        let entries: i64 =
            conn.query_row("SELECT COUNT(*) FROM commit_entries", [], |r| r.get(0)).unwrap();
        assert_eq!(commits, 0, "the commit row was rolled back with the entry");
        assert_eq!(entries, 0);
        drop(conn);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn the_same_commit_hash_cannot_be_written_twice() {
        let path = tmp("dupe");
        let c = commit_row("c1", None, "v0.00.001");
        version_put_commit(path.clone(), c.clone(), vec![], vec![]).unwrap();
        assert!(version_put_commit(path.clone(), c, vec![], vec![]).is_err());
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn tags_name_a_commit_and_a_repeated_name_moves_it() {
        let path = tmp("tags");
        version_put_commit(path.clone(), commit_row("c1", None, "v0.00.001"), vec![], vec![]).unwrap();
        version_put_commit(path.clone(), commit_row("c2", Some("c1"), "v0.00.002"), vec![], vec![])
            .unwrap();
        version_put_tag(path.clone(), "IFC".into(), "c1".into()).unwrap();
        assert_eq!(version_list_tags(path.clone()).unwrap()[0].commit_hash, "c1");
        version_put_tag(path.clone(), "IFC".into(), "c2".into()).unwrap();
        let tags = version_list_tags(path.clone()).unwrap();
        assert_eq!(tags.len(), 1, "the same name is moved, not duplicated");
        assert_eq!(tags[0].commit_hash, "c2");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn commits_come_back_unordered_so_typescript_can_sort_them_numerically() {
        // ⚠ The point of this test is what it does NOT assert. If someone adds
        // `ORDER BY version` here it will look like an improvement, and it will
        // sort v0.04.1000 before v0.04.999 — §H2.2's string-compare bug, below
        // the type system. Ordering belongs in `listCommits()`.
        let path = tmp("order");
        for (i, v) in ["v0.04.999", "v0.04.1000", "v0.9.001", "v0.10.001"].iter().enumerate() {
            version_put_commit(
                path.clone(),
                commit_row(&format!("c{i}"), None, v),
                vec![],
                vec![],
            )
            .unwrap();
        }
        let got = version_list_commits(path.clone()).unwrap();
        assert_eq!(got.len(), 4);

        // The lexical order SQLite would have produced is demonstrably wrong.
        let mut lexical: Vec<String> = got.iter().map(|c| c.version.clone()).collect();
        lexical.sort();
        assert_eq!(lexical[3], "v0.9.001", "a lexical max picks v0.9.001, not v0.10.001");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn asking_for_nothing_returns_nothing_without_touching_the_file() {
        let path = tmp("empty");
        assert!(version_existing_blobs(path.clone(), vec![]).unwrap().is_empty());
        assert!(version_get_blobs(path.clone(), vec![]).unwrap().is_empty());
        assert!(!std::path::Path::new(&path).exists(), "an empty query must not create the .amed");
    }
}
