//! Minecraft status JSON (spec http-client §7.5, lot OH5). Pure. The answer of a server is
//! untrusted: only four fields are read, every one is bounded, and only plain text leaves this
//! module. The icon, the names of the players and every other field are never read (N18).

use crate::feed::text::clean_text;
use serde::Serialize;
use serde_json::Value;

pub const MC_TEXT_MAX_DEPTH: usize = 16;
pub const MC_TEXT_MAX_NODES: usize = 1_000;
pub const MC_TEXT_MAX_CHARS: usize = 2_000;
pub const MC_MOTD_MAX_LINES: usize = 4;
pub const MC_MOTD_LINE_MAX_CHARS: usize = 120;
pub const MC_VERSION_MAX_CHARS: usize = 100;

/// What the front gets of a server (§11.3). Nothing else is ever added to this type.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct McStatus {
    pub motd_lines: Vec<String>,
    pub version_name: Option<String>,
    pub players_online: Option<u32>,
    pub players_max: Option<u32>,
}

/// Removes every `§` and the character that follows it (a lone final `§` too). The `&` codes are
/// not codes of the protocol and are left alone.
pub fn strip_section_codes(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c == '§' {
            chars.next();
        } else {
            out.push(c);
        }
    }
    out
}

/// What is left to visit while flattening a text component.
pub struct FlattenBudget {
    nodes: usize,
    chars: usize,
    text: String,
}

impl FlattenBudget {
    pub fn new() -> Self {
        Self {
            nodes: 0,
            chars: 0,
            text: String::new(),
        }
    }

    pub fn into_text(self) -> String {
        self.text
    }

    fn exhausted(&self) -> bool {
        self.nodes >= MC_TEXT_MAX_NODES || self.chars >= MC_TEXT_MAX_CHARS
    }

    fn push(&mut self, text: &str) {
        for c in text.chars() {
            if self.chars >= MC_TEXT_MAX_CHARS {
                return;
            }
            self.text.push(c);
            self.chars += 1;
        }
    }
}

impl Default for FlattenBudget {
    fn default() -> Self {
        Self::new()
    }
}

/// Plain text of a text component (F20): strings, lists, `text`, `fallback` of `translate` (never
/// the key) and `extra`. Styles, events, `score`, `selector`, `keybind`, `nbt` are ignored. The
/// recursion is at most `MC_TEXT_MAX_DEPTH` deep; a sub-tree beyond it is ignored, and the visit
/// stops after `MC_TEXT_MAX_NODES` nodes or `MC_TEXT_MAX_CHARS` characters.
pub fn flatten_component(value: &Value, depth: usize, budget: &mut FlattenBudget) {
    if depth > MC_TEXT_MAX_DEPTH || budget.exhausted() {
        return;
    }
    budget.nodes += 1;
    match value {
        Value::String(text) => budget.push(text),
        Value::Array(items) => {
            for item in items {
                flatten_component(item, depth + 1, budget);
            }
        }
        Value::Object(map) => {
            if let Some(Value::String(text)) = map.get("text") {
                budget.push(text);
            } else if let Some(Value::String(fallback)) =
                map.get("translate").and_then(|_| map.get("fallback"))
            {
                budget.push(fallback);
            }
            if let Some(Value::Array(extra)) = map.get("extra") {
                for item in extra {
                    flatten_component(item, depth + 1, budget);
                }
            }
        }
        Value::Number(_) | Value::Bool(_) | Value::Null => {}
    }
}

/// Up to four clean lines of a `description`.
fn motd_lines(description: &Value) -> Vec<String> {
    let mut budget = FlattenBudget::new();
    flatten_component(description, 0, &mut budget);
    let text = strip_section_codes(&budget.into_text());
    text.split('\n')
        .filter_map(|line| clean_text(line, MC_MOTD_LINE_MAX_CHARS))
        .take(MC_MOTD_MAX_LINES)
        .collect()
}

/// An integer of the JSON in 0..=2 147 483 647, else `None` (a float, a string, a huge number).
fn count(value: Option<&Value>) -> Option<u32> {
    let n = value?.as_i64()?;
    u32::try_from(n).ok().filter(|n| *n <= i32::MAX as u32)
}

