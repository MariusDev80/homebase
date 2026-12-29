//! Goal commands (spec goals-widget §4, CA-G1-2 to CA-G1-6): the `CHECK`s of V11, the tolerant
//! read, the rules of each function (cases GL1 to GL4, GL8, GL13), the DTO.

use super::support::{forge_wrong_type_goal, forged_goal_cases, goal_insert_sql, uid, Fixture, T0};
use crate::backup::test_support::run;
use crate::data::error::DataError;
use crate::data::goals::{
    add_progress, create_goal, delete_goal, list_goals, set_archived, update_goal, GoalDto,
    GoalInputDto, GoalNewDto, COUNT_INVALID_SQL, GOAL_SANE_SQL,
};
use crate::data::DataCtx;
use serde_json::json;

const MAX: i64 = 1_000_000_000_000;
const ZERO_ID: &str = "00000000-0000-0000-0000-000000000000";

fn new_goal(id: &str, current: i64, target: i64) -> GoalNewDto {
    GoalNewDto {
        id: id.to_owned(),
        title: "Farming 30".to_owned(),
        tag: Some("SkyBlock".to_owned()),
        unit: Some("niveaux".to_owned()),
        current_value: current,
        target_value: target,
        due_on: Some("2026-06-30".to_owned()),
    }
}

fn input(current: i64, target: i64) -> GoalInputDto {
    GoalInputDto {
        title: "Farming 30".to_owned(),
        tag: None,
        unit: None,
        current_value: current,
        target_value: target,
        due_on: None,
    }
}

fn create(f: &Fixture, n: u32, current: i64, target: i64) -> GoalDto {
    run(create_goal(&f.ctx, &new_goal(&uid(n), current, target))).expect("goal")
}

fn list(f: &Fixture) -> Vec<GoalDto> {
    run(list_goals(&f.ctx)).expect("list")
}

fn invalid(field: &str) -> DataError {
    DataError::invalid(field)
}

/// The statement of a forged case, with the `CHECK`s on again.
fn checked(sql: &str) -> String {
    sql.replace("PRAGMA ignore_check_constraints = ON; ", "")
}

/// Rows outside `GOAL_SANE_SQL` (`COUNT_INVALID_SQL`, also the query of step 5b) or inside it.
fn sane_count(f: &Fixture, negated: bool) -> i64 {
    let invalid = f.scalar(COUNT_INVALID_SQL);
    if negated {
        invalid
    } else {
        f.scalar("SELECT count(*) FROM goals") - invalid
    }
}

// CA-G1-2: the CHECKs refuse every forged row.

#[test]
fn every_check_of_v11_refuses_its_forged_row() {
    let cases = forged_goal_cases();
    assert!(cases.len() >= 30);
    for (what, sql) in cases {
        let f = Fixture::create();
        assert!(
            f.exec_fails(&checked(&sql)),
            "{what} accepted by the CHECKs"
        );
    }
}

#[test]
fn the_all_zero_id_and_a_healthy_row_are_accepted() {
    let f = Fixture::create();
    f.exec(&checked(&goal_insert_sql(&[(
        "id",
        &format!("'{ZERO_ID}'"),
    )])));
    f.exec(&checked(&goal_insert_sql(&[
        ("id", "'00000000-0000-4000-8000-000000000002'"),
        ("current_value", "30"),
        ("completed_at", "'2026-01-02T00:00:00.000Z'"),
    ])));
    assert_eq!(f.scalar("SELECT count(*) FROM goals"), 2);
    assert_eq!(sane_count(&f, true), 0);
}

// CA-G1-3: tolerant read.

