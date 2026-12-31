//! Guard (spec trash 3.2): no production statement reads or changes a filtered table directly.
//! Reads go through the `live_*` views; an `UPDATE` or a `DELETE` of a table names a view in the
//! same statement. Each string literal of the sources is checked on its own.

use std::path::Path;

const TABLES: [&str; 5] = [
    "dashboards",
    "widget_instances",
    "notes",
    "todo_lists",
    "todos",
];
/// The only sources allowed to see the trash (`data/trash.rs` comes with the trash commands).
const EXCEPTIONS: [&str; 2] = ["data/trash.rs", "backup/config_transfer.rs"];

#[derive(Debug, PartialEq)]
enum Token {
    Literal(String),
    Word(String),
    Punct(char),
}

/// Just enough of a Rust lexer to tell string literals, comments and braces apart.
fn tokens(source: &str) -> Vec<Token> {
    let c: Vec<char> = source.chars().collect();
    let at = |i: usize| c.get(i).copied().unwrap_or('\0');
    let is_word = |ch: char| ch.is_alphanumeric() || ch == '_';
    let mut out = Vec::new();
    let mut i = 0;
    while i < c.len() {
        match c[i] {
            '/' if at(i + 1) == '/' => {
                while i < c.len() && c[i] != '\n' {
                    i += 1;
                }
            }
            '/' if at(i + 1) == '*' => {
                let mut depth = 0;
                while i < c.len() {
                    if c[i] == '/' && at(i + 1) == '*' {
                        depth += 1;
                        i += 2;
                    } else if c[i] == '*' && at(i + 1) == '/' {
                        depth -= 1;
                        i += 2;
                        if depth == 0 {
                            break;
                        }
                    } else {
                        i += 1;
                    }
                }
            }
            '"' => {
                let mut text = String::new();
                i += 1;
                while i < c.len() && c[i] != '"' {
                    if c[i] == '\\' {
                        i += 1;
                        match at(i) {
                            'n' | 't' | 'r' => text.push(' '),
                            '\n' | '\r' => text.push(' '),
                            other => text.push(other),
                        }
                    } else {
                        text.push(c[i]);
                    }
                    i += 1;
                }
                i += 1;
                out.push(Token::Literal(text));
            }
            '\'' => {
                if at(i + 1) == '\\' {
                    i += 3;
                    while i < c.len() && c[i] != '\'' {
                        i += 1;
                    }
                    i += 1;
                } else if at(i + 2) == '\'' {
                    i += 3;
                } else {
                    i += 1; // a lifetime
                }
            }
            ch if is_word(ch) => {
                let start = i;
                while i < c.len() && is_word(c[i]) {
                    i += 1;
                }
                let word: String = c[start..i].iter().collect();
                let mut hashes = 0;
                while at(i + hashes) == '#' {
                    hashes += 1;
                }
                if matches!(word.as_str(), "r" | "br" | "cr") && at(i + hashes) == '"' {
                    i += hashes + 1;
                    let mut text = String::new();
                    while i < c.len() && !(c[i] == '"' && (1..=hashes).all(|k| at(i + k) == '#')) {
                        text.push(c[i]);
                        i += 1;
                    }
                    i += hashes + 1;
                    out.push(Token::Literal(text));
                } else {
                    out.push(Token::Word(word));
                }
            }
            ch => {
                if !ch.is_whitespace() {
                    out.push(Token::Punct(ch));
                }
                i += 1;
            }
        }
    }
    out
}

/// Index after the brace block opened at `open`.
fn after_block(t: &[Token], open: usize) -> usize {
    let mut depth = 0;
    for (i, token) in t.iter().enumerate().skip(open) {
        match token {
            Token::Punct('{') => depth += 1,
            Token::Punct('}') => {
                depth -= 1;
                if depth == 0 {
                    return i + 1;
                }
            }
            _ => {}
        }
    }
    t.len()
}

/// The literals of `source`, those of the inline `#[cfg(test)] mod … { … }` blocks left out.
fn production_literals(source: &str) -> Vec<String> {
    let t = tokens(source);
    let word = |i: usize, w: &str| matches!(t.get(i), Some(Token::Word(x)) if x == w);
    let punct = |i: usize, p: char| t.get(i) == Some(&Token::Punct(p));
    let cfg_test = |i: usize| {
        punct(i, '#')
            && punct(i + 1, '[')
            && word(i + 2, "cfg")
            && punct(i + 3, '(')
            && word(i + 4, "test")
            && punct(i + 5, ')')
            && punct(i + 6, ']')
    };
    let mut out = Vec::new();
    let mut i = 0;
    while i < t.len() {
        if cfg_test(i) {
            let mut j = i + 7;
            // Other attributes and the visibility.
            loop {
                if punct(j, '#') {
                    while j < t.len() && !punct(j, ']') {
                        j += 1;
                    }
                    j += 1;
                } else if word(j, "pub") {
                    j += 1;
                    if punct(j, '(') {
                        j += 3;
                    }
                } else {
                    break;
                }
            }
            if word(j, "mod") && punct(j + 2, '{') {
                i = after_block(&t, j + 2);
                continue;
            }
        }
        if let Token::Literal(text) = &t[i] {
            out.push(text.clone());
        }
        i += 1;
    }
    out
}

