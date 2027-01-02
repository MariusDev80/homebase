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
            "allow-net-settings-get",
            "allow-net-settings-set",
            "allow-feed-fetch",
            "allow-feed-items",
            "allow-feed-filter-set",
            "allow-probe-run",
            "allow-app-launcher-list",
            "allow-app-launcher-request",
            "allow-app-launcher-reconfirm",
            "allow-app-launcher-rename",
            "allow-app-launcher-delete",
            "allow-app-launcher-launch",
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
            "allow-trash-purge",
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
            "allow-session-pause",
            "allow-session-resume",
            "allow-session-restart",
            "allow-session-acknowledge",
            "allow-habit-list",
            "allow-habit-create",
            "allow-habit-update",
            "allow-habit-set-archived",
            "allow-habit-delete",
            "allow-habit-checks",
            "allow-habit-set-check",
            "allow-sound-state",
            "allow-sound-stop",
            "allow-sound-set-muted",
            "allow-sound-set-volume",
            "allow-sound-test",
            "allow-sound-close",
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
            "allow-trash-widget",
            "allow-trash-dashboard",
            "allow-trash-list",
            "allow-trash-restore",
            "allow-note-for-widget",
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
            "allow-goal-list",
            "allow-goal-create",
            "allow-goal-update",
            "allow-goal-add-progress",
            "allow-goal-set-archived",
            "allow-goal-delete",
            "allow-resource-category-list",
            "allow-resource-category-create",
            "allow-resource-category-update",
            "allow-resource-category-delete",
            "allow-resource-article-list",
            "allow-resource-article-get",
            "allow-resource-article-create",
            "allow-resource-article-update",
            "allow-resource-article-delete",
            "allow-resource-article-pin",
            "allow-resource-search-page",
            "allow-resource-image-add",
            "allow-resource-image-read",
            "allow-resource-link-list",
            "allow-resource-link-set",
            "allow-resource-link-delete",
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
            "img-src 'self' data: blob:; font-src 'self' data:; ",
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

/// The scheduler shows its notifications from Rust: the front gets the sixteen schedule commands,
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
    assert_eq!(schedule, 16);
    let habits = permissions()
        .iter()
        .filter(|p| p.as_str().is_some_and(|s| s.starts_with("allow-habit-")))
        .count();
    assert_eq!(habits, 7);
}

/// Sound bar (spec reliable-reminders 4.4): one permission per command, and nothing else.
#[test]
fn sound_commands_add_exactly_six_permissions() {
    let count = permissions()
        .iter()
        .filter(|p| p.as_str().is_some_and(|s| s.starts_with("allow-sound-")))
        .count();
    assert_eq!(count, 6);
}