#[test]
fn list_skips_each_forged_row_and_keeps_the_healthy_ones() {
    for (what, sql) in forged_goal_cases() {
        let f = Fixture::create();
        f.exec(&checked(&goal_insert_sql(&[(
            "id",
            &format!("'{ZERO_ID}'"),
        )])));
        f.exec(&checked(&goal_insert_sql(&[(
            "id",
            "'00000000-0000-4000-8000-000000000002'",
        )])));
        f.exec_unchecked(&sql);
        assert_eq!(f.scalar("SELECT count(*) FROM goals"), 3, "{what}");
        let ids: Vec<String> = list(&f).into_iter().map(|g| g.id).collect();
        assert_eq!(
            ids,
            [ZERO_ID, "00000000-0000-4000-8000-000000000002"],
            "{what}"
        );
        assert_eq!(sane_count(&f, false), 2, "{what}");
        assert_eq!(sane_count(&f, true), 1, "{what}: counted as skipped");
    }
}

/// S4: a row of the wrong storage type, forged through `writable_schema`.
#[test]
fn list_skips_a_row_of_the_wrong_type() {
    let f = Fixture::create();
    f.exec(&checked(&goal_insert_sql(&[(
        "id",
        "'00000000-0000-4000-8000-000000000002'",
    )])));
    forge_wrong_type_goal(&f.ctx.db);
    assert_eq!(f.scalar("SELECT count(*) FROM goals"), 2);
    assert_eq!(f.text("SELECT typeof(current_value) FROM goals WHERE id = '00000000-0000-4000-8000-000000000001'"), "text");
    let ids: Vec<String> = list(&f).into_iter().map(|g| g.id).collect();
    assert_eq!(ids, ["00000000-0000-4000-8000-000000000002"]);
    assert_eq!(sane_count(&f, true), 1);
    // The schema is the original one again: STRICT is back.
    assert!(f
        .text("SELECT sql FROM sqlite_schema WHERE name = 'goals'")
        .ends_with(") STRICT"));
}

// CA-G1-5: the functions.

#[test]
fn create_stores_a_trimmed_goal_and_reads_it_back() {
    let f = Fixture::create();
    f.at("2026-03-04T05:06:07.890Z");
    let dto = run(create_goal(
        &f.ctx,
        &GoalNewDto {
            id: uid(1),
            title: "  Farming 30\u{00A0}".to_owned(),
            tag: Some(" SkyBlock ".to_owned()),
            unit: Some("niveaux\u{FEFF}".to_owned()),
            current_value: 23,
            target_value: 30,
            due_on: Some("2026-06-30".to_owned()),
        },
    ))
    .expect("goal");
    assert_eq!(
        dto,
        GoalDto {
            id: uid(1),
            title: "Farming 30".to_owned(),
            tag: Some("SkyBlock".to_owned()),
            unit: Some("niveaux".to_owned()),
            current_value: 23,
            target_value: 30,
            due_on: Some("2026-06-30".to_owned()),
            completed_at: None,
            archived_at: None,
            created_at: "2026-03-04T05:06:07.890Z".to_owned(),
            updated_at: "2026-03-04T05:06:07.890Z".to_owned(),
        }
    );
    let bare = run(create_goal(
        &f.ctx,
        &GoalNewDto {
            tag: None,
            unit: None,
            due_on: None,
            ..new_goal(&uid(2), 0, 1)
        },
    ))
    .expect("bare");
    assert_eq!((bare.tag, bare.unit, bare.due_on), (None, None, None));
}

#[test]
fn a_goal_created_already_reached_is_completed() {
    let f = Fixture::create();
    f.at("2026-03-04T05:06:07.890Z");
    let reached = create(&f, 1, 30, 30);
    assert_eq!(
        reached.completed_at.as_deref(),
        Some("2026-03-04T05:06:07.890Z")
    );
    let beyond = create(&f, 2, 32, 30);
    assert!(beyond.completed_at.is_some());
    assert_eq!(create(&f, 3, 29, 30).completed_at, None);
}

#[test]
fn list_is_ordered_by_creation_then_id() {
    let f = Fixture::create();
    f.at("2026-01-01T00:00:02.000Z");
    create(&f, 3, 0, 1);
    f.at("2026-01-01T00:00:01.000Z");
    create(&f, 2, 0, 1);
    create(&f, 1, 0, 1);
    let ids: Vec<String> = list(&f).into_iter().map(|g| g.id).collect();
    assert_eq!(ids, [uid(1), uid(2), uid(3)]);
}