/// The statements of a SQL text, as lower case words and punctuation. Comments are dropped and
/// the content of the SQL strings is replaced by `?`.
fn statements(sql: &str) -> Vec<Vec<String>> {
    let c: Vec<char> = sql.to_lowercase().chars().collect();
    let mut all = vec![Vec::new()];
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        let next = c.get(i + 1).copied();
        if ch == '-' && next == Some('-') {
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
        } else if ch == '/' && next == Some('*') {
            i += 2;
            while i < c.len() && !(c[i] == '*' && c.get(i + 1) == Some(&'/')) {
                i += 1;
            }
            i += 2;
        } else if ch == '\'' {
            i += 1;
            while i < c.len() && c[i] != '\'' {
                i += 1;
            }
            i += 1;
            if let Some(last) = all.last_mut() {
                last.push("?".to_owned());
            }
        } else if ch == ';' {
            all.push(Vec::new());
            i += 1;
        } else if ch.is_alphanumeric() || ch == '_' {
            let start = i;
            while i < c.len() && (c[i].is_alphanumeric() || c[i] == '_') {
                i += 1;
            }
            if let Some(last) = all.last_mut() {
                last.push(c[start..i].iter().collect());
            }
        } else {
            // Quoting characters are ignored, so that a quoted table name is still seen.
            if !ch.is_whitespace() && !matches!(ch, '"' | '`' | '[' | ']') {
                if let Some(last) = all.last_mut() {
                    last.push(ch.to_string());
                }
            }
            i += 1;
        }
    }
    all
}

#[derive(Debug, Default)]
struct Report {
    violations: Vec<String>,
    /// Statements that read a `live_*` view or change one of the filtered tables.
    matched: usize,
}

/// Whether the FROM clause starting at `start` names a filtered table as a source: first, after a
/// comma or inside parentheses. A nested `SELECT` is left to its own FROM.
fn from_clause_names_a_table(w: &[String], start: usize) -> bool {
    // One entry per open parenthesis: whether it holds sources (not arguments or a sub-select).
    let mut sources = vec![true];
    let mut expected = true;
    for (i, word) in w.iter().enumerate().skip(start) {
        let holds_sources = sources.last().copied().unwrap_or(false);
        match word.as_str() {
            "(" => sources.push(expected),
            ")" => {
                sources.pop();
                if sources.is_empty() {
                    return false;
                }
                expected = false;
            }
            "," => expected = holds_sources,
            "select" | "values" | "with" => {
                if let Some(last) = sources.last_mut() {
                    *last = false;
                }
                expected = false;
            }
            "where" | "order" | "group" | "having" | "limit" | "union" | "except" | "intersect"
            | "returning" | "window"
                if sources.len() == 1 =>
            {
                return false;
            }
            _ if expected => {
                if w.get(i + 1).is_some_and(|next| next == ".") {
                    continue; // the schema prefix
                }
                if word == "." {
                    continue;
                }
                if TABLES.contains(&word.as_str()) {
                    return true;
                }
                expected = false;
            }
            _ => {}
        }
    }
    false
}

fn check_statement(w: &[String], report: &mut Report) {
    let get = |i: usize| w.get(i).map(String::as_str).unwrap_or("");
    // The table named at `i`, past an optional `main.` prefix.
    let name_at = |i: usize| if get(i + 1) == "." { i + 2 } else { i };
    let is_table = |i: usize| TABLES.contains(&get(i));
    let names_a_view = w.iter().any(|x| x.starts_with("live_"));
    let mut matched = names_a_view;
    let mut bad = false;
    for i in 0..w.len() {
        match get(i) {
            "from" | "join" => {
                let deletes = get(i) == "from" && i > 0 && get(i - 1) == "delete";
                if from_clause_names_a_table(w, i + 1) {
                    matched = true;
                    bad |= !deletes || !names_a_view;
                }
            }
            // `x IN todos` reads the table.
            "in" if is_table(name_at(i + 1)) => {
                matched = true;
                bad = true;
            }
            "into" if is_table(name_at(i + 1)) => {
                let upserts = w.windows(2).any(|p| p[0] == "do" && p[1] == "update");
                if i > 0 && get(i - 1) == "replace" {
                    matched = true;
                    bad = true;
                } else if upserts {
                    matched = true;
                    bad |= !names_a_view;
                }
            }
            "update" => {
                let j = if get(i + 1) == "or" { i + 3 } else { i + 1 };
                if is_table(name_at(j)) {
                    matched = true;
                    bad |= !names_a_view;
                }
            }
            _ => {}
        }
    }
    report.matched += usize::from(matched);
    if bad {
        report.violations.push(w.join(" "));
    }
}

