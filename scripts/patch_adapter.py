"""Patch the GitHub adapter with artifact extraction (one-shot migration script)."""

import io

p = "src/integrations/github.rs"
s = io.open(p, encoding="utf-8").read()

old_import = "use crate::integrations::webhook::{"
new_import = """use crate::integrations::webhook::artifacts::{
    ArtifactUpsert, PullRequestState, ReviewState, WorkflowRunConclusion, WorkflowRunStatus,
};
use crate::integrations::webhook::{"""
assert s.count(old_import) == 1, "import"
s = s.replace(old_import, new_import)

anchor = """    fn normalize(&self, event_type_raw: &str, payload: &str) -> NormalizedOutcome {
        let parsed: Value = match serde_json::from_str(payload) {
            Ok(v) => v,
            Err(_) => {
                return NormalizedOutcome::Invalid {
                    reason: "payload is not valid JSON",
                };
            }
        };
        match event_type_raw {
            "push" => normalize_push(&parsed),
            "pull_request" => normalize_pull_request(&parsed),
            "create" | "delete" => normalize_ref(event_type_raw, &parsed),
            "release" => normalize_release(&parsed),
            _ => NormalizedOutcome::Unsupported {
                reason: "github event outside the supported vocabulary",
            },
        }
    }
}"""
assert s.count(anchor) == 1, "normalize anchor"