/// GL1 and GL2.
#[test]
fn reaching_and_leaving_the_target_sets_and_clears_completion() {
    let f = Fixture::create();
    create(&f, 1, 23, 30);
    f.at("2026-02-01T00:00:00.000Z");
    for step in 1..=6 {
        let dto = run(add_progress(&f.ctx, &uid(1), 1)).expect("step");
        assert_eq!(dto.current_value, 23 + step);
        assert_eq!(dto.completed_at, None);
    }
    f.at("2026-02-02T00:00:00.000Z");
    let done = run(add_progress(&f.ctx, &uid(1), 1)).expect("last step");
    assert_eq!(done.current_value, 30);
    assert_eq!(
        done.completed_at.as_deref(),
        Some("2026-02-02T00:00:00.000Z")
    );
    assert_eq!(done.updated_at, "2026-02-02T00:00:00.000Z");
    f.at("2026-02-03T00:00:00.000Z");
    let beyond = run(add_progress(&f.ctx, &uid(1), 2)).expect("beyond");
    assert_eq!(beyond.current_value, 32);
    assert_eq!(
        beyond.completed_at.as_deref(),
        Some("2026-02-02T00:00:00.000Z"),
        "the first completion is kept"
    );
    let reopened = run(add_progress(&f.ctx, &uid(1), -3)).expect("back");
    assert_eq!(reopened.current_value, 29);
    assert_eq!(reopened.completed_at, None);
    // Raising the target of a reached goal reopens it too.
    let done = run(add_progress(&f.ctx, &uid(1), 1)).expect("again");
    assert!(done.completed_at.is_some());
    let raised = run(update_goal(&f.ctx, &uid(1), &input(30, 40))).expect("raise");
    assert_eq!(raised.completed_at, None);
}

/// GL3.
#[test]
fn editing_a_reached_goal_keeps_its_completion_date() {
    let f = Fixture::create();
    f.at("2026-02-02T00:00:00.000Z");
    create(&f, 1, 30, 30);
    f.at("2026-02-09T00:00:00.000Z");
    let dto = run(update_goal(
        &f.ctx,
        &uid(1),
        &GoalInputDto {
            title: "Renamed".to_owned(),
            ..input(30, 30)
        },
    ))
    .expect("update");
    assert_eq!(dto.title, "Renamed");
    assert_eq!(
        dto.completed_at.as_deref(),
        Some("2026-02-02T00:00:00.000Z")
    );
    assert_eq!(dto.updated_at, "2026-02-09T00:00:00.000Z");
    assert_eq!(dto.created_at, "2026-02-02T00:00:00.000Z");
    // A goal that reaches its target through an update is completed now.
    create(&f, 2, 1, 30);
    let reached = run(update_goal(&f.ctx, &uid(2), &input(30, 30))).expect("reached");
    assert_eq!(
        reached.completed_at.as_deref(),
        Some("2026-02-09T00:00:00.000Z")
    );
}

#[test]
fn update_replaces_every_field_and_clears_the_optional_ones() {
    let f = Fixture::create();
    create(&f, 1, 5, 30);
    let dto = run(update_goal(&f.ctx, &uid(1), &input(7, 31))).expect("update");
    assert_eq!(
        (
            dto.tag,
            dto.unit,
            dto.due_on,
            dto.current_value,
            dto.target_value
        ),
        (None, None, None, 7, 31)
    );
    assert_eq!(
        run(update_goal(&f.ctx, &uid(99), &input(1, 2))),
        Err(DataError::NotFound)
    );
}