/// Typed data commands (spec typed-data-commands, lot TC2: settings, dashboards, widget
/// instances): 17 permissions, no more (`widget_delete` was removed, spec trash 5.1).
#[test]
fn data_commands_of_lot_tc2_keep_exactly_seventeen_permissions() {
    let data = permissions()
        .iter()
        .filter(|p| {
            p.as_str().is_some_and(|s| {
                s.starts_with("allow-setting-")
                    || s.starts_with("allow-dashboard-")
                    || s.starts_with("allow-widget-")
            })
        })
        .count();
    assert_eq!(data, 17);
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

/// Outbound allowlist, final count after lot OH4: five permissions for the targets, two for the
/// settings, three for the feeds and one for the probes. Still no `dialog:` permission.
#[test]
fn net_commands_add_exactly_eleven_permissions() {
    let count = |prefix: &str| {
        permissions()
            .iter()
            .filter(|p| p.as_str().is_some_and(|s| s.starts_with(prefix)))
            .count()
    };
    assert_eq!(count("allow-net-target-"), 5);
    assert_eq!(count("allow-net-settings-"), 2);
    assert_eq!(count("allow-feed-"), 3);
    assert_eq!(count("allow-probe-"), 1);
    assert_eq!(
        count("allow-net-target-")
            + count("allow-net-settings-")
            + count("allow-feed-")
            + count("allow-probe-"),
        11
    );
}

/// CA-OH3-5: the feed commands only take a target id (the URL always comes from the consented
/// Parameter names of the first `fn` of `chunk` (one line or several): the text between the
/// parenthesis that follows `fn` and the first closing one, split on commas, type removed.
fn parameter_names(chunk: &str) -> Vec<String> {
    let after_fn = chunk.split("fn ").nth(1).expect("a fn");
    let params = after_fn
        .split_once('(')
        .and_then(|(_, rest)| rest.split_once(')'))
        .expect("parameter list")
        .0;
    params
        .split(',')
        .filter_map(|piece| piece.split(':').next())
        .map(|name| {
            name.trim()
                .trim_start_matches("mut ")
                .trim_start_matches("r#")
                .to_owned()
        })
        .collect()
}

#[test]
fn parameter_names_reads_single_and_multi_line_signatures() {
    assert_eq!(
        parameter_names("fn f(url: String, mut r#host: u8) {"),
        ["url", "host"]
    );
    let multi = parameter_names(
        "
pub async fn f(
    a: State<'_, X>,
    port: u16,
) -> R {",
    );
    assert!(multi.contains(&"a".to_owned()) && multi.contains(&"port".to_owned()));
}

/// CA-OH3-5, CA-OH4-3: the feed and probe commands only take a target id (the URL, host and port
/// always come from the consented target). Reads the source of every `#[tauri::command]` in
/// `src/feed/mod.rs` and `src/probe/mod.rs`; no other file of those folders declares a command.
#[test]
fn outbound_commands_take_no_url() {
    // No inline test module in these files: the whole source is production code.
    for (folder, production, expected) in [
        ("feed", include_str!("feed/mod.rs"), 3),
        ("probe", include_str!("probe/mod.rs"), 1),
    ] {
        let mut commands = 0;
        for chunk in production.split("#[tauri::command").skip(1) {
            commands += 1;
            for name in parameter_names(chunk) {
                assert!(
                    !["url", "host", "port"].contains(&name.as_str()),
                    "a {folder} command takes `{name}`"
                );
            }
        }
        assert_eq!(commands, expected, "commands of src/{folder}");
        let mut files = Vec::new();
        rust_sources(
            &Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("src")
                .join(folder),
            &mut files,
        );
        for file in files.iter().filter(|f| !f.ends_with("mod.rs")) {
            let text = fs::read_to_string(file).expect("read source");
            assert!(
                !text.contains("#[tauri::command"),
                "{} declares a command",
                file.display()
            );
        }
    }
}

/// §13: the LAN client (HTTP in clear towards an IP literal of the LAN) and the transports built on
/// the clients stay private to `src/net/`: the probes only reach them through `NetClient::probe_http`.
#[test]
fn lan_client_is_only_used_by_probes() {
    let mut found = false;
    for (path, text) in all_sources() {
        let production = production_part(&text);
        let names = [
            "lan_client",
            "public_client",
            "lan_transport",
            "public_transport",
            "transport_for",
        ];
        if names.iter().any(|name| production.contains(name)) {
            found = true;
            assert!(
                path.contains("/src/net/"),
                "{path} uses a client or a transport of the network core"
            );
        }
    }
    assert!(found, "the LAN client must exist");
}

/// §13, CA-OH4-3: a raw TCP connection is only opened by `src/probe/tcp.rs` (the probes, and later
/// the Minecraft probe through `connect_with_timeout`).
#[test]
fn raw_tcp_only_in_probes() {
    let mut found = false;
    for (path, text) in all_sources() {
        if ["TcpStream::connect", "TcpSocket", "socket2"]
            .iter()
            .any(|needle| production_part(&text).contains(needle))
        {
            found = true;
            assert!(
                path.ends_with("/src/probe/tcp.rs"),
                "{path} opens a raw TCP connection"
            );
        }
    }
    assert!(found, "src/probe/tcp.rs must open the connection");
}

/// N19: `unsafe_code` is denied crate-wide by the compiler (`[lints.rust]` in Cargo.toml); this guard
/// checks that the denial is there, and that the only exceptions are the listed files, each with
/// its own Win32 call: the consent task dialog (`task_dialog.rs`, which never enables
/// hyperlinks) and the ring of timers and alarms (`ringer.rs`, which only plays from memory).
#[test]
fn unsafe_and_win32_bindings_are_confined_to_the_listed_files() {
    let cargo = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"))
        .expect("read Cargo.toml");
    let lints = cargo
        .split("[lints.rust]")
        .nth(1)
        .expect("[lints.rust]")
        .split("\n[")
        .next()
        .expect("section");
    assert!(
        lints.replace(' ', "").contains("unsafe_code=\"deny\""),
        "unsafe_code must be denied"
    );
    // `(file, the Win32 call only it may name)`.
    let allowed = [
        ("/src/net/targets/task_dialog.rs", "TaskDialogIndirect"),
        ("/src/schedule/ringer.rs", "PlaySoundW"),
    ];
    let mut found = 0;
    for (path, text) in all_sources() {
        let production = production_part(&text);
        let exception = allowed.iter().find(|(file, _)| path.ends_with(file));
        if exception.is_some() {
            found += 1;
            assert_eq!(
                production.matches("allow(unsafe_code)").count(),
                1,
                "{path} must have exactly one exception"
            );
            assert_eq!(production.matches("unsafe {").count(), 1, "{path}");
            assert!(production.contains("// SAFETY:"), "{path} lacks SAFETY");
            for flag in ["TDF_ENABLE_HYPERLINKS", "SND_FILENAME", "SND_ALIAS"] {
                assert!(!production.contains(flag), "{path} uses {flag}");
            }
        } else {
            for needle in ["allow(unsafe_code)", "windows_sys", "extern \""] {
                assert!(!production.contains(needle), "{path} contains {needle}");
            }
        }
        for (file, call) in allowed {
            assert!(
                path.ends_with(file) || !production.contains(call),
                "{path} contains {call}"
            );
        }
    }
    assert_eq!(found, allowed.len(), "every listed file must exist");
}

/// CA-OH4-2: the LAN client is built with the resolver that refuses every name, no redirect, no
/// proxy, and no weakened TLS (the global `danger_accept_invalid` guard also applies).
#[test]
fn lan_client_is_built_without_resolution_redirect_proxy_or_tls_escape() {
    let net = production_part(include_str!("net/mod.rs"));
    let builder = net
        .split("fn build_lan_client()")
        .nth(1)
        .expect("build_lan_client")
        .split("\n}\n")
        .next()
        .expect("body");
    for needed in [
        ".dns_resolver(DenyAllResolver)",
        "redirect::Policy::none()",
        ".no_proxy()",
        ".https_only(false)",
        ".tls_backend_native()",
    ] {
        assert!(builder.contains(needed), "the LAN client lacks {needed}");
    }
    // Exactly one redirect policy and one resolver in the LAN builder.
    assert_eq!(builder.matches(".redirect(").count(), 1);
    assert_eq!(builder.matches(".dns_resolver(").count(), 1);
    assert!(!builder.contains("danger_accept_invalid"));
    assert!(!builder.contains("GuardedResolver"));
}

/// Production part of a source file: what precedes its test module. Cutting at
/// the first `#[cfg(test)]` would skip almost all of `lib.rs`, whose second
/// line is `#[cfg(test)] mod capability_tests;`.
fn production_part(text: &str) -> &str {
    let normalized_cut = ["#[cfg(test)]\nmod tests", "#[cfg(test)]\r\nmod tests"]
        .iter()
        .filter_map(|marker| text.find(marker))
        .min();
    match normalized_cut {
        Some(at) => &text[..at],
        None => text,
    }
}

fn all_sources() -> Vec<(String, String)> {
    let mut files = Vec::new();
    rust_sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    files
        .into_iter()
        .map(|file| {
            let path = file.to_string_lossy().replace('\\', "/");
            let text = fs::read_to_string(&file).expect("read source");
            (path, text)
        })
        .filter(|(path, _)| {
            !path.ends_with("/capability_tests.rs")
                && !path.ends_with("/tests.rs")
                && !path.ends_with("_tests.rs")
                && !path.contains("/fixtures/")
        })
        .collect()
}

/// §13: the feed sources are Marius' data, never code.
#[test]
fn no_hardcoded_feed_hosts() {
    for (path, text) in all_sources() {
        assert!(
            !production_part(&text).contains("hypixel.net"),
            "{path} hardcodes a feed host"
        );
    }
}

/// §13: no certificate or proxy escape hatch, no extra HTTP stack.
#[test]
fn no_dangerous_tls_or_proxy() {
    for (path, text) in all_sources() {
        let production = production_part(&text);
        for needle in ["danger_accept_invalid", ".proxy("] {
            assert!(!production.contains(needle), "{path} uses {needle}");
        }
    }
    let cargo = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("Cargo.toml"))
        .expect("read Cargo.toml");
    let line = |name: &str| {
        cargo
            .lines()
            .find(|l| l.trim_start().starts_with(name))
            .unwrap_or_else(|| panic!("{name} not in Cargo.toml"))
            .to_owned()
    };
    let reqwest = line("reqwest");
    for feature in [
        "gzip",
        "brotli",
        "zstd",
        "deflate",
        "cookies",
        "http2",
        "system-proxy",
        "rustls",
        "default-tls",
    ] {
        assert!(!reqwest.contains(feature), "reqwest enables {feature}");
    }
    assert!(!line("feed-rs").contains("sanitize"));
    for forbidden in ["tauri-plugin-http", "hickory", "trust-dns"] {
        assert!(
            !cargo.contains(forbidden),
            "Cargo.toml mentions {forbidden}"
        );
    }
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
        // The command identifiers (invoke handler of lib.rs) are not SQL.
        let production = if path.ends_with("/src/lib.rs") {
            production
                .replace("net_settings_get", "")
                .replace("net_settings_set", "")
                .replace("feed::feed_items", "")
        } else {
            production.to_owned()
        };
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

/// Spec app-launchers §7: the table of the launcher is read and written by the `apps` module
/// only. `db.rs` is exempt for the name of the migration file in `include_str!` and the
/// description of the migration (they must match the file name, see `registered_migrations_*`).
#[test]
fn app_launcher_sql_stays_in_apps_module() {
    let mut files = Vec::new();
    rust_sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    for file in files {
        let path = file.to_string_lossy().replace('\\', "/");
        if path.ends_with("capability_tests.rs")
            || path.contains("/src/apps/")
            || path.ends_with("_tests.rs")
        {
            continue;
        }
        let text = fs::read_to_string(&file).expect("read source");
        let mut production = production_part(&text).to_owned();
        if path.ends_with("/src/db.rs") {
            production = production
                .replace("V10__app_launchers.sql", "")
                .replace("description: \"app_launchers\"", "");
        }
        assert!(
            !production.contains("app_launchers"),
            "{path} mentions app_launchers outside the apps module"
        );
    }
}

/// Spec app-launchers §7: PE and image parsing live in `apps/icon.rs` (and its tests) only.
#[test]
fn pe_and_icon_parsing_stay_in_icon_module() {
    let mut files = Vec::new();
    rust_sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    let (object, ico) = (["object", "::"].concat(), ["ico", "::"].concat());
    for file in files {
        let path = file.to_string_lossy().replace('\\', "/");
        if path.ends_with("capability_tests.rs")
            || path.ends_with("/src/apps/icon.rs")
            || path.ends_with("/src/apps/icon_tests.rs")
        {
            continue;
        }
        let text = fs::read_to_string(&file).expect("read source");
        for needle in [&object, &ico] {
            assert!(
                !text.contains(needle.as_str()),
                "{path} uses {needle} outside the icon module"
            );
        }
    }
}

/// Spec app-launchers §7: the installation key file is named in `apps/token.rs` only.
#[test]
fn install_key_stays_in_apps_module() {
    let mut files = Vec::new();
    rust_sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    let name = ["app-launchers", ".id"].concat();
    for file in files {
        let path = file.to_string_lossy().replace('\\', "/");
        if path.ends_with("capability_tests.rs") || path.ends_with("/src/apps/token.rs") {
            continue;
        }
        let text = fs::read_to_string(&file).expect("read source");
        assert!(
            !text.contains(name.as_str()),
            "{path} mentions the installation key file"
        );
    }
}

/// Spec app-launchers §7: six permissions for the six commands, nothing else.
#[test]
fn app_launcher_commands_add_exactly_six_permissions() {
    let count = permissions()
        .iter()
        .filter(|p| {
            p.as_str()
                .is_some_and(|s| s.starts_with("allow-app-launcher-"))
        })
        .count();
    assert_eq!(count, 6);
}

/// Spec app-launchers §7, T1: no launcher command takes a path, an argument, a directory, an
/// icon, a seal or a key. Reads the source of every command of `src/apps/mod.rs` (the only file
/// of the folder that declares one).
#[test]
fn app_launcher_commands_take_no_path() {
    let production = include_str!("apps/mod.rs");
    // Substrings, so that `exe_path` or `program_dir` do not slip through.
    let forbidden = [
        "path", "file", "exe", "program", "dir", "arg", "cwd", "command", "url", "icon", "mac",
        "token", "key",
    ];
    let mut commands = 0;
    for chunk in production.split("#[tauri::command").skip(1) {
        commands += 1;
        for name in parameter_names(chunk) {
            assert!(
                !forbidden.iter().any(|word| name.contains(word)),
                "an app launcher command takes `{name}`"
            );
        }
    }
    assert_eq!(commands, 6, "commands of src/apps/mod.rs");
    let mut files = Vec::new();
    rust_sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src/apps"),
        &mut files,
    );
    for file in files.iter().filter(|f| !f.ends_with("mod.rs")) {
        let text = fs::read_to_string(file).expect("read source");
        assert!(
            !text.contains("#[tauri::command"),
            "{} declares a command",
            file.display()
        );
    }
}

/// Spec app-launchers §7: a process is created in `src/apps/launch.rs` only; the opener's
/// `open_path` only in `src/backup/commands.rs`.
#[test]
fn process_spawn_only_in_launcher() {
    for (path, text) in all_sources() {
        let production = production_part(&text);
        if !path.ends_with("/src/apps/launch.rs") {
            for needle in [
                "process::Command",
                "Command::new",
                "CreateProcess",
                "ShellExecute",
                "runas",
            ] {
                assert!(
                    !production.contains(needle),
                    "{path} contains {needle} outside the launcher"
                );
            }
        }
        if !path.ends_with("/src/backup/commands.rs") {
            assert!(!production.contains("open_path"), "{path} uses open_path");
        }
    }
}

/// Spec app-launchers §7, A6: the launcher passes no argument, no environment, and names no
/// interpreter.
#[test]
fn launcher_passes_no_argument() {
    let production = production_part(include_str!("apps/launch.rs"));
    for needle in [
        ".arg(",
        ".args(",
        "raw_arg",
        ".env(",
        ".envs(",
        ".stdin(",
        ".stdout(",
        ".stderr(",
        "cmd",
        "powershell",
    ] {
        assert!(!production.contains(needle), "launch.rs contains {needle}");
    }
}

/// Spec goals-widget §4.3: six permissions for the six `goal_*` commands, nothing else.
#[test]
fn goal_commands_add_exactly_six_permissions() {
    let count = permissions()
        .iter()
        .filter(|p| p.as_str().is_some_and(|s| s.starts_with("allow-goal-")))
        .count();
    assert_eq!(count, 6);
}

/// The SQL patterns that would read or write the table of the goals.
fn goal_sql_patterns(text: &str) -> Vec<&'static str> {
    let lower = text
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    [
        "from goals",
        "into goals",
        "update goals",
        "table goals",
        "join goals",
    ]
    .into_iter()
    .filter(|pattern| lower.contains(pattern))
    .collect()
}

