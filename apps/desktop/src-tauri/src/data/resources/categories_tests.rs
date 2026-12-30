//! Category tree (spec resources CA-R1-1 to CA-R1-3).

use super::*;
use crate::backup::test_support::run;
use crate::data::tests::support::{uid, Fixture, T0};

const LATER: &str = "2026-02-02T00:00:00.000Z";

/// Nodes `(id, parent)` from pairs of names.
fn nodes(pairs: &[(&str, Option<&str>)]) -> Vec<(String, Option<String>)> {
    pairs
        .iter()
        .map(|(id, parent)| ((*id).to_owned(), parent.map(str::to_owned)))
        .collect()
}

/// a > b > c > d (depths 1 to 4), e > f, and g alone.
fn tree() -> Vec<(String, Option<String>)> {
    nodes(&[
        ("a", None),
        ("b", Some("a")),
        ("c", Some("b")),
        ("d", Some("c")),
        ("e", None),
        ("f", Some("e")),
        ("g", None),
    ])
}

fn refused(nodes: &[(String, Option<String>)], id: &str, parent: Option<&str>) -> bool {
    match placement_error(nodes, id, parent) {
        None => false,
        Some(field) => {
            assert_eq!(field, "parentId");
            true
        }
    }
}

// CA-R1-1.

#[test]
fn a_placement_is_accepted_up_to_depth_four() {
    let t = tree();
    assert!(!refused(&t, "new", None));
    assert!(!refused(&t, "g", None));
    assert!(!refused(&t, "new", Some("c")), "depth 4");
    assert!(refused(&t, "new", Some("d")), "depth 5");
    assert!(!refused(&t, "g", Some("c")));
}

#[test]
fn the_height_of_the_moved_subtree_counts() {
    let t = tree();
    // e has a height of 2: under b (depth 2) it reaches 4, under c (depth 3) it reaches 5.
    assert!(!refused(&t, "e", Some("b")));
    assert!(refused(&t, "e", Some("c")));
    assert!(!refused(&t, "a", None));
    assert!(refused(&t, "a", Some("g")));
}

#[test]
fn self_descendants_and_unknown_parents_are_refused() {
    let t = tree();
    assert!(refused(&t, "a", Some("a")));
    assert!(refused(&t, "a", Some("b")));
    assert!(refused(&t, "a", Some("d")));
    assert!(refused(&t, "new", Some("new")));
    assert!(refused(&t, "g", Some("nowhere")));
}

#[test]
fn a_stored_cycle_does_not_loop() {
    let t = nodes(&[("x", Some("y")), ("y", Some("x")), ("z", None)]);
    assert!(refused(&t, "new", Some("x")));
    assert!(refused(&t, "z", Some("y")));
    // Moving a member of the cycle to the root breaks it: the walk of its subtree ends.
    assert!(!refused(&t, "x", None));
    assert!(!refused(&t, "x", Some("z")));
    let own = nodes(&[("s", Some("s"))]);
    assert!(!refused(&own, "s", None));
    assert!(refused(&own, "new", Some("s")));
}

// Commands.

fn new_category(id: u32, parent: Option<u32>, name: &str) -> ResourceCategoryNewDto {
    ResourceCategoryNewDto {
        id: uid(id),
        parent_id: parent.map(uid),
        name: name.to_owned(),
    }
}

fn input(parent: Option<u32>, name: &str) -> ResourceCategoryInputDto {
    ResourceCategoryInputDto {
        parent_id: parent.map(uid),
        name: name.to_owned(),
    }
}

fn create(
    f: &Fixture,
    id: u32,
    parent: Option<u32>,
    name: &str,
) -> Result<ResourceCategoryDto, DataError> {
    run(create_category(&f.ctx, &new_category(id, parent, name)))
}

fn update(
    f: &Fixture,
    id: u32,
    parent: Option<u32>,
    name: &str,
) -> Result<ResourceCategoryDto, DataError> {
    run(update_category(&f.ctx, &uid(id), &input(parent, name)))
}

fn delete(f: &Fixture, id: u32) -> Result<bool, DataError> {
    run(delete_category(&f.ctx, &uid(id)))
}

fn list(f: &Fixture) -> Vec<ResourceCategoryDto> {
    run(list_categories(&f.ctx)).expect("list")
}

fn invalid(field: &str) -> DataError {
    DataError::invalid(field)
}