/// GL4 and the bounds of `delta`.
#[test]
fn progress_is_clamped_and_a_bound_writes_nothing() {
    let f = Fixture::create();
    create(&f, 1, 0, 30);
    f.at("2026-02-01T00:00:00.000Z");
    let at_zero = run(add_progress(&f.ctx, &uid(1), -1)).expect("floor");
    assert_eq!(at_zero.current_value, 0);
    assert_eq!(at_zero.updated_at, T0, "nothing written at the floor");
    let big = run(add_progress(&f.ctx, &uid(1), MAX)).expect("max");
    assert_eq!(big.current_value, MAX);
    assert!(big.completed_at.is_some());
    f.at("2026-02-02T00:00:00.000Z");
    let capped = run(add_progress(&f.ctx, &uid(1), 1)).expect("cap");
    assert_eq!(capped, big, "nothing written at the ceiling");
    let back = run(add_progress(&f.ctx, &uid(1), -MAX)).expect("min");
    assert_eq!(back.current_value, 0);
    assert_eq!(back.completed_at, None);
    // A step larger than the room left is clamped, not refused.
    run(update_goal(&f.ctx, &uid(1), &input(MAX - 1, MAX))).expect("near the ceiling");
    let clamped = run(add_progress(&f.ctx, &uid(1), 5)).expect("clamped");
    assert_eq!(clamped.current_value, MAX);
    assert_eq!(
        run(add_progress(&f.ctx, &uid(99), 1)),
        Err(DataError::NotFound)
    );
}

#[test]
fn a_forged_delta_is_refused_before_the_disk_without_panicking() {
    let f = Fixture::create();
    let offline = f.without_disk();
    for delta in [0, i64::MIN, i64::MAX, MAX + 1, -MAX - 1] {
        assert_eq!(
            run(add_progress(&offline, &uid(1), delta)),
            Err(invalid("delta")),
            "{delta}"
        );
    }
    // The bounds themselves pass the check (and reach the disk: `Unavailable` here).
    for delta in [MAX, -MAX, 1, -1] {
        assert_eq!(
            run(add_progress(&offline, &uid(1), delta)),
            Err(DataError::Unavailable)
        );
    }
}

#[test]
fn archiving_keeps_the_first_date_and_restoring_clears_it() {
    let f = Fixture::create();
    create(&f, 1, 5, 30);
    f.at("2026-02-01T00:00:00.000Z");
    let archived = run(set_archived(&f.ctx, &uid(1), true)).expect("archive");
    assert_eq!(
        archived.archived_at.as_deref(),
        Some("2026-02-01T00:00:00.000Z")
    );
    f.at("2026-02-02T00:00:00.000Z");
    let again = run(set_archived(&f.ctx, &uid(1), true)).expect("again");
    assert_eq!(again.archived_at, archived.archived_at);
    assert_eq!(again.updated_at, "2026-02-02T00:00:00.000Z");
    let restored = run(set_archived(&f.ctx, &uid(1), false)).expect("restore");
    assert_eq!(restored.archived_at, None);
    assert_eq!(
        run(set_archived(&f.ctx, &uid(99), true)),
        Err(DataError::NotFound)
    );
}

#[test]
fn delete_reports_whether_a_goal_was_removed() {
    let f = Fixture::create();
    create(&f, 1, 5, 30);
    assert_eq!(run(delete_goal(&f.ctx, &uid(1))), Ok(true));
    assert_eq!(run(delete_goal(&f.ctx, &uid(1))), Ok(false));
    assert!(list(&f).is_empty());
}

/// GL8: the 201st goal is refused, an id already taken is a `Conflict` first.
#[test]
fn the_201st_goal_is_refused_and_a_conflict_comes_before_the_limit() {
    let f = Fixture::create();
    f.exec(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200)
         INSERT INTO goals (id, title, current_value, target_value, created_at, updated_at)
         SELECT printf('00000000-0000-4000-8000-%012x', i), 'g', 0, 1,
                '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM n",
    );
    assert_eq!(f.scalar("SELECT count(*) FROM goals"), 200);
    assert_eq!(
        run(create_goal(&f.ctx, &new_goal(&uid(201), 0, 1))),
        Err(DataError::LimitReached)
    );
    assert_eq!(f.scalar("SELECT count(*) FROM goals"), 200);
    assert_eq!(
        run(create_goal(&f.ctx, &new_goal(&uid(1), 0, 1))),
        Err(DataError::Conflict)
    );
    // Archived goals count; deleting one makes room.
    run(set_archived(&f.ctx, &uid(2), true)).expect("archive");
    assert_eq!(
        run(create_goal(&f.ctx, &new_goal(&uid(201), 0, 1))),
        Err(DataError::LimitReached)
    );
    assert_eq!(run(delete_goal(&f.ctx, &uid(2))), Ok(true));
    run(create_goal(&f.ctx, &new_goal(&uid(201), 0, 1))).expect("room");
}

