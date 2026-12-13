use super::Result;
use rusqlite::{Connection, OptionalExtension, types::ValueRef};

fn identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

fn literal(value: ValueRef<'_>) -> String {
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
            // Hex keeps embedded NULs and invalid UTF-8 out of the SQL/JSON transport.
            let hex = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
            if matches!(value, ValueRef::Text(_)) {
                format!("CAST(X'{hex}' AS TEXT)")
            } else {
                format!("X'{hex}'")
            }
        }
    }
}

fn rows(db: &Connection, name: &str, statements: &mut Vec<String>) -> Result<()> {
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
    while let Some(row) = rows.next()? {
        let values = (0..fields.len())
            .map(|i| row.get_ref(i).map(literal))
            .collect::<rusqlite::Result<Vec<_>>>()?;
        statements.push(format!(
            "INSERT INTO {table} ({columns}) VALUES ({})",
            values.join(",")
        ));
    }
    Ok(())
}

pub(super) fn check_schema(db: &Connection) -> Result<()> {
    let table = db
        .query_row(
            "SELECT name FROM pragma_table_list WHERE schema='main' AND type='virtual' LIMIT 1",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    if let Some(name) = table {
        return Err(format!("Unsupported D1 virtual table {name}").into());
    }
    Ok(())
}

pub(super) fn dump(db: &Connection) -> Result<Vec<String>> {
    // All tables precede their rows. Recreate triggers afterwards so importing
    // an existing row never replays application side effects.
    let mut statements = vec!["PRAGMA defer_foreign_keys=ON".into()];
    let mut tables = vec![];
    let mut rest = vec![];
    let mut sequence = false;
    let mut schema=db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND tbl_name NOT GLOB '_cf_*' AND tbl_name NOT GLOB '_litestream_*' ORDER BY rowid")?;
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
            statements.push(sql);
            tables.push(name);
        } else {
            rest.push(sql)
        }
    }
    for table in &tables {
        rows(db, table, &mut statements)?
    }
    if sequence
        && statements
            .iter()
            .any(|q| q.to_ascii_uppercase().contains("AUTOINCREMENT"))
    {
        statements.push("DELETE FROM sqlite_sequence".into());
        rows(db, "sqlite_sequence", &mut statements)?;
    }
    statements.extend(rest);
    Ok(statements)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_virtual_tables_before_import() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch("CREATE VIRTUAL TABLE search USING fts5(body)")?;
        assert_eq!(
            check_schema(&db)
                .err()
                .ok_or("virtual table accepted")?
                .to_string(),
            "Unsupported D1 virtual table search"
        );
        Ok(())
    }

    #[test]
    fn restores_user_schema_data_and_counters_without_replaying_triggers() -> Result<()> {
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
        let tx = dest.transaction()?;
        for statement in dump(&source)? {
            tx.execute_batch(&statement)?;
        }
        tx.commit()?;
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
