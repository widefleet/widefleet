use super::Result;
use rusqlite::{Connection, OptionalExtension, types::ValueRef};
use serde::Serialize;

#[derive(Serialize)]
pub(super) struct Statement {
    sql: String,
    params: Vec<String>,
}

impl Statement {
    fn plain(sql: String) -> Self {
        Self {
            sql,
            params: vec![],
        }
    }
}

fn identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

// Keep 64-bit integers out of JavaScript numbers. Bind variable-length values
// separately so a large row cannot exceed workerd's 100 kB SQL text limit.
fn value_sql(value: ValueRef<'_>, params: &mut Vec<String>) -> String {
    match value {
        ValueRef::Null => "NULL".into(),
        ValueRef::Integer(i) => i.to_string(),
        ValueRef::Real(f) if f.is_infinite() => if f.is_sign_negative() {
            "-1e999"
        } else {
            "1e999"
        }
        .into(),
        ValueRef::Real(f) => format!("{f:e}"),
        ValueRef::Text(bytes) | ValueRef::Blob(bytes) => {
            let text = matches!(value, ValueRef::Text(_));
            if text
                && !bytes.contains(&0)
                && let Ok(s) = std::str::from_utf8(bytes)
            {
                params.push(s.to_owned());
                return "?".into();
            }
            // Bind binary data as a string, avoiding a JSON array per byte.
            use std::fmt::Write;
            let mut hex = String::with_capacity(bytes.len() * 2);
            for b in bytes {
                let _ = write!(hex, "{b:02x}");
            }
            params.push(hex);
            if text {
                "CAST(unhex(?) AS TEXT)"
            } else {
                "unhex(?)"
            }
            .into()
        }
    }
}