#[test]
fn create_update_and_list() {
    let f = Fixture::create();
    let root = create(&f, 1, None, "  Cuisine  ").expect("root");
    assert_eq!(root.name, "Cuisine");
    assert_eq!(root.parent_id, None);
    assert_eq!(
        (root.created_at.as_str(), root.updated_at.as_str()),
        (T0, T0)
    );
    let child = create(&f, 2, Some(1), "Desserts").expect("child");
    assert_eq!(child.parent_id, Some(uid(1)));
    f.at(LATER);
    let moved = update(&f, 2, None, "Boulangerie").expect("moved");
    assert_eq!(
        (moved.parent_id.clone(), moved.created_at.as_str()),
        (None, T0)
    );
    assert_eq!(moved.updated_at, LATER);
    assert_eq!(list(&f), vec![moved, root]);
}

#[test]
fn inputs_are_checked() {
    let f = Fixture::create();
    for name in ["", "   ", "a\u{202E}b", "a\0b", &"é".repeat(61)] {
        assert_eq!(create(&f, 1, None, name), Err(invalid("name")), "{name:?}");
    }
    assert_eq!(
        run(create_category(
            &f.ctx,
            &ResourceCategoryNewDto {
                id: "nope".into(),
                parent_id: None,
                name: "A".into()
            }
        )),
        Err(invalid("id"))
    );
    assert_eq!(create(&f, 1, Some(9), "A"), Err(invalid("parentId")));
    assert_eq!(create(&f, 1, Some(1), "A"), Err(invalid("parentId")));
    assert!(list(&f).is_empty());
    create(&f, 1, None, &"\u{1F600}".repeat(60)).expect("60 code points");
    assert_eq!(create(&f, 1, None, "B"), Err(DataError::Conflict));
    assert_eq!(update(&f, 1, None, ""), Err(invalid("name")));
    assert_eq!(update(&f, 9, None, "B"), Err(DataError::NotFound));
}

#[test]
fn moves_are_checked_against_the_stored_tree() {
    let f = Fixture::create();
    create(&f, 1, None, "a").expect("1");
    create(&f, 2, Some(1), "b").expect("2");
    create(&f, 3, Some(2), "c").expect("3");
    create(&f, 4, Some(3), "d").expect("4");
    assert_eq!(create(&f, 5, Some(4), "e"), Err(invalid("parentId")));
    create(&f, 6, None, "f").expect("6");
    create(&f, 7, Some(6), "g").expect("7");
    assert_eq!(update(&f, 6, Some(3), "f"), Err(invalid("parentId")));
    assert_eq!(update(&f, 1, Some(4), "a"), Err(invalid("parentId")));
    assert_eq!(update(&f, 1, Some(1), "a"), Err(invalid("parentId")));
    update(&f, 6, Some(2), "f").expect("height 2 under depth 2");
}

#[test]
fn a_forged_cycle_is_listed_and_can_be_broken() {
    let f = Fixture::create();
    create(&f, 1, None, "a").expect("1");
    create(&f, 2, Some(1), "b").expect("2");
    f.exec(&format!(
        "UPDATE resource_categories SET parent_id = '{}' WHERE id = '{}'",
        uid(2),
        uid(1)
    ));
    assert_eq!(list(&f).len(), 2);
    assert_eq!(create(&f, 3, Some(1), "c"), Err(invalid("parentId")));
    assert_eq!(delete(&f, 1), Err(DataError::Conflict));
    update(&f, 1, None, "a").expect("break");
    create(&f, 3, Some(2), "c").expect("tree again");
}

// CA-R1-2.

#[test]
fn names_are_unique_among_siblings_and_among_roots_without_case() {
    let f = Fixture::create();
    create(&f, 1, None, "Été").expect("root");
    assert_eq!(create(&f, 2, None, "été"), Err(DataError::Conflict));
    create(&f, 2, None, "Ete").expect("accents differ");
    create(&f, 3, Some(1), "été").expect("other parent");
    assert_eq!(create(&f, 4, Some(1), "ÉTÉ"), Err(DataError::Conflict));
    create(&f, 4, Some(2), "été").expect("other parent");
    assert_eq!(update(&f, 4, Some(1), "été"), Err(DataError::Conflict));
    assert_eq!(update(&f, 4, None, "ete"), Err(DataError::Conflict));
    assert_eq!(update(&f, 2, None, "ÉTÉ"), Err(DataError::Conflict));
}

#[test]
fn a_category_can_change_the_case_of_its_own_name() {
    let f = Fixture::create();
    create(&f, 1, None, "été").expect("root");
    create(&f, 2, Some(1), "abc").expect("child");
    assert_eq!(update(&f, 1, None, "Été").expect("root").name, "Été");
    assert_eq!(update(&f, 2, Some(1), "ABC").expect("child").name, "ABC");
}

