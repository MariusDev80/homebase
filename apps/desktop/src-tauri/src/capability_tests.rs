//! Guard tests on `capabilities/default.json`: any change to the permissions of the main
//! window must be deliberate and updates this file in the same commit.

use serde_json::Value;
use std::{fs, path::Path};

fn default_capability() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities/default.json");
    serde_json::from_str(&fs::read_to_string(path).expect("read default.json")).expect("valid json")
}

fn permissions() -> Vec<Value> {
    default_capability()["permissions"]
        .as_array()
        .expect("permissions array")
        .clone()
}

fn urls(entry: &Value, key: &str) -> Vec<String> {
    entry[key]
        .as_array()
        .unwrap_or_else(|| panic!("opener scope has no {key}"))
        .iter()
        .map(|e| {
            let object = e.as_object().expect("scope entry is an object");
            assert_eq!(
                object.keys().collect::<Vec<_>>(),
                ["url"],
                "scope entries must only have a `url` key (no `app`, no `path`)"
            );
            object["url"].as_str().expect("url string").to_owned()
        })
        .collect()
}

#[test]
fn main_window_permissions_are_exactly_the_expected_ones() {
    let identifiers: Vec<String> = permissions()
        .iter()
        .map(|p| match p {
            Value::String(s) => s.clone(),
            other => other["identifier"].as_str().expect("identifier").to_owned(),
        })
        .collect();
    assert_eq!(
        identifiers,
        [
            "allow-get-autostart",
            "allow-set-autostart",
            "allow-weather-forecast",
            "allow-weather-geocode",
            "allow-net-target-list",
            "allow-net-target-request",
            "allow-net-target-update",
            "allow-net-target-rename",
            "allow-net-target-delete",
            "allow-backup-list",
            "allow-backup-create",
            "allow-backup-open-folder",
            "allow-backup-restore",
            "allow-backup-export",
            "allow-backup-pick-external",
            "allow-backup-acknowledge",
            "allow-config-export-save",
            "allow-config-import-pick",
            "allow-config-import-apply",
            "allow-dashboard-delete",
            "allow-time-validate",
            "allow-time-expand",
            "allow-reminder-list",
            "allow-reminder-create",
            "allow-reminder-update",
            "allow-reminder-delete",
            "allow-reminder-unseen-deliveries",
            "allow-reminder-mark-seen",
            "allow-session-list-running",
            "allow-session-history",
            "allow-session-start",
            "allow-session-stop",
            "allow-session-rename",
            "allow-session-delete",
            "allow-habit-list",
            "allow-habit-create",
            "allow-habit-update",
            "allow-habit-set-archived",
            "allow-habit-delete",
            "allow-habit-checks",
            "allow-habit-set-check",
            "allow-setting-get",
            "allow-setting-list",
            "allow-setting-set",
            "allow-setting-delete",
            "allow-dashboard-list",
            "allow-dashboard-get",
            "allow-dashboard-create",
            "allow-dashboard-ensure-default",
            "allow-dashboard-update",
            "allow-dashboard-update-theme",
            "allow-dashboard-create-with-widgets",
            "allow-widget-list",
            "allow-widget-get",
            "allow-widget-create",
            "allow-widget-update-config",
            "allow-widget-update-layout",
            "allow-widget-find-first-of-type",
            "allow-widget-delete",
            "allow-note-get",
            "allow-note-create",
            "allow-note-update",
            "allow-note-delete",
            "allow-note-search",
            "allow-shortcut-list",
            "allow-shortcut-create",
            "allow-shortcut-update",
            "allow-shortcut-delete",
            "allow-shortcut-reorder",
            "allow-shortcut-search",
            "allow-todo-list-for-widget",
            "allow-todo-list-create",
            "allow-todo-list-items",
            "allow-todo-create",
            "allow-todo-update",
            "allow-todo-shift-repeat-due",
            "allow-todo-set-completed",
            "allow-todo-delete",
            "allow-todo-due",
            "allow-todo-overdue",
            "allow-todo-repeating-due",
            "allow-todo-reorder",
            "allow-todo-clear-completed",
            "allow-todo-search",
            "opener:allow-open-url",
        ]
    );
}