fn check(source: &str) -> Report {
    let mut report = Report::default();
    for literal in production_literals(source) {
        for statement in statements(&literal) {
            check_statement(&statement, &mut report);
        }
    }
    report
}

fn is_test_file(name: &str) -> bool {
    name.ends_with("_tests.rs") || matches!(name, "tests.rs" | "test_support.rs" | "support.rs")
}

fn walk(root: &Path, dir: &Path, found: &mut Vec<(String, Report)>) {
    for entry in std::fs::read_dir(dir).expect("dir") {
        let path = entry.expect("entry").path();
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .expect("utf-8 name")
            .to_owned();
        if path.is_dir() {
            if name != "tests" {
                walk(root, &path, found);
            }
            continue;
        }
        let relative = path
            .strip_prefix(root)
            .expect("under src")
            .to_string_lossy()
            .replace('\\', "/");
        if !name.ends_with(".rs") || is_test_file(&name) || EXCEPTIONS.contains(&relative.as_str())
        {
            continue;
        }
        let source = std::fs::read_to_string(&path).expect("read");
        found.push((relative, check(&source)));
    }
}

#[test]
fn no_production_statement_bypasses_the_live_views() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut found = Vec::new();
    walk(&root, &root, &mut found);
    let violations: Vec<String> = found
        .iter()
        .flat_map(|(file, r)| r.violations.iter().map(move |v| format!("{file}: {v}")))
        .collect();
    assert!(violations.is_empty(), "{violations:#?}");
    // It cannot pass by having read nothing.
    for (file, at_least) in [
        ("data/dashboards.rs", 5),
        ("data/widgets.rs", 5),
        ("data/notes.rs", 3),
        ("data/todos.rs", 10),
        ("backup/dashboard_delete.rs", 2),
    ] {
        let matched = found
            .iter()
            .find(|(f, _)| f == file)
            .map_or(0, |(_, r)| r.matched);
        assert!(matched >= at_least, "{file}: {matched} statements");
    }
}

/// The only sources allowed to delete a group, which erases its content by cascade
/// (`backup/import_trash.rs` comes with the import into the trash).
const GROUP_DELETERS: [&str; 3] = [
    "data/trash.rs",
    "backup/config_transfer.rs",
    "backup/import_trash.rs",
];

/// Number of statements of `source` that delete from `trash_groups`.
fn group_deletions(source: &str) -> usize {
    production_literals(source)
        .iter()
        .flat_map(|literal| statements(literal))
        .filter(|w| {
            w.iter().enumerate().any(|(i, word)| {
                // Past an optional schema prefix.
                let name = if w.get(i + 2).is_some_and(|x| x == ".") {
                    i + 3
                } else {
                    i + 1
                };
                word == "from"
                    && i > 0
                    && w[i - 1] == "delete"
                    && w.get(name).is_some_and(|x| x == "trash_groups")
            })
        })
        .count()
}

fn deleting_files(root: &Path, dir: &Path, found: &mut Vec<(String, usize)>) {
    for entry in std::fs::read_dir(dir).expect("dir") {
        let path = entry.expect("entry").path();
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .expect("utf-8 name")
            .to_owned();
        if path.is_dir() {
            if name != "tests" {
                deleting_files(root, &path, found);
            }
        } else if name.ends_with(".rs") && !is_test_file(&name) {
            let count = group_deletions(&std::fs::read_to_string(&path).expect("read"));
            if count > 0 {
                let relative = path.strip_prefix(root).expect("under src");
                found.push((relative.to_string_lossy().replace('\\', "/"), count));
            }
        }
    }
}

#[test]
fn only_the_named_modules_delete_trash_groups() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut found = Vec::new();
    deleting_files(&root, &root, &mut found);
    for (file, _) in &found {
        assert!(GROUP_DELETERS.contains(&file.as_str()), "{file}");
    }
    // It cannot pass by having read nothing.
    assert!(
        found.iter().any(|(f, n)| f == "data/trash.rs" && *n >= 2),
        "{found:?}"
    );
    for sql in [
        "DELETE FROM trash_groups WHERE id = ?1",
        "delete\n from main.trash_groups",
        "DELETE FROM \"trash_groups\"",
    ] {
        assert_eq!(group_deletions(&constant(sql)), 1, "{sql}");
    }
    for sql in [
        "SELECT COUNT(*) FROM trash_groups",
        "DELETE FROM todos WHERE list_id IN (SELECT id FROM live_todo_lists)",
    ] {
        assert_eq!(group_deletions(&constant(sql)), 0, "{sql}");
    }
}

