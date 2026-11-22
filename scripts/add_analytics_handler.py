"""Append the analytics handler to integrations/api.rs (one-shot)."""

import io

p = "src/integrations/api.rs"
s = io.open(p, encoding="utf-8").read()

if "async fn development_analytics" in s:
    print("handler already present")
else:
    handler = '''

#[derive(Deserialize)]
pub struct AnalyticsQuery {
    #[serde(default)]
    pub window_days: Option<i64>,
    #[serde(default)]
    pub repository_id: Option<String>,
}

/// Team-scoped development analytics (Phase 8C, Workstream 4). Query-time
/// aggregation over the tenant-isolated artifact tables; members (read
/// access) may view — metrics are observational and never change task
/// state.
async fn development_analytics(
    State(state): State<AppState>,
    Path(team_id): Path<String>,
    axum::extract::Query(query): axum::extract::Query<AnalyticsQuery>,
    AuthedUser { id: user, .. }: AuthedUser,
) -> Result<Json<serde_json::Value>, AppError> {
    let mut conn = state.db.conn();
    crate::authorization::require_capability(
        &mut conn,
        &team_id,
        &user,
        crate::authorization::Capability::ViewTeam,
    )
    .await?;
    let now = crate::util::now_ms();
    let window_start =
        super::analytics::window_start_ms(query.window_days.unwrap_or(30), now)?;
    let snapshot = super::analytics::development_analytics(
        &mut conn,
        &team_id,
        query.repository_id.as_deref(),
        window_start,
    )
    .await?;
    Ok(Json(json!({
        "team_id": team_id,
        "window_days": query.window_days.unwrap_or(30),
        "generated_at": now,
        "metrics": super::analytics::to_json(&snapshot),
    })))
}
'''
    s = s.rstrip() + "\n" + handler
    io.open(p, "w", encoding="utf-8", newline="\n").write(s)
    print("analytics handler appended")