#[test]
fn opener_is_limited_to_http_and_https_open_url() {
    let serialized = serde_json::to_string(&permissions()).expect("serialize");
    for forbidden in [
        "opener:default",
        "open-path",
        "reveal",
        "mailto",
        "tel:",
        "file:",
    ] {
        assert!(
            !serialized.contains(forbidden),
            "permissions must not mention {forbidden}"
        );
    }

    let permissions = permissions();
    let opener = permissions
        .iter()
        .find(|p| p["identifier"] == "opener:allow-open-url")
        .expect("scoped opener permission");
    assert_eq!(urls(opener, "allow"), ["https://*", "http://*"]);
    assert_eq!(urls(opener, "deny"), ["*\"*", "* *"]);
}

/// True if `text` contains `"http:` followed by something other than `/` (a permission
/// identifier such as `"http:default"`), as opposed to an `"http://*"` URL pattern.
fn mentions_http_permission(text: &str) -> bool {
    text.match_indices("\"http:")
        .any(|(index, found)| !text[index + found.len()..].starts_with('/'))
}

fn read_capability(name: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("capabilities")
        .join(name);
    fs::read_to_string(path).expect("read capability")
}

#[test]
fn no_http_plugin_permission() {
    for name in ["default.json", "debug.json"] {
        assert!(!mentions_http_permission(&read_capability(name)), "{name}");
    }
    assert!(mentions_http_permission(r#"["http:default"]"#));
    assert!(!mentions_http_permission(r#"[{"url":"http://*"}]"#));
}

#[test]
fn capability_files_are_exactly_default_and_debug() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("capabilities");
    let mut names: Vec<String> = fs::read_dir(dir)
        .expect("read capabilities dir")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    names.sort();
    assert_eq!(names, ["debug.json", "default.json"]);
}

#[test]
fn cargo_toml_has_no_http_plugin() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml");
    let manifest = fs::read_to_string(path).expect("read Cargo.toml");
    assert!(!manifest.contains("tauri-plugin-http"));
}

#[test]
fn csp_is_exact() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("tauri.conf.json");
    let config: Value =
        serde_json::from_str(&fs::read_to_string(path).expect("read tauri.conf.json"))
            .expect("valid json");
    assert_eq!(
        config["app"]["security"]["csp"]
            .as_str()
            .expect("csp string"),
        concat!(
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; ",
            "img-src 'self' data:; font-src 'self' data:; ",
            "connect-src 'self' ipc: http://ipc.localhost; object-src 'none'; ",
            "base-uri 'self'; frame-ancestors 'none'; form-action 'none'"
        )
    );
    assert_eq!(
        config["app"]["security"]["dangerousDisableAssetCspModification"],
        serde_json::json!(["style-src"])
    );
}

#[test]
fn debug_capability_is_exact() {
    let capability: Value = serde_json::from_str(&read_capability("debug.json")).expect("json");
    assert_eq!(capability["windows"], serde_json::json!(["main"]));
    assert_eq!(
        capability["permissions"],
        serde_json::json!([
            "allow-schedule-test-notification",
            "core:webview:allow-internal-toggle-devtools"
        ])
    );
    assert!(capability.get("remote").is_none());
    assert!(capability.get("webviews").is_none());
}

/// The front has no SQL access: tauri-plugin-sql only runs the migrations from Rust (preload).
#[test]
fn no_sql_plugin_permission() {
    for name in ["default.json", "debug.json"] {
        let text = read_capability(name);
        assert!(!text.contains("\"sql:"), "{name}");
        let capability: Value = serde_json::from_str(&text).expect("valid json");
        for permission in capability["permissions"].as_array().expect("permissions") {
            let identifier = match permission {
                Value::String(s) => s.as_str(),
                other => other["identifier"].as_str().expect("identifier"),
            };
            assert!(!identifier.starts_with("sql:"), "{name}: {identifier}");
        }
    }
}

#[test]
fn front_has_no_sql_plugin_package() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    for package in ["package.json", "apps/web/package.json", "package-lock.json"] {
        let text = fs::read_to_string(root.join(package)).expect("read package file");
        assert!(!text.contains("plugin-sql"), "{package}");
    }
}