/// Reads the status. `None` when the text is not JSON (or too deep: 128 levels, serde_json) or
/// its root is not an object; any missing or mistyped field is `None`/empty, never a rejection.
pub fn parse_status(json: &str) -> Option<McStatus> {
    let root: Value = serde_json::from_str(json).ok()?;
    let root = root.as_object()?;
    let version_name = root
        .get("version")
        .and_then(|v| v.get("name"))
        .and_then(Value::as_str)
        .and_then(|name| clean_text(&strip_section_codes(name), MC_VERSION_MAX_CHARS));
    let players = root.get("players");
    Some(McStatus {
        motd_lines: root.get("description").map(motd_lines).unwrap_or_default(),
        version_name,
        players_online: count(players.and_then(|p| p.get("online"))),
        players_max: count(players.and_then(|p| p.get("max"))),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const HYPIXEL: &str = include_str!("fixtures/hypixel_status.json");
    const VANILLA: &str = include_str!("fixtures/vanilla_status.json");
    const PAPER: &str = include_str!("fixtures/paper_components.json");

    fn flat(value: &Value) -> String {
        let mut budget = FlattenBudget::new();
        flatten_component(value, 0, &mut budget);
        budget.into_text()
    }

    fn lines(value: Value) -> Vec<String> {
        motd_lines(&value)
    }

    #[test]
    fn the_real_hypixel_answer_is_read() {
        let status = parse_status(HYPIXEL).expect("status");
        assert_eq!(
            status.motd_lines,
            [
                "Hypixel Network [1.8/26.4]",
                "HOLIDAY SALE - SB MINING & WOLF SLAYER"
            ]
        );
        assert_eq!(
            status.version_name.as_deref(),
            Some("Requires MC 1.8 / 1.21")
        );
        assert_eq!(status.players_online, Some(29_377));
        assert_eq!(status.players_max, Some(200_000));
    }

    #[test]
    fn the_vanilla_and_paper_answers_are_read() {
        let vanilla = parse_status(VANILLA).expect("status");
        assert_eq!(vanilla.motd_lines, ["A Minecraft Server"]);
        assert_eq!(vanilla.version_name.as_deref(), Some("1.21.4"));
        assert_eq!(
            (vanilla.players_online, vanilla.players_max),
            (Some(2), Some(20))
        );
        let paper = parse_status(PAPER).expect("status");
        assert_eq!(paper.motd_lines, ["Paper Survival", "Join us now!"]);
        assert_eq!(paper.version_name.as_deref(), Some("Paper 1.21.4"));
    }

    #[test]
    fn the_icon_and_the_players_are_never_returned() {
        // The fixtures do carry a favicon, a sample with names and extra fields.
        for (json, secrets) in [
            (VANILLA, ["Notch_Sample", "Dinnerbone_Sample"]),
            (PAPER, ["Steve_Sample", "modinfo"]),
        ] {
            assert!(json.contains("\"favicon\"") && json.contains("\"sample\""));
            let out = serde_json::to_string(&parse_status(json).unwrap()).unwrap();
            for forbidden in [
                "favicon",
                "data:image",
                "base64",
                "sample",
                "enforcesSecureChat",
            ] {
                assert!(!out.contains(forbidden), "{forbidden} in {out}");
            }
            for secret in secrets {
                assert!(!out.contains(secret), "{secret} in {out}");
            }
            let keys: Vec<String> = serde_json::from_str::<serde_json::Map<String, Value>>(&out)
                .unwrap()
                .keys()
                .cloned()
                .collect();
            assert_eq!(
                keys,
                ["motdLines", "playersMax", "playersOnline", "versionName"]
            );
        }
    }

    #[test]
    fn the_examples_of_the_spec_flatten_exactly() {
        assert_eq!(
            lines(json!("§aHypixel Network §c[1.8-1.21]\n§6§lSKYBLOCK")),
            ["Hypixel Network [1.8-1.21]", "SKYBLOCK"]
        );
        assert_eq!(
            lines(json!({"text":"A","extra":[{"text":"B","color":"red"},"C"]})),
            ["ABC"]
        );
        assert_eq!(
            lines(json!([{"text":"x"},{"translate":"k","fallback":"y"}])),
            ["xy"]
        );
        assert!(lines(json!({"translate":"multiplayer.x"})).is_empty());
    }

    #[test]
    fn other_component_fields_and_types_are_ignored() {
        assert_eq!(
            flat(
                &json!({"text":"a","score":{"name":"n","objective":"o"},"selector":"@a",
                "keybind":"key.jump","nbt":"x","color":"red","hoverEvent":{"value":"zz"},
                "extra":[1,true,null,{"keybind":"k"}]})
            ),
            "a"
        );
        assert_eq!(flat(&json!(42)), "");
        // `text` wins over `translate`; a fallback needs a translate.
        assert_eq!(
            flat(&json!({"text":"t","translate":"k","fallback":"f"})),
            "t"
        );
        assert_eq!(flat(&json!({"fallback":"f"})), "");
    }

    #[test]
    fn section_codes_are_stripped_with_their_character() {
        assert_eq!(strip_section_codes("a§kb§"), "ab");
        assert_eq!(strip_section_codes("§"), "");
        assert_eq!(strip_section_codes("§§a"), "a");
        assert_eq!(strip_section_codes("&a stays §l§né"), "&a stays é");
    }

    #[test]
    fn nesting_stops_at_depth_16_without_touching_the_stack() {
        let mut value = json!({"text": "a"});
        for _ in 0..2_000 {
            let mut node = serde_json::Map::new();
            node.insert("text".into(), json!("a"));
            node.insert("extra".into(), Value::Array(vec![value]));
            value = Value::Object(node);
        }
        // The root is at depth 0, the last visited node at depth 16 (extra items are one level
        // down: the list elements are visited directly).
        assert_eq!(flat(&value).len(), MC_TEXT_MAX_DEPTH + 1);
        // Dropping a 2 000-level value would itself recurse: not what is under test.
        std::mem::forget(value);
        // Same with lists.
        let mut value = json!("z");
        for _ in 0..2_000 {
            value = Value::Array(vec![value]);
        }
        assert_eq!(flat(&value), "");
        std::mem::forget(value);
        // A 200-level JSON text is refused by serde_json itself.
        let deep = format!("{}{}", "[".repeat(200), "]".repeat(200));
        assert_eq!(parse_status(&deep), None);
        let deep = format!("{{\"description\":{}{}}}", "[".repeat(200), "]".repeat(200));
        assert_eq!(parse_status(&deep), None);
    }

    #[test]
    fn a_flat_flood_stops_at_1000_nodes_and_2000_characters() {
        let extra: Vec<Value> = (0..5_000).map(|_| json!("x")).collect();
        let text = flat(&json!({"text": "", "extra": extra}));
        assert_eq!(text.len(), MC_TEXT_MAX_NODES - 1);
        let text = flat(&json!({"text": "y".repeat(50_000)}));
        assert_eq!(text.chars().count(), MC_TEXT_MAX_CHARS);
        let long: Vec<Value> = (0..50).map(|_| json!("w".repeat(500))).collect();
        assert_eq!(flat(&json!(long)).chars().count(), MC_TEXT_MAX_CHARS);
    }

    #[test]
    fn the_text_is_plain_clean_and_short() {
        let status = parse_status(
            &json!({"description": "§k§lbold\u{202E}rtl\u{200B}\u{7}\u{1b}[31m <script>alert(1)</script> §"})
                .to_string(),
        )
        .unwrap();
        assert_eq!(status.motd_lines.len(), 1);
        let line = &status.motd_lines[0];
        assert_eq!(line, "boldrtl[31m <script>alert(1)</script>");
        assert!(!line
            .chars()
            .any(|c| c.is_control() || c == '\u{202E}' || c == '§'));
        // 50 lines, empty ones, CRLF: 4 lines at most, each at most 120 characters.
        let many = (0..50)
            .map(|n| format!("l{n}"))
            .collect::<Vec<_>>()
            .join("\r\n");
        let status = parse_status(&json!({"description": many}).to_string()).unwrap();
        assert_eq!(status.motd_lines, ["l0", "l1", "l2", "l3"]);
        let status = parse_status(&json!({"description": "\n\n  \n\na\n\nb"}).to_string()).unwrap();
        assert_eq!(status.motd_lines, ["a", "b"]);
        let status = parse_status(&json!({"description": "m".repeat(1_000)}).to_string()).unwrap();
        assert!(status.motd_lines[0].chars().count() <= MC_MOTD_LINE_MAX_CHARS);
        let status =
            parse_status(&json!({"version": {"name": "§aV".repeat(200)}}).to_string()).unwrap();
        let version = status.version_name.unwrap();
        assert!(version.chars().count() <= MC_VERSION_MAX_CHARS && version.starts_with("VV"));
    }

    #[test]
    fn absurd_numbers_and_missing_fields_are_null_not_a_rejection() {
        for (online, expected) in [
            ("-5", None),
            ("1e12", None),
            ("1000000000000", None),
            ("\"many\"", None),
            ("2147483648", None),
            ("2.0", None),
            ("null", None),
            ("0", Some(0)),
            ("2147483647", Some(2_147_483_647)),
        ] {
            let json = format!("{{\"players\":{{\"online\":{online},\"max\":{online}}}}}");
            let status = parse_status(&json).expect("tolerant");
            assert_eq!(status.players_online, expected, "{online}");
            assert_eq!(status.players_max, expected, "{online}");
        }
        let empty = parse_status("{}").unwrap();
        assert_eq!(
            empty,
            McStatus {
                motd_lines: vec![],
                version_name: None,
                players_online: None,
                players_max: None
            }
        );
        let odd = parse_status(r#"{"version":5,"players":[1],"description":{"extra":3}}"#).unwrap();
        assert_eq!(odd.version_name, None);
        assert_eq!(odd.players_online, None);
    }

    #[test]
    fn a_root_that_is_not_an_object_is_refused() {
        for bad in ["[]", "\"text\"", "12", "null", "", "{", "not json"] {
            assert_eq!(parse_status(bad), None, "{bad}");
        }
    }
}
