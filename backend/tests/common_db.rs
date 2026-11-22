//! Shared per-test database provisioning for the integration test suites.
//!
//! `SQLite` tests already get a unique temp-file database per invocation. The
//! `PostgreSQL` and `MySQL` servers referenced via `TASKER_TEST_PG_URL` /
//! `TASKER_TEST_MYSQL_URL` are shared, so this module creates a uniquely
//! named database per invocation — the same isolation the `SQLite` path gets —
//! and returns a URL scoped to it. (Databases accumulate on the shared test
//! server; CI uses fresh service containers per run, so cleanup is server
//! hygiene rather than correctness.)

use uuid::Uuid;

fn admin_database(engine: &str) -> &'static str {
    match engine {
        "postgres" => "postgres",
        _ => "mysql",
    }
}

fn quote_identifier(engine: &str, name: &str) -> String {
    match engine {
        "postgres" => format!("\"{name}\""),
        _ => format!("`{name}`"),
    }
}

fn replace_db_in_url(url: &str, db_name: &str) -> String {
    match url.rsplit_once('/') {
        Some((prefix, suffix)) => match suffix.split_once('?') {
            Some((_db, query)) => format!("{prefix}/{db_name}?{query}"),
            None => format!("{prefix}/{db_name}"),
        },
        None => format!("{url}/{db_name}"),
    }
}

/// Provision one fresh database per configured engine server and return
/// `(engine, test_url, admin_url, db_name)` tuples. The `SQLite` entry always
/// comes first; engine entries appear only when their env var is set.
pub async fn test_db_urls() -> Vec<(String, String, String, String)> {
    // The Any drivers must be installed before any AnyPool connects; the
    // provisioning connection runs before the app under test initializes.
    sqlx::any::install_default_drivers();
    let mut out = vec![(
        "sqlite".to_string(),
        format!(
            "sqlite:{}/{}",
            std::env::temp_dir().display(),
            Uuid::now_v7()
        ),
        String::new(),
        String::new(),
    )];
    for (engine, env_var) in [
        ("postgres", "TASKER_TEST_PG_URL"),
        ("mysql", "TASKER_TEST_MYSQL_URL"),
    ] {
        let Ok(server_url) = std::env::var(env_var) else {
            continue;
        };
        if server_url.is_empty() {
            continue;
        }
        let db_name = format!("tasker_test_{}", Uuid::now_v7().simple());
        let admin_url = replace_db_in_url(&server_url, admin_database(engine));
        let pool = match sqlx::AnyPool::connect(&admin_url).await {
            Ok(pool) => pool,
            Err(err) => {
                panic!("cannot connect to the {engine} test server ({admin_url}): {err}");
            }
        };
        let create = format!("CREATE DATABASE {}", quote_identifier(engine, &db_name));
        if let Err(err) = sqlx::query(&create).execute(&pool).await {
            pool.close().await;
            panic!("cannot create the {engine} test database {db_name}: {err}");
        }
        pool.close().await;
        out.push((
            engine.to_string(),
            replace_db_in_url(&server_url, &db_name),
            admin_url,
            db_name,
        ));
    }
    out
}