/// Spec goals-widget §4.3: the SQL on the `goals` table lives in `src/data/goals.rs` only.
/// The module is also named `goals`
/// (`data::goals::goal_list`): the guard targets the SQL, not the word.
#[test]
fn goal_sql_stays_in_data_goals() {
    let mut files = Vec::new();
    rust_sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    let mut scanned_goals_module = false;
    for file in files {
        let path = file.to_string_lossy().replace('\\', "/");
        if path.ends_with("capability_tests.rs")
            || path.ends_with("_tests.rs")
            || path.contains("/tests/")
        {
            continue;
        }
        let text = fs::read_to_string(&file).expect("read source");
        let found = goal_sql_patterns(production_part(&text));
        if path.ends_with("/src/data/goals.rs") {
            // The only file allowed to hold it: proves that the guard really scanned files.
            assert!(!found.is_empty(), "the guard does not see data/goals.rs");
            scanned_goals_module = true;
            continue;
        }
        assert!(
            found.is_empty(),
            "{path} has SQL on the goals table outside data/goals.rs: {found:?}"
        );
    }
    assert!(scanned_goals_module);
}

#[test]
fn goal_sql_guard_detects_each_pattern_and_not_the_module_path() {
    for sample in [
        "SELECT * FROM goals",
        "insert into goals (id)",
        "UPDATE goals SET a = 1",
        "ALTER TABLE goals ADD",
        "x JOIN goals g",
        "DELETE FROM\n   goals WHERE id = 1",
    ] {
        assert_eq!(goal_sql_patterns(sample).len(), 1, "{sample}");
    }
    assert!(goal_sql_patterns("data::goals::goal_list,").is_empty());
}