#[test]
fn a_duplicate_id_is_a_conflict() {
    let f = Fixture::create();
    create(&f, 1, 0, 1);
    assert_eq!(
        run(create_goal(&f.ctx, &new_goal(&uid(1), 0, 1))),
        Err(DataError::Conflict)
    );
}

/// GL13.
#[test]
fn every_write_is_refused_while_a_restoration_is_staged_but_the_read_is_not() {
    let f = Fixture::create();
    create(&f, 1, 5, 30);
    let ro: DataCtx = f.read_only();
    let refused = Err(DataError::Unavailable);
    assert_eq!(run(create_goal(&ro, &new_goal(&uid(2), 0, 1))), refused);
    assert_eq!(run(update_goal(&ro, &uid(1), &input(1, 2))), refused);
    assert_eq!(run(add_progress(&ro, &uid(1), 1)), refused);
    assert_eq!(run(set_archived(&ro, &uid(1), true)), refused);
    assert_eq!(run(delete_goal(&ro, &uid(1))), Err(DataError::Unavailable));
    assert_eq!(run(list_goals(&ro)).expect("read").len(), 1);
    assert_eq!(f.scalar("SELECT current_value FROM goals"), 5);
}

#[test]
fn inputs_are_validated_in_order_before_the_disk() {
    let f = Fixture::create();
    let offline = f.without_disk();
    let create_with = |change: &dyn Fn(&mut GoalNewDto)| {
        let mut dto = new_goal(&uid(1), 1, 2);
        change(&mut dto);
        run(create_goal(&offline, &dto))
    };
    assert_eq!(
        create_with(&|d| d.id = "ABC".to_owned()),
        Err(invalid("id"))
    );
    assert_eq!(
        create_with(&|d| d.title = " \u{00A0}".to_owned()),
        Err(invalid("title"))
    );
    assert_eq!(
        create_with(&|d| d.title = "a".repeat(201)),
        Err(invalid("title"))
    );
    assert_eq!(
        create_with(&|d| d.title = "a\u{202E}b".to_owned()),
        Err(invalid("title"))
    );
    assert_eq!(
        create_with(&|d| d.tag = Some("  ".to_owned())),
        Err(invalid("tag"))
    );
    assert_eq!(
        create_with(&|d| d.tag = Some("a".repeat(33))),
        Err(invalid("tag"))
    );
    assert_eq!(
        create_with(&|d| d.unit = Some(String::new())),
        Err(invalid("unit"))
    );
    assert_eq!(
        create_with(&|d| d.unit = Some("a".repeat(25))),
        Err(invalid("unit"))
    );
    assert_eq!(
        create_with(&|d| d.current_value = -1),
        Err(invalid("currentValue"))
    );
    assert_eq!(
        create_with(&|d| d.current_value = MAX + 1),
        Err(invalid("currentValue"))
    );
    assert_eq!(
        create_with(&|d| d.target_value = 0),
        Err(invalid("targetValue"))
    );
    assert_eq!(
        create_with(&|d| d.target_value = MAX + 1),
        Err(invalid("targetValue"))
    );
    for due in [
        "2026-02-30",
        "2026-6-30",
        "1899-12-31",
        "2200-01-01",
        "x",
        "",
    ] {
        assert_eq!(
            create_with(&|d| d.due_on = Some(due.to_owned())),
            Err(invalid("dueOn")),
            "{due:?}"
        );
    }
    // Valid, so the failure is the missing disk.
    assert_eq!(create_with(&|_| {}), Err(DataError::Unavailable));
    // Bounds accepted: 200 / 32 / 24 characters, 0 and 10^12.
    assert_eq!(
        create_with(&|d| {
            d.title = "é".repeat(200);
            d.tag = Some("é".repeat(32));
            d.unit = Some("é".repeat(24));
            d.current_value = MAX;
            d.target_value = MAX;
        }),
        Err(DataError::Unavailable)
    );
    // Update: same rules, in the same order.
    let bad = GoalInputDto {
        title: String::new(),
        ..input(1, 2)
    };
    assert_eq!(
        run(update_goal(&offline, &uid(1), &bad)),
        Err(invalid("title"))
    );
}