#[test]
fn no_other_window_or_remote_access() {
    let capability = default_capability();
    assert_eq!(capability["windows"], serde_json::json!(["main"]));
    assert!(capability.get("remote").is_none());
    assert!(capability.get("webviews").is_none());
}

#[test]
fn no_dialog_fs_process_or_shell_permission() {
    for name in ["default.json", "debug.json"] {
        let capability: Value = serde_json::from_str(&read_capability(name)).expect("valid json");
        for permission in capability["permissions"].as_array().expect("permissions") {
            let identifier = match permission {
                Value::String(s) => s.as_str(),
                other => other["identifier"].as_str().expect("identifier"),
            };
            for prefix in ["dialog:", "fs:", "process:", "shell:"] {
                assert!(
                    !identifier.starts_with(prefix),
                    "{name}: forbidden permission {identifier}"
                );
            }
            assert!(
                !identifier.starts_with("opener:") || identifier == "opener:allow-open-url",
                "{name}: unexpected opener permission {identifier}"
            );
        }
    }
}

/// The dialog plugin is registered (Rust side) but exposes nothing to the JS: no `dialog:*`
/// identifier anywhere in a capability file, and no npm package for it.
#[test]
fn dialog_plugin_exposes_nothing_to_the_front() {
    for name in ["default.json", "debug.json"] {
        let capability: Value = serde_json::from_str(&read_capability(name)).expect("valid json");
        let mut text = serde_json::to_string(&capability["permissions"]).expect("serialize");
        text.make_ascii_lowercase();
        assert!(!text.contains("dialog"), "{name}");
        assert!(
            !text.contains("plugin-fs") && !text.contains("fs:"),
            "{name}"
        );
    }
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    for package in ["package.json", "apps/web/package.json"] {
        let text = fs::read_to_string(root.join(package)).expect("package.json");
        assert!(!text.contains("plugin-dialog") && !text.contains("plugin-fs"));
    }
}

/// The scheduler shows its notifications from Rust: the front gets the twelve schedule commands,
/// the seven habit commands and no `core:`, `notification:` or `autostart:` plugin permission.
#[test]
fn schedule_commands_add_no_plugin_permission() {
    // `default.json` only: `debug.json` keeps its devtools permission.
    for permission in permissions() {
        let identifier = match &permission {
            Value::String(s) => s.as_str(),
            other => other["identifier"].as_str().expect("identifier"),
        };
        for prefix in ["core:", "notification:", "autostart:"] {
            assert!(
                !identifier.starts_with(prefix),
                "forbidden permission {identifier}"
            );
        }
    }
    let schedule = permissions()
        .iter()
        .filter(|p| {
            p.as_str().is_some_and(|s| {
                s.starts_with("allow-reminder-") || s.starts_with("allow-session-")
            })
        })
        .count();
    assert_eq!(schedule, 12);
    let habits = permissions()
        .iter()
        .filter(|p| p.as_str().is_some_and(|s| s.starts_with("allow-habit-")))
        .count();
    assert_eq!(habits, 7);
}

/// Typed data commands (spec typed-data-commands, lot TC2: settings, dashboards, widget
/// instances): 18 permissions, no more (`allow-dashboard-delete` is the older backup command).
#[test]
fn data_commands_of_lot_tc2_add_exactly_eighteen_permissions() {
    let data = permissions()
        .iter()
        .filter(|p| {
            p.as_str().is_some_and(|s| {
                s != "allow-dashboard-delete"
                    && (s.starts_with("allow-setting-")
                        || s.starts_with("allow-dashboard-")
                        || s.starts_with("allow-widget-"))
            })
        })
        .count();
    assert_eq!(data, 18);
}