/// Spec resources §2.10 and resource-pins §2.2: sixteen permissions for the sixteen `resource_*`
/// commands, nothing else.
#[test]
fn resource_commands_add_exactly_sixteen_permissions() {
    let count = |prefix: &str| {
        permissions()
            .iter()
            .filter(|p| p.as_str().is_some_and(|s| s.starts_with(prefix)))
            .count()
    };
    assert_eq!(count("allow-resource-category-"), 4);
    assert_eq!(count("allow-resource-article-"), 6);
    assert_eq!(count("allow-resource-search-"), 1);
    assert_eq!(count("allow-resource-image-"), 2);
    assert_eq!(count("allow-resource-link-"), 3);
    assert_eq!(count("allow-resource-"), 16);
}

const RESOURCE_TABLES: [&str; 6] = [
    "resource_categories",
    "resource_articles",
    "resource_article_tags",
    "resource_images",
    "resource_link_choices",
    "resource_pins",
];

/// Spec resources §2.10: the tables of V12 and V14 are named in `src/data/resources/` only.
#[test]
fn resource_sql_stays_in_data_resources() {
    let migrations = concat!(
        include_str!("../migrations/V12__resources.sql"),
        include_str!("../migrations/V14__resource_pins.sql")
    );
    for table in RESOURCE_TABLES {
        assert!(
            migrations.contains(&format!("CREATE TABLE {table} (")),
            "{table} is not a table of V12 or V14"
        );
    }
    let mut scanned_module = false;
    for (path, text) in all_sources() {
        if path.contains("/src/data/resources/") {
            scanned_module = true;
            continue;
        }
        if path.contains("/tests/") {
            continue;
        }
        let mut production = production_part(&text).to_owned();
        // `db.rs` names the frozen V14 file, which is the name of its table.
        if path.ends_with("/src/db.rs") {
            for name in ["V14__resource_pins.sql", "\"resource_pins\""] {
                production = production.replace(name, "");
            }
        }
        for table in RESOURCE_TABLES {
            assert!(
                !production.contains(table),
                "{path} mentions {table} outside data/resources"
            );
        }
    }
    assert!(scanned_module);
}