#[test]
fn stored_texts_count_code_points_not_utf16_units() {
    let f = Fixture::create();
    // 200 astral characters: 400 UTF-16 units, 200 code points, 800 bytes.
    let title = "\u{1F600}".repeat(200);
    let dto = run(create_goal(
        &f.ctx,
        &GoalNewDto {
            title: title.clone(),
            ..new_goal(&uid(1), 0, 1)
        },
    ))
    .expect("200 code points");
    assert_eq!(dto.title, title);
    assert_eq!(
        run(create_goal(
            &f.ctx,
            &GoalNewDto {
                title: "\u{1F600}".repeat(201),
                ..new_goal(&uid(2), 0, 1)
            }
        )),
        Err(invalid("title"))
    );
}

#[test]
fn a_missing_database_is_unavailable() {
    let f = Fixture::create();
    assert_eq!(
        run(list_goals(&f.without_disk())),
        Err(DataError::Unavailable)
    );
}

// CA-G1-6: DTO.

#[test]
fn the_new_dto_reads_camel_case_and_refuses_unknown_or_missing_keys() {
    let full = json!({
        "id": uid(1), "title": "T", "tag": null, "unit": "u",
        "currentValue": 1, "targetValue": 2, "dueOn": "2026-06-30"
    });
    let dto: GoalNewDto = serde_json::from_value(full.clone()).expect("full");
    assert_eq!(
        (
            dto.tag,
            dto.unit.as_deref(),
            dto.current_value,
            dto.target_value
        ),
        (None, Some("u"), 1, 2)
    );
    let mut extra = full.clone();
    extra["completedAt"] = json!(null);
    assert!(serde_json::from_value::<GoalNewDto>(extra).is_err());
    for key in [
        "tag",
        "unit",
        "dueOn",
        "title",
        "id",
        "currentValue",
        "targetValue",
    ] {
        let mut missing = full.clone();
        missing.as_object_mut().expect("object").remove(key);
        assert!(
            serde_json::from_value::<GoalNewDto>(missing).is_err(),
            "{key} may not be absent"
        );
    }
    let mut float = full.clone();
    float["currentValue"] = json!(1.5);
    assert!(serde_json::from_value::<GoalNewDto>(float).is_err());
    let mut text = full;
    text["targetValue"] = json!("2");
    assert!(serde_json::from_value::<GoalNewDto>(text).is_err());
}

#[test]
fn the_input_dto_has_the_same_rules_without_an_id() {
    let full = json!({
        "title": "T", "tag": null, "unit": null,
        "currentValue": 1, "targetValue": 2, "dueOn": null
    });
    serde_json::from_value::<GoalInputDto>(full.clone()).expect("full");
    let mut with_id = full.clone();
    with_id["id"] = json!(uid(1));
    assert!(serde_json::from_value::<GoalInputDto>(with_id).is_err());
    for key in ["tag", "unit", "dueOn"] {
        let mut missing = full.clone();
        missing.as_object_mut().expect("object").remove(key);
        assert!(
            serde_json::from_value::<GoalInputDto>(missing).is_err(),
            "{key}"
        );
    }
    let mut float = full;
    float["currentValue"] = json!(1.5);
    assert!(serde_json::from_value::<GoalInputDto>(float).is_err());
}

#[test]
fn the_goal_dto_serializes_in_camel_case() {
    let f = Fixture::create();
    let dto = create(&f, 1, 30, 30);
    let value = serde_json::to_value(&dto).expect("json");
    let mut keys: Vec<&str> = value
        .as_object()
        .expect("object")
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        [
            "archivedAt",
            "completedAt",
            "createdAt",
            "currentValue",
            "dueOn",
            "id",
            "tag",
            "targetValue",
            "title",
            "unit",
            "updatedAt"
        ]
    );
    assert_eq!(value["currentValue"], json!(30));
    assert_eq!(value["archivedAt"], json!(null));
}