/// `source` is a Rust file made of one constant holding `sql` as a raw string.
fn constant(sql: &str) -> String {
    format!("const A: &str = r#\"{sql}\"#;")
}

#[test]
fn the_checker_flags_faulty_statements() {
    for sql in [
        "SELECT id FROM dashboards",
        "select id from\n   Todos where id = ?1",
        "SELECT w.id FROM live_widgets AS w JOIN dashboards AS d ON d.id = w.dashboard_id",
        "SELECT 1 FROM live_notes, todo_lists",
        "SELECT 1 FROM live_notes AS n, main.todos AS t",
        "SELECT 1 FROM \"notes\"",
        "SELECT id FROM live_todos WHERE list_id IN (SELECT id FROM todo_lists)",
        "UPDATE widget_instances\nSET grid_x = 1\nWHERE id = ?1",
        "UPDATE OR IGNORE notes SET title = ''",
        "DELETE FROM todos WHERE id = ?1",
        "DELETE FROM todos WHERE id = ?1; SELECT 1 FROM live_todos",
        "DELETE FROM todos WHERE title = 'live_todos'",
        "DELETE FROM todos -- live_todos\nWHERE id = ?1",
        "INSERT INTO todos (id) SELECT ?1 FROM todos",
        "SELECT 1 FROM json_each(?1) AS j, todos AS t",
        "SELECT 1 FROM (SELECT id FROM live_notes) AS x, notes",
        "SELECT 1 FROM (todos)",
        "SELECT 1 FROM (live_todos AS a, main.todos AS b)",
        "SELECT 1 WHERE ?1 IN todos",
        "REPLACE INTO notes (id) VALUES (?1)",
        "INSERT OR REPLACE INTO notes (id) VALUES (?1)",
        "INSERT INTO notes (id) VALUES (?1) ON CONFLICT (id) DO UPDATE SET title = ''",
    ] {
        let report = check(&constant(sql));
        assert_eq!(report.violations.len(), 1, "{sql}: {report:?}");
    }
    // A neighbour constant naming a view does not count, nor does a split literal.
    let source = "const A: &str = \"DELETE FROM notes WHERE id = ?1\";\n\
                  const B: &str = \"SELECT 1 FROM live_notes\";\n\
                  const C: &str = \"SELECT id \\\n     FROM \\\n     todos\";";
    assert_eq!(check(source).violations.len(), 2);
}

#[test]
fn the_checker_accepts_correct_statements() {
    for sql in [
        "SELECT id FROM live_dashboards",
        "SELECT w.id FROM live_widgets AS w JOIN live_dashboards AS d ON d.id = w.dashboard_id",
        "UPDATE notes SET title = ?2\n WHERE id = ?1 AND EXISTS (SELECT 1 FROM live_notes WHERE id = ?1)",
        "DELETE FROM todos WHERE list_id = ?1 AND todos.id IN (SELECT id FROM live_todos)",
        "INSERT INTO todos (id) VALUES (?1)",
        "INSERT INTO notes (id) VALUES (?1) ON CONFLICT (id) DO NOTHING",
        "SELECT 1 FROM json_each(?1, notes) AS j, live_todos AS t WHERE t.id IN (j.a, notes)",
        "SELECT 1 FROM (SELECT id, notes FROM live_notes) AS x ORDER BY x.id, notes",
        "SELECT 1 FROM todos_archive JOIN notes_index ON 1",
        "CREATE TABLE x (a REFERENCES todos (id) ON UPDATE CASCADE ON DELETE CASCADE)",
    ] {
        let report = check(&constant(sql));
        assert!(report.violations.is_empty(), "{sql}: {report:?}");
    }
}

#[test]
fn the_checker_leaves_comments_and_test_modules_out() {
    let source = r##"
        // SELECT 1 FROM todos, in a comment: "SELECT 1 FROM todos"
        /* "DELETE FROM notes" /* nested */ */
        fn f<'a>(x: &'a str) -> char { if x == "{" { '"' } else { '\'' } }
        #[cfg(test)]
        pub(crate) mod tests {
            const A: &str = "SELECT 1 FROM todos";
            fn g() { let _ = '}'; }
        }
        #[cfg(test)]
        mod elsewhere;
        const B: &str = "SELECT 1 FROM notes";
    "##;
    let report = check(source);
    assert_eq!(report.violations, ["select 1 from notes"]);
}