/// Every `.rs` file of `src/data/resources/`, tests included.
fn resource_sources() -> Vec<(String, String)> {
    let mut files = Vec::new();
    rust_sources(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src/data/resources"),
        &mut files,
    );
    assert!(files.len() >= 7, "the resource module was not scanned");
    files
        .into_iter()
        .map(|file| {
            let path = file.to_string_lossy().replace('\\', "/");
            let text = fs::read_to_string(&file).expect("read source");
            (path, text)
        })
        .collect()
}

/// Spec resources §2.10: the sixteen commands live in `src/data/resources/`, and none takes a
/// path, a file, a directory, a name, an extension or a URL. (The `url` field of
/// `ResourceLinkChoiceInputDto` is stored data, never opened by Rust.)
#[test]
fn resource_commands_take_no_path() {
    let forbidden = ["path", "file", "dir", "name", "ext", "url"];
    let mut commands = 0;
    for (path, text) in resource_sources() {
        for chunk in production_part(&text).split("#[tauri::command").skip(1) {
            commands += 1;
            for name in parameter_names(chunk) {
                assert!(
                    !forbidden.iter().any(|word| name.contains(word)),
                    "a resource command of {path} takes `{name}`"
                );
            }
        }
    }
    assert_eq!(commands, 16, "commands of src/data/resources");
    for (path, text) in all_sources() {
        if path.contains("/src/data/resources/") {
            continue;
        }
        for chunk in production_part(&text).split("#[tauri::command").skip(1) {
            let declared = chunk.split("fn ").nth(1).expect("a fn");
            assert!(
                !declared.starts_with("resource_"),
                "{path} declares a resource command"
            );
        }
    }
}