/// Texts that are not valid UTF-8 pass the CHECKs (`length`, `trim` and `instr` do not decode):
/// such a row is skipped and counted, the rest of the list is returned.
#[test]
fn list_skips_rows_with_invalid_utf8_and_returns_the_others() {
    for column in ["title", "tag", "unit"] {
        let f = Fixture::create();
        f.exec(&checked(&goal_insert_sql(&[(
            "id",
            "'00000000-0000-4000-8000-000000000002'",
        )])));
        f.exec(&checked(&goal_insert_sql(&[
            ("id", "'00000000-0000-4000-8000-000000000003'"),
            (column, "CAST(X'C3' AS TEXT)"),
        ])));
        f.exec(&checked(&goal_insert_sql(&[(
            "id",
            "'00000000-0000-4000-8000-000000000004'",
        )])));
        assert_eq!(f.scalar("SELECT count(*) FROM goals"), 3, "{column}");
        let ids: Vec<String> = list(&f).into_iter().map(|g| g.id).collect();
        assert_eq!(
            ids,
            [
                "00000000-0000-4000-8000-000000000002",
                "00000000-0000-4000-8000-000000000004"
            ],
            "{column}"
        );
    }
}

/// Every `CHECK (..)` of V11 appears, whitespace aside, in `GOAL_SANE_SQL`.
#[test]
fn every_check_of_v11_is_in_the_sane_condition() {
    let strip = |s: &str| s.split_whitespace().collect::<String>();
    let sql: String = include_str!("../../../migrations/V11__goals.sql")
        .lines()
        .filter(|l| !l.trim_start().starts_with("--"))
        .collect::<Vec<_>>()
        .join("\n");
    let sane = strip(GOAL_SANE_SQL);
    let mut checks = Vec::new();
    let mut rest = sql.as_str();
    while let Some(at) = rest.find("CHECK (") {
        let body = &rest[at + "CHECK (".len()..];
        let (mut depth, mut quoted, mut end) = (1, false, None);
        for (i, c) in body.char_indices() {
            match c {
                '\'' => quoted = !quoted,
                '(' if !quoted => depth += 1,
                ')' if !quoted => {
                    depth -= 1;
                    if depth == 0 {
                        end = Some(i);
                        break;
                    }
                }
                _ => {}
            }
        }
        let end = end.expect("balanced CHECK");
        checks.push(strip(&body[..end]));
        rest = &body[end..];
    }
    // 11 column CHECKs and the table CHECK.
    assert_eq!(checks.len(), 12);
    for check in checks {
        assert!(sane.contains(&check), "missing from GOAL_SANE_SQL: {check}");
    }
}

/// Two faults at once: the first of the order of §4.2 is reported.
#[test]
fn the_first_fault_in_the_order_of_the_spec_is_reported() {
    let f = Fixture::create();
    let offline = f.without_disk();
    let both = |change: &dyn Fn(&mut GoalNewDto)| {
        let mut dto = new_goal(&uid(1), 1, 2);
        change(&mut dto);
        run(create_goal(&offline, &dto))
    };
    assert_eq!(
        both(&|d| {
            d.id = "ABC".to_owned();
            d.title = String::new();
        }),
        Err(invalid("id"))
    );
    assert_eq!(
        both(&|d| {
            d.title = String::new();
            d.tag = Some(String::new());
        }),
        Err(invalid("title"))
    );
    assert_eq!(
        both(&|d| {
            d.tag = Some(String::new());
            d.unit = Some(String::new());
        }),
        Err(invalid("tag"))
    );
    assert_eq!(
        both(&|d| {
            d.current_value = -1;
            d.due_on = Some("x".to_owned());
        }),
        Err(invalid("currentValue"))
    );
    assert_eq!(
        both(&|d| {
            d.target_value = 0;
            d.due_on = Some("x".to_owned());
        }),
        Err(invalid("targetValue"))
    );
}
