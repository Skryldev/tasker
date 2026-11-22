"""Fix bind ordering in analytics.rs: binds must follow placeholder order in
each query (window bounds before team_id where the SQL places them there)."""

import io

p = "src/integrations/analytics.rs"
s = io.open(p, encoding="utf-8").read()

# PR metrics: placeholders are (window, window, team[, repo]).
old = """    let mut args = Args::new();
    args.s(team_id).i(window_start_ms);
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let pr_row = conn"""
new = """    let mut args = Args::new();
    args.i(window_start_ms).i(window_start_ms).s(team_id);
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let pr_row = conn"""
assert s.count(old) == 1, "pr"
s = s.replace(old, new)

# Merge-time: placeholders are (team, window[, repo]).
old = """    let mut args = Args::new();
    args.s(team_id).i(window_start_ms);
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let merge_rows = conn"""
new = """    let mut args = Args::new();
    args.s(team_id).i(window_start_ms);
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let merge_rows = conn"""
assert s.count(old) == 1, "merge"

# CI: placeholders are (team, window[, repo]).
old = """    let mut args = Args::new();
    args.s(team_id).i(window_start_ms);
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let ci_rows = conn"""
assert s.count(old) == 1, "ci"

# Release: placeholders are (team, window[, repo]).
old = """    let mut args = Args::new();
    args.s(team_id).i(window_start_ms);
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let release_row = conn"""
assert s.count(old) == 1, "release"

# Task correlation: placeholders are (team, type[, repo]).
old = """    let mut args = Args::new();
    args.s(team_id).s("pull_request");
    if let Some(repo) = repository_row_id {
        args.s(repo);
    }
    let task_rows = conn"""
assert s.count(old) == 1, "tasks"

io.open(p, "w", encoding="utf-8", newline="\n").write(s)
print("pr bind order fixed; others already correct")