/// Spec resources §2.10: the addresses of article links are never opened or fetched by Rust.
#[test]
fn resource_links_are_never_opened_by_rust() {
    for (path, text) in resource_sources() {
        for needle in ["opener", "open_url", "NetClient"] {
            assert!(!text.contains(needle), "{path} contains {needle}");
        }
        // The URL parser is the only part of reqwest allowed here, never a client.
        for rest in text.split("reqwest").skip(1) {
            assert!(
                rest.starts_with("::Url") && !rest[5..].starts_with(char::is_alphanumeric),
                "{path} uses reqwest for something else than reqwest::Url"
            );
        }
    }
}

/// Spec resources §2.10: no provisional body is left.
#[test]
fn no_resource_stub_remains() {
    for (path, text) in resource_sources() {
        assert!(!text.contains("STUB("), "{path} still has a stub");
    }
}

/// Paths listed in each `generate_handler!` of `lib.rs`, in order.
fn handler_lists() -> Vec<Vec<String>> {
    let source = fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/lib.rs"))
        .expect("read lib.rs");
    source
        .split("tauri::generate_handler![")
        .skip(1)
        .map(|rest| {
            let body = rest.split(']').next().expect("closing bracket");
            body.split(',')
                .map(str::trim)
                .filter(|entry| !entry.is_empty())
                .map(str::to_owned)
                .collect()
        })
        .collect()
}