async fn rows(
    db: &Connection,
    name: &str,
    statements: &mut Vec<Statement>,
    atomic: bool,
    send: &mut impl AsyncFnMut(&[Statement]) -> Result<()>,
) -> Result<()> {
    let table = identifier(name);
    let mut fields = db
        .prepare("SELECT name FROM pragma_table_xinfo(?) WHERE hidden=0 ORDER BY cid")?
        .query_map([name], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let without_rowid: bool = db.query_row(
        "SELECT wr FROM pragma_table_list WHERE schema='main' AND name=?",
        [name],
        |r| r.get(0),
    )?;
    if !without_rowid
        && let Some(alias) = ["rowid", "_rowid_", "oid"]
            .into_iter()
            .find(|alias| !fields.iter().any(|f| f.eq_ignore_ascii_case(alias)))
    {
        fields.insert(0, alias.into());
    }
    let columns = fields
        .iter()
        .map(|s| identifier(s))
        .collect::<Vec<_>>()
        .join(",");
    let mut query = db.prepare(&format!("SELECT {columns} FROM {table}"))?;
    let mut rows = query.query([])?;
    let mut size = statements
        .iter()
        .flat_map(|s| &s.params)
        .map(String::len)
        .sum::<usize>();
    while let Some(row) = rows.next()? {
        let mut params = vec![];
        let values = (0..fields.len())
            .map(|i| row.get_ref(i).map(|v| value_sql(v, &mut params)))
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let sql = format!(
            "INSERT INTO {table} ({columns}) VALUES ({})",
            values.join(",")
        );
        size += sql.len() + params.iter().map(String::len).sum::<usize>();
        statements.push(Statement { sql, params });
        if !atomic && (statements.len() >= 500 || size >= 1024 * 1024) {
            send(statements).await?;
            statements.clear();
            size = 0;
        }
    }
    Ok(())
}

pub(super) fn check_schema(db: &Connection) -> Result<()> {
    let table = db
        .query_row(
            // Only standalone full-text indexes keep their own source rows. An
            // external-content or contentless index cannot be copied this way.
            "SELECT v.name FROM pragma_table_list v WHERE v.schema='main' AND v.type='virtual'
             AND NOT EXISTS (SELECT 1 FROM pragma_table_list s WHERE s.schema='main'
                 AND s.type='shadow' AND s.name=v.name||'_content') LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    if let Some(name) = table {
        return Err(format!("Unsupported D1 virtual table {name}").into());
    }
    Ok(())
}

pub(super) async fn import(
    db: &Connection,
    mut send: impl AsyncFnMut(&[Statement]) -> Result<()>,
) -> Result<()> {
    // Deferred foreign keys (including cycles) must share one D1 transaction.
    let atomic: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema t, pragma_foreign_key_list(t.name)
         WHERE t.type='table')",
        [],
        |row| row.get(0),
    )?;
    let mut statements = vec![];
    if atomic {
        statements.push(Statement::plain("PRAGMA defer_foreign_keys=ON".into()));
    }
    // All tables precede their rows. Recreate triggers afterwards so importing
    // an existing row never replays application side effects.
    let mut tables = vec![];
    let mut rest = vec![];
    let mut sequence = false;
    let mut autoincrement = false;
    let mut schema = db.prepare(
        "SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL
         AND tbl_name NOT IN ('_cf_KV','_cf_METADATA','_cf_ALARM','_cf_WAKE','_cf_FACETS',
                              '_litestream_seq','_litestream_lock')
         AND tbl_name NOT IN (SELECT name FROM pragma_table_list WHERE schema='main' AND type='shadow')
         ORDER BY rowid",
    )?;
    let mut entries = schema.query([])?;
    while let Some(row) = entries.next()? {
        let kind: String = row.get(0)?;
        let name: String = row.get(1)?;
        let sql: String = row.get(2)?;
        if name.starts_with("sqlite_") {
            sequence |= name == "sqlite_sequence";
            continue;
        }
        if kind == "table" {
            autoincrement |= sql.to_ascii_uppercase().contains("AUTOINCREMENT");
            statements.push(Statement::plain(sql));
            tables.push(name);
        } else {
            rest.push(Statement::plain(sql))
        }
    }
    for table in &tables {
        rows(db, table, &mut statements, atomic, &mut send).await?
    }
    if sequence && autoincrement {
        statements.push(Statement::plain("DELETE FROM sqlite_sequence".into()));
        rows(db, "sqlite_sequence", &mut statements, atomic, &mut send).await?;
    }
    statements.extend(rest);
    if !statements.is_empty() {
        send(&statements).await?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apply(dest: &mut Connection, batch: &[Statement]) -> Result<()> {
        let tx = dest.transaction()?;
        for statement in batch {
            tx.execute(
                &statement.sql,
                rusqlite::params_from_iter(&statement.params),
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    #[test]
    fn rejects_contentless_indexes_before_import() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch("CREATE VIRTUAL TABLE search USING fts5(body, content='')")?;
        assert_eq!(
            check_schema(&db)
                .err()
                .ok_or("virtual table accepted")?
                .to_string(),
            "Unsupported D1 virtual table search"
        );
        Ok(())
    }

    #[tokio::test]
    async fn batches_independent_rows_but_keeps_deferred_foreign_keys_together() -> Result<()> {
        let source = Connection::open_in_memory()?;
        source.execute_batch(
            "
            CREATE TABLE items(id INTEGER PRIMARY KEY);
            WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<600)
            INSERT INTO items SELECT i FROM n;
        ",
        )?;
        let mut batches = 0;
        import(&source, async |batch| {
            assert!(batch.len() <= 500);
            batches += 1;
            Ok(())
        })
        .await?;
        assert_eq!(batches, 2);

        source.execute_batch(
            "
            CREATE TABLE child(parent_id INTEGER REFERENCES parent(id));
            CREATE TABLE parent(id INTEGER PRIMARY KEY);
            INSERT INTO parent VALUES (1);
            INSERT INTO child VALUES (1);
        ",
        )?;
        let mut dest = Connection::open_in_memory()?;
        dest.execute_batch("PRAGMA foreign_keys=ON")?;
        import(&source, async |batch| {
            assert!(batch.len() > 600);
            apply(&mut dest, batch)
        })
        .await?;
        assert_eq!(
            dest.query_row("SELECT parent_id FROM child", [], |row| row
                .get::<_, i64>(0))?,
            1
        );
        Ok(())
    }

    #[tokio::test]
    async fn restores_user_schema_data_and_counters_without_replaying_triggers() -> Result<()> {
        let source = Connection::open_in_memory()?;
        source.execute_batch(r#"
            CREATE TABLE _cf_KV(k TEXT, v BLOB);
            CREATE TABLE _litestream_seq(seq INTEGER);
            CREATE TABLE "a""b"(id INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB, label TEXT, len GENERATED ALWAYS AS (length(data)) STORED);
            CREATE TABLE audit(action TEXT);
            CREATE TRIGGER inserted AFTER INSERT ON "a""b" BEGIN INSERT INTO audit VALUES ('insert'); END;
            CREATE INDEX labels ON "a""b"(label);
            CREATE VIEW lengths AS SELECT len FROM "a""b";
            INSERT INTO "a""b" (id,data,label) VALUES (9,X'00ff',CAST(X'610062' AS TEXT)),(42,NULL,NULL);
            DELETE FROM "a""b" WHERE id=42;
            CREATE TABLE numbers(k INTEGER PRIMARY KEY, f REAL) WITHOUT ROWID;
            INSERT INTO numbers VALUES (9223372036854775807,0.125);
        "#)?;
        let mut dest = Connection::open_in_memory()?;
        import(&source, async |batch| apply(&mut dest, batch)).await?;
        let data: String =
            dest.query_row(r#"SELECT hex(data)||hex(label) FROM "a""b""#, [], |row| {
                row.get(0)
            })?;
        assert_eq!(data, "00FF610062");
        assert_eq!(
            dest.query_row("SELECT len FROM lengths", [], |row| row.get::<_, u32>(0))?,
            2
        );
        assert_eq!(
            dest.query_row(
                "SELECT f FROM numbers WHERE k=9223372036854775807",
                [],
                |row| row.get::<_, f64>(0)
            )?,
            0.125
        );
        dest.execute(r#"INSERT INTO "a""b" DEFAULT VALUES"#, [])?;
        assert_eq!(dest.last_insert_rowid(), 43);
        assert_eq!(
            dest.query_row("SELECT count(*) FROM audit", [], |row| row.get::<_, u32>(0))?,
            3
        );
        assert_eq!(
            dest.query_row(
                "SELECT count(*) FROM sqlite_schema WHERE name IN ('_cf_KV','_litestream_seq')",
                [],
                |row| row.get::<_, u32>(0)
            )?,
            0
        );
        Ok(())
    }
}