/// Typed data commands, lot TC3 (notes, shortcuts, todos, search included): 25 permissions.
#[test]
fn data_commands_of_lot_tc3_add_exactly_twenty_five_permissions() {
    let count = |prefix: &str| {
        permissions()
            .iter()
            .filter(|p| p.as_str().is_some_and(|s| s.starts_with(prefix)))
            .count()
    };
    assert_eq!(count("allow-note-"), 5);
    assert_eq!(count("allow-shortcut-"), 6);
    assert_eq!(count("allow-todo-"), 14);
}

/// Outbound allowlist, lot OH2: five permissions (the other net_*, feed_* and probe_* ones come
/// with their own lots), and still no `dialog:` permission (the dialog is opened from Rust).
#[test]
fn net_commands_add_exactly_five_permissions_so_far() {
    let count = |prefix: &str| {
        permissions()
            .iter()
            .filter(|p| p.as_str().is_some_and(|s| s.starts_with(prefix)))
            .count()
    };
    assert_eq!(count("allow-net-target-"), 5);
    assert_eq!(count("allow-net-settings-"), 0);
    assert_eq!(count("allow-feed-"), 0);
    assert_eq!(count("allow-probe-"), 0);
}

#[test]
fn net_sql_stays_in_net_modules() {
    let mut files = Vec::new();
    rust_sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    let tables = ["net_targets", "net_settings", "feed_filters", "feed_items"];
    for file in files {
        let path = file.to_string_lossy().replace('\\', "/");
        // Allowed locations (spec http-client 12); tests and this guard are exempt.
        if path.ends_with("capability_tests.rs")
            || path.contains("/net/targets/")
            || path.ends_with("/net/settings.rs")
            || path.contains("/feed/")
            || path.ends_with("_tests.rs")
        {
            continue;
        }
        let text = fs::read_to_string(&file).expect("read source");
        let production = text
            .split(
                "#[cfg(test)]
mod tests",
            )
            .next()
            .expect("production part");
        for table in tables {
            assert!(
                !production.contains(table),
                "{path} mentions {table} outside the net modules"
            );
        }
    }
}

fn read_json(name: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(name);
    serde_json::from_str(&fs::read_to_string(path).expect("read json")).expect("valid json")
}

/// Capabilities can also be declared inline in the Tauri config or added at runtime: none may be.
#[test]
fn no_capability_outside_the_capabilities_folder() {
    for name in ["tauri.conf.json", "tauri.dev.conf.json"] {
        let config = read_json(name);
        assert!(
            config["app"]["security"].get("capabilities").is_none(),
            "{name} declares inline capabilities"
        );
    }
    let mut keys: Vec<String> = read_json("tauri.dev.conf.json")
        .as_object()
        .expect("object")
        .keys()
        .cloned()
        .collect();
    keys.sort();
    assert_eq!(keys, ["identifier", "productName"]);
}

/// A hand-made permission set could bundle `sql:*` and be referenced from a capability.
#[test]
fn permissions_folder_only_holds_autogenerated() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("permissions");
    let names: Vec<String> = fs::read_dir(dir)
        .expect("read permissions dir")
        .map(|entry| {
            entry
                .expect("entry")
                .file_name()
                .to_string_lossy()
                .into_owned()
        })
        .collect();
    assert_eq!(names, ["autogenerated"]);
}

fn rust_sources(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    for entry in fs::read_dir(dir).expect("read src dir") {
        let path = entry.expect("entry").path();
        if path.is_dir() {
            rust_sources(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

#[test]
fn no_runtime_capability_is_added() {
    let mut files = Vec::new();
    rust_sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    assert!(files.len() > 5);
    let needle = ["add_", "capability"].concat();
    for file in files {
        if file.file_name().is_some_and(|n| n == "capability_tests.rs") {
            continue;
        }
        let text = fs::read_to_string(&file).expect("read source");
        assert!(
            !text.contains(&needle),
            "{} adds a capability",
            file.display()
        );
    }
}