fn article(f: &Fixture, id: u32, category: u32) {
    f.exec(&format!(
        "INSERT INTO resource_articles (id, category_id, title, created_at, updated_at, body)
         VALUES ('{}', '{}', 't', '{T0}', '{T0}', '')",
        uid(id),
        uid(category)
    ));
}

fn articles_in(f: &Fixture, category: Option<u32>) -> i64 {
    let filter = category.map_or("IS NULL".to_owned(), |c| format!("= '{}'", uid(c)));
    f.scalar(&format!(
        "SELECT count(*) FROM resource_articles WHERE category_id {filter} AND updated_at = '{T0}'"
    ))
}

#[test]
fn deletion_is_refused_with_children_and_moves_the_articles_up() {
    let f = Fixture::create();
    create(&f, 1, None, "a").expect("1");
    create(&f, 2, Some(1), "b").expect("2");
    article(&f, 10, 2);
    article(&f, 11, 1);
    f.at(LATER);
    assert_eq!(delete(&f, 1), Err(DataError::Conflict));
    assert_eq!(list(&f).len(), 2);
    assert_eq!(articles_in(&f, Some(1)), 1);

    assert_eq!(delete(&f, 2), Ok(true));
    assert_eq!(articles_in(&f, Some(1)), 2);
    assert_eq!(delete(&f, 1), Ok(true));
    assert_eq!(articles_in(&f, None), 2);
    assert_eq!(delete(&f, 1), Ok(false));
    assert!(list(&f).is_empty());
}

// CA-R1-3.

#[test]
fn the_two_hundred_and_first_category_is_refused() {
    let f = Fixture::create();
    f.exec(&format!(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 199)
         INSERT INTO resource_categories (id, parent_id, name, name_key, created_at, updated_at)
         SELECT printf('00000000-0000-4000-8000-%012x', i), NULL, 'c' || i, 'c' || i,
                '{T0}', '{T0}' FROM n"
    ));
    create(&f, 200, None, "last").expect("200th");
    assert_eq!(create(&f, 201, None, "over"), Err(DataError::LimitReached));
    assert_eq!(create(&f, 200, None, "again"), Err(DataError::Conflict));
    update(&f, 200, None, "renamed").expect("update at the limit");
    assert_eq!(list(&f).len(), 200);
}

#[test]
fn writes_are_refused_while_a_restoration_is_pending_but_not_the_read() {
    let f = Fixture::create();
    create(&f, 1, None, "a").expect("1");
    let mut offline = f.without_disk();
    offline.writes_allowed = false;
    for ctx in [f.read_only(), offline] {
        assert_eq!(
            run(create_category(&ctx, &new_category(2, None, "b"))),
            Err(DataError::Unavailable)
        );
        assert_eq!(
            run(update_category(&ctx, &uid(1), &input(None, "b"))),
            Err(DataError::Unavailable)
        );
        assert_eq!(
            run(delete_category(&ctx, &uid(1))),
            Err(DataError::Unavailable)
        );
    }
    let read = run(list_categories(&f.read_only())).expect("read");
    assert_eq!(read.len(), 1);
    assert_eq!(read[0].name, "a");
}

/// P-D6: the pins of the deleted category go, the other pins of the moved article stay.
#[test]
fn deleting_a_category_removes_its_pins_only() {
    let f = Fixture::create();
    f.exec(&format!(
        "INSERT INTO resource_categories (id, parent_id, name, name_key, created_at, updated_at)
           VALUES ('{p}', NULL, 'p', 'p', '{T0}', '{T0}'), ('{c}', '{p}', 'c', 'c', '{T0}', '{T0}');
         INSERT INTO resource_articles (id, category_id, title, created_at, updated_at, body)
           VALUES ('{a}', '{c}', 't', '{T0}', '{T0}', '');
         INSERT INTO resource_pins (article_id, view, category_id, created_at)
           VALUES ('{a}', 'all', NULL, '{T0}'), ('{a}', '{p}', '{p}', '{T0}'),
                  ('{a}', '{c}', '{c}', '{T0}');",
        p = uid(1),
        c = uid(2),
        a = uid(3)
    ));
    assert!(run(delete_category(&f.ctx, &uid(2))).expect("delete"));
    assert_eq!(f.scalar("SELECT count(*) FROM resource_pins"), 2);
    assert_eq!(
        f.scalar(&format!(
            "SELECT count(*) FROM resource_pins WHERE view IN ('all', '{}')",
            uid(1)
        )),
        2
    );
}