addition = """    fn normalize(&self, event_type_raw: &str, payload: &str) -> NormalizedOutcome {
        let parsed: Value = match serde_json::from_str(payload) {
            Ok(v) => v,
            Err(_) => {
                return NormalizedOutcome::Invalid {
                    reason: "payload is not valid JSON",
                };
            }
        };
        match event_type_raw {
            "push" => normalize_push(&parsed),
            "pull_request" => normalize_pull_request(&parsed),
            "create" | "delete" => normalize_ref(event_type_raw, &parsed),
            "release" => normalize_release(&parsed),
            _ => NormalizedOutcome::Unsupported {
                reason: "github event outside the supported vocabulary",
            },
        }
    }

    fn extract_artifacts(&self, event_type_raw: &str, payload: &str) -> Vec<ArtifactUpsert> {
        let parsed: Value = match serde_json::from_str(payload) {
            Ok(v) => v,
            Err(_) => return Vec::new(),
        };
        match event_type_raw {
            "pull_request" => extract_pull_request(&parsed).into_iter().collect(),
            "pull_request_review" => extract_review(&parsed).into_iter().collect(),
            "workflow_run" => extract_workflow_run(&parsed).into_iter().collect(),
            "release" => extract_release(&parsed).into_iter().collect(),
            _ => Vec::new(),
        }
    }
}

fn extract_pull_request(parsed: &Value) -> Option<ArtifactUpsert> {
    let repo_id = parsed.pointer("/repository/id").and_then(Value::as_i64)?;
    let repo_full_name = crate::util::truncate(
        parsed
            .pointer("/repository/full_name")
            .and_then(Value::as_str)
            .unwrap_or(""),
        255,
    );
    let number = parsed.pointer("/pull_request/number").and_then(Value::as_i64)?;
    let external_pr_id = parsed
        .pointer("/pull_request/id")
        .and_then(Value::as_i64)
        .map(|id| id.to_string())?;
    let state = if parsed.pointer("/pull_request/merged").and_then(Value::as_bool) == Some(true) {
        PullRequestState::Merged
    } else {
        match parsed.pointer("/pull_request/state").and_then(Value::as_str) {
            Some("closed") => PullRequestState::Closed,
            _ => PullRequestState::Open,
        }
    };
    Some(ArtifactUpsert::PullRequest {
        repo_external_id: repo_id.to_string(),
        repo_full_name,
        external_pr_id,
        number,
        title: parsed
            .pointer("/pull_request/title")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 500)),
        author_login: parsed
            .pointer("/pull_request/user/login")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 255)),
        source_branch: parsed
            .pointer("/pull_request/head/ref")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 255)),
        target_branch: parsed
            .pointer("/pull_request/base/ref")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 255)),
        state,
        is_merged: parsed.pointer("/pull_request/merged").and_then(Value::as_bool) == Some(true),
        is_draft: parsed.pointer("/pull_request/draft").and_then(Value::as_bool) == Some(true),
        head_sha: parsed
            .pointer("/pull_request/head/sha")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 64)),
        base_sha: parsed
            .pointer("/pull_request/base/sha")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 64)),
        html_url: parsed
            .pointer("/pull_request/html_url")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 500)),
        provider_created_at: parse_timestamp(
            parsed.pointer("/pull_request/created_at").and_then(Value::as_str),
        ),
        provider_updated_at: parse_timestamp(
            parsed.pointer("/pull_request/updated_at").and_then(Value::as_str),
        ),
        provider_merged_at: parse_timestamp(
            parsed.pointer("/pull_request/merged_at").and_then(Value::as_str),
        ),
        provider_closed_at: parse_timestamp(
            parsed.pointer("/pull_request/closed_at").and_then(Value::as_str),
        ),
    })
}

fn extract_review(parsed: &Value) -> Option<ArtifactUpsert> {
    let repo_id = parsed.pointer("/repository/id").and_then(Value::as_i64)?;
    let pr_number = parsed.pointer("/pull_request/number").and_then(Value::as_i64)?;
    let external_review_id = parsed
        .pointer("/review/id")
        .and_then(Value::as_i64)
        .map(|id| id.to_string())?;
    let state = match parsed.pointer("/review/state").and_then(Value::as_str) {
        Some("approved") => ReviewState::Approved,
        Some("changes_requested") => ReviewState::ChangesRequested,
        Some("dismissed") => ReviewState::Dismissed,
        Some("commented") => ReviewState::Commented,
        _ => ReviewState::Pending,
    };
    Some(ArtifactUpsert::Review {
        repo_external_id: repo_id.to_string(),
        pr_number,
        external_review_id,
        reviewer_login: parsed
            .pointer("/review/user/login")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 255)),
        state,
        submitted_at: parse_timestamp(
            parsed.pointer("/review/submitted_at").and_then(Value::as_str),
        ),
    })
}

fn extract_workflow_run(parsed: &Value) -> Option<ArtifactUpsert> {
    let repo_id = parsed.pointer("/repository/id").and_then(Value::as_i64)?;
    let repo_full_name = crate::util::truncate(
        parsed
            .pointer("/repository/full_name")
            .and_then(Value::as_str)
            .unwrap_or(""),
        255,
    );
    let external_run_id = parsed
        .pointer("/workflow_run/id")
        .and_then(Value::as_i64)
        .map(|id| id.to_string())?;
    let status = match parsed.pointer("/workflow_run/status").and_then(Value::as_str) {
        Some("queued") => WorkflowRunStatus::Queued,
        Some("in_progress") => WorkflowRunStatus::InProgress,
        _ => WorkflowRunStatus::Completed,
    };
    let conclusion = match parsed.pointer("/workflow_run/conclusion").and_then(Value::as_str) {
        Some("success") => Some(WorkflowRunConclusion::Success),
        Some("failure") => Some(WorkflowRunConclusion::Failure),
        Some("cancelled") => Some(WorkflowRunConclusion::Cancelled),
        Some("neutral") => Some(WorkflowRunConclusion::Neutral),
        Some("skipped") => Some(WorkflowRunConclusion::Skipped),
        Some("timed_out") => Some(WorkflowRunConclusion::TimedOut),
        _ => Some(WorkflowRunConclusion::Unknown),
    };
    let completed = status == WorkflowRunStatus::Completed;
    Some(ArtifactUpsert::WorkflowRun {
        repo_external_id: repo_id.to_string(),
        repo_full_name,
        external_run_id,
        attempt: parsed
            .pointer("/workflow_run/run_attempt")
            .and_then(Value::as_i64)
            .unwrap_or(1),
        workflow_name: parsed
            .pointer("/workflow_run/name")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 255)),
        branch: parsed
            .pointer("/workflow_run/head_branch")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 255)),
        head_sha: parsed
            .pointer("/workflow_run/head_sha")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 64)),
        actor_login: parsed
            .pointer("/workflow_run/actor/login")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 255)),
        status,
        conclusion: if completed { conclusion } else { None },
        started_at: parse_timestamp(
            parsed
                .pointer("/workflow_run/run_started_at")
                .and_then(Value::as_str),
        ),
        updated_at: parse_timestamp(
            parsed
                .pointer("/workflow_run/updated_at")
                .and_then(Value::as_str),
        ),
    })
}

fn extract_release(parsed: &Value) -> Option<ArtifactUpsert> {
    let repo_id = parsed.pointer("/repository/id").and_then(Value::as_i64)?;
    let repo_full_name = crate::util::truncate(
        parsed
            .pointer("/repository/full_name")
            .and_then(Value::as_str)
            .unwrap_or(""),
        255,
    );
    let external_release_id = parsed
        .pointer("/release/id")
        .and_then(Value::as_i64)
        .map(|id| id.to_string())?;
    Some(ArtifactUpsert::Release {
        repo_external_id: repo_id.to_string(),
        repo_full_name,
        external_release_id,
        tag_name: parsed
            .pointer("/release/tag_name")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 255)),
        name: parsed
            .pointer("/release/name")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 255)),
        is_prerelease: parsed.pointer("/release/prerelease").and_then(Value::as_bool) == Some(true),
        is_draft: parsed.pointer("/release/draft").and_then(Value::as_bool) == Some(true),
        author_login: parsed
            .pointer("/release/author/login")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 255)),
        html_url: parsed
            .pointer("/release/html_url")
            .and_then(Value::as_str)
            .map(|s| crate::util::truncate(s, 500)),
        published_at: parse_timestamp(
            parsed.pointer("/release/published_at").and_then(Value::as_str),
        ),
    })
}"""
s = s.replace(anchor, addition)
io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("adapter extraction added")