#[test]
fn debug_and_release_handler_lists_differ_only_by_the_spike_command() {
    let lists = handler_lists();
    assert_eq!(lists.len(), 2, "one debug list and one release list");
    let (debug, release) = (&lists[0], &lists[1]);
    let debug_without_spike: Vec<&String> = debug
        .iter()
        .filter(|entry| *entry != "spike::schedule_test_notification")
        .collect();
    assert_eq!(debug.len(), debug_without_spike.len() + 1, "spike in debug");
    assert!(!release.contains(&"spike::schedule_test_notification".to_owned()));
    assert_eq!(
        debug_without_spike,
        release.iter().collect::<Vec<_>>(),
        "the debug and release handler lists of lib.rs must stay identical"
    );
}

/// Spec restore-native-confirm §7.1 (20): `backup_restore` goes through the native confirmation,
/// and the unconfirmed staging helpers are not reachable from production code except in `restore.rs`.
#[test]
fn backup_restore_opens_the_native_confirmation() {
    let commands =
        fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/backup/commands.rs"))
            .expect("read commands.rs");
    let start = commands
        .find("pub async fn backup_restore")
        .expect("backup_restore");
    let rest = &commands[start..];
    let end = rest.find("\n}\n").expect("end of backup_restore");
    let block = &rest[..end];
    let consent = block
        .find("restore_with_consent")
        .expect("backup_restore calls restore_with_consent");
    assert!(!block.contains("stage_restore"));
    assert!(
        block
            .find("request_restart()")
            .is_none_or(|at| at > consent),
        "the restart must come after the confirmation"
    );
    for (path, text) in all_sources() {
        if path.ends_with("/src/backup/restore.rs") {
            continue;
        }
        assert!(
            !production_part(&text).contains("stage_restore"),
            "{path} stages a restoration without the native confirmation"
        );
        if !path.ends_with("/src/backup/restore_consent.rs") {
            assert!(
                !production_part(&text).contains("commit_restore"),
                "{path} commits a restoration without the native confirmation"
            );
        }
    }
}
