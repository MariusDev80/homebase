//! Article commands (spec resources §2.5, CA-R2-1 to CA-R2-5). Categories and images are
//! inserted by raw SQL: their commands belong to other modules.

use super::*;
use crate::backup::test_support::run;
use crate::data::tests::support::{uid, Fixture, T0};

const T1: &str = "2026-01-02T00:00:00.000Z";
const T2: &str = "2026-01-03T00:00:00.000Z";

fn new_article(n: u32, title: &str) -> ResourceArticleNewDto {
    ResourceArticleNewDto {
        id: uid(n),
        title: title.to_owned(),
        category_id: None,
    }
}

fn input(title: &str, body: &str, tags: &[&str]) -> ResourceArticleInputDto {
    ResourceArticleInputDto {
        title: title.to_owned(),
        body: body.to_owned(),
        category_id: None,
        tags: tags.iter().map(|t| (*t).to_owned()).collect(),
    }
}

fn create(f: &Fixture, n: u32) -> ResourceArticleSummaryDto {
    run(create_article(&f.ctx, &new_article(n, "Titre"))).expect("article")
}

fn update(
    f: &Fixture,
    n: u32,
    input: &ResourceArticleInputDto,
) -> Result<ResourceArticleSummaryDto, DataError> {
    run(update_article(&f.ctx, &uid(n), input))
}

fn tag_with(f: &Fixture, n: u32, tags: &[&str]) -> Vec<String> {
    update(f, n, &input("Titre", "", tags))
        .expect("update")
        .tags
}

fn get(f: &Fixture, n: u32) -> ResourceArticleDto {
    run(get_article(&f.ctx, &uid(n))).expect("get")
}

fn list(f: &Fixture) -> Vec<ResourceArticleSummaryDto> {
    run(list_articles(&f.ctx)).expect("list")
}

fn category(f: &Fixture, n: u32) {
    f.exec(&format!(
        "INSERT INTO resource_categories (id, parent_id, name, name_key, created_at, updated_at)
         VALUES ('{id}', NULL, 'c{n}', 'c{n}', '{T0}', '{T0}')",
        id = uid(n)
    ));
}

fn image(f: &Fixture, n: u32, article: u32, orphaned_at: Option<&str>, created_at: &str) {
    let orphaned = orphaned_at.map_or_else(|| "NULL".to_owned(), |at| format!("'{at}'"));
    f.exec(&format!(
        "INSERT INTO resource_images
           (id, article_id, path, width, height, byte_size, orphaned_at, created_at, updated_at)
         VALUES ('{id}', '{article}', 'images/{id}.webp', 2, 3, 4, {orphaned},
                 '{created_at}', '{created_at}')",
        id = uid(n),
        article = uid(article)
    ));
}

/// Articles `uid(from..=to)` whose body is the SQL expression `body`.
fn bulk(f: &Fixture, from: u32, to: u32, body: &str) {
    f.exec(&format!(
        "WITH RECURSIVE n(i) AS (SELECT {from} UNION ALL SELECT i + 1 FROM n WHERE i < {to})
         INSERT INTO resource_articles (id, category_id, title, created_at, updated_at, body)
         SELECT printf('00000000-0000-4000-8000-%012x', i), NULL, 't', '{T0}', '{T0}', {body}
           FROM n"
    ));
}

/// A body of `chars` four-byte characters.
fn emoji_sql(chars: u32) -> String {
    format!("replace(hex(zeroblob({chars})), '00', char(128512))")
}

fn invalid<T: std::fmt::Debug>(result: Result<T, DataError>, field: &str) {
    assert_eq!(result.expect_err(field), DataError::invalid(field));
}

// CA-R2-1: bounds, at the limit and just above.

#[test]
fn title_is_trimmed_and_counted_in_code_points() {
    let f = Fixture::create();
    let long = "😀".repeat(200);
    let made = run(create_article(
        &f.ctx,
        &new_article(1, &format!("  {long}  ")),
    ))
    .expect("200");
    assert_eq!(made.title, long);
    assert_eq!(made.created_at, T0);
    assert_eq!(made.updated_at, T0);
    for (n, title) in [
        (2, "😀".repeat(201)),
        (3, String::new()),
        (4, "   ".to_owned()),
        (5, "a\0b".to_owned()),
        (6, "a\u{202E}b".to_owned()),
    ] {
        invalid(
            run(create_article(&f.ctx, &new_article(n, &title))),
            "title",
        );
        invalid(update(&f, 1, &input(&title, "", &[])), "title");
    }
    assert_eq!(
        update(&f, 1, &input(&long, "", &[])).expect("200").title,
        long
    );
    assert_eq!(list(&f).len(), 1);
}

#[test]
fn body_is_bounded_refuses_nul_and_is_kept_as_is() {
    let f = Fixture::create();
    create(&f, 1);
    for body in [
        "a".repeat(100_000),
        "€".repeat(100_000),
        "😀".repeat(50_000),
        "  \n# T\n\n<b>x</b>  \n".to_owned(),
    ] {
        update(&f, 1, &input("T", &body, &[])).expect("accepted");
        assert_eq!(get(&f, 1).body, body);
    }
    let kept = get(&f, 1).body;
    for body in [
        "a".repeat(100_001),
        format!("{}a", "😀".repeat(50_000)),
        "a\0b".to_owned(),
    ] {
        invalid(update(&f, 1, &input("T", &body, &[])), "body");
    }
    assert_eq!(get(&f, 1).body, kept);
}

#[test]
fn tags_are_bounded_after_merging() {
    let f = Fixture::create();
    create(&f, 1);
    let long = "😀".repeat(32);
    assert_eq!(tag_with(&f, 1, &[&format!(" {long} ")]), [long.as_str()]);
    for tag in [
        "😀".repeat(33),
        String::new(),
        " ".to_owned(),
        "a\0".repeat(2),
    ] {
        invalid(update(&f, 1, &input("T", "", &[&tag])), "tags");
    }

    let names: Vec<String> = (0..10).map(|i| format!("t{i}")).collect();
    let mut tags: Vec<&str> = names.iter().map(String::as_str).collect();
    assert_eq!(tag_with(&f, 1, &tags), names);
    // Duplicates are merged before the limit is counted, the first one is kept.
    tags.extend(["T0", " t1 "]);
    assert_eq!(tag_with(&f, 1, &tags), names);
    tags.push("t10");
    invalid(update(&f, 1, &input("T", "", &tags)), "tags");
    assert_eq!(get(&f, 1).tags, names);
}

#[test]
fn ids_and_categories_are_checked() {
    let f = Fixture::create();
    let mut article = new_article(1, "T");
    article.id = uid(0xabc).to_uppercase();
    invalid(run(create_article(&f.ctx, &article)), "id");

    article.id = uid(1);
    article.category_id = Some(uid(50));
    invalid(run(create_article(&f.ctx, &article)), "categoryId");
    assert!(list(&f).is_empty());

    category(&f, 50);
    let made = run(create_article(&f.ctx, &article)).expect("in category");
    assert_eq!(made.category_id, Some(uid(50)));
    assert_eq!(
        run(create_article(&f.ctx, &article)).expect_err("same id"),
        DataError::Conflict
    );

    let mut change = input("Autre", "x", &["a"]);
    change.category_id = Some(uid(51));
    invalid(update(&f, 1, &change), "categoryId");
    let stored = get(&f, 1);
    assert_eq!((stored.title.as_str(), stored.body.as_str()), ("T", ""));
    change.category_id = None;
    assert_eq!(update(&f, 1, &change).expect("root").category_id, None);
}

#[test]
fn an_absent_article_is_not_found() {
    let f = Fixture::create();
    assert_eq!(
        run(get_article(&f.ctx, &uid(1))).expect_err("get"),
        DataError::NotFound
    );
    assert_eq!(
        update(&f, 1, &input("T", "", &["a"])).expect_err("update"),
        DataError::NotFound
    );
    assert!(!run(delete_article(&f.ctx, &uid(1))).expect("delete"));
    assert_eq!(f.scalar("SELECT count(*) FROM resource_article_tags"), 0);
}

// List and get.

#[test]
fn list_is_sorted_by_update_then_id_with_tags_by_key() {
    let f = Fixture::create();
    for n in [3, 1, 2] {
        create(&f, n);
    }
    f.at(T1);
    let changed = update(&f, 2, &input("Deux", "x", &["beta", "Alpha"])).expect("update");
    assert_eq!(changed.tags, ["Alpha", "beta"]);
    assert_eq!(changed.created_at, T0);
    assert_eq!(changed.updated_at, T1);
    let articles = list(&f);
    let ids: Vec<&str> = articles.iter().map(|a| a.id.as_str()).collect();
    assert_eq!(ids, [uid(2), uid(1), uid(3)]);
    assert_eq!(articles[0], changed);
    assert!(articles[1].tags.is_empty());
}

#[test]
fn get_returns_every_image_of_the_article_oldest_first() {
    let f = Fixture::create();
    create(&f, 1);
    create(&f, 2);
    image(&f, 13, 1, None, T1);
    image(&f, 12, 1, Some(T1), T0);
    image(&f, 11, 1, None, T1);
    image(&f, 14, 2, None, T0);
    let images = get(&f, 1).images;
    let ids: Vec<&str> = images.iter().map(|i| i.id.as_str()).collect();
    assert_eq!(ids, [uid(12), uid(11), uid(13)]);
    assert_eq!(images[0].path, format!("images/{}.webp", uid(12)));
    assert_eq!(
        (images[0].width, images[0].height, images[0].byte_size),
        (2, 3, 4)
    );
}

// CA-R2-2: tag spelling and removal.

#[test]
fn the_spelling_of_another_article_is_reused() {
    let f = Fixture::create();
    create(&f, 1);
    create(&f, 2);
    assert_eq!(tag_with(&f, 1, &["Rust", "Été"]), ["Rust", "Été"]);
    assert_eq!(tag_with(&f, 2, &["RUST", "été"]), ["Rust", "Été"]);
    // Still used by article 2: article 1 cannot respell it.
    assert_eq!(tag_with(&f, 1, &["rust"]), ["Rust"]);
}

#[test]
fn the_only_occurrence_takes_the_new_spelling() {
    let f = Fixture::create();
    create(&f, 1);
    assert_eq!(tag_with(&f, 1, &["rust"]), ["rust"]);
    assert_eq!(tag_with(&f, 1, &["Rust", "RUST"]), ["Rust"]);
    assert_eq!(f.scalar("SELECT count(*) FROM resource_article_tags"), 1);
    assert!(tag_with(&f, 1, &[]).is_empty());
    assert_eq!(f.scalar("SELECT count(*) FROM resource_article_tags"), 0);
}

#[test]
fn delete_removes_tags_and_orphans_the_images() {
    let f = Fixture::create();
    create(&f, 1);
    create(&f, 2);
    tag_with(&f, 1, &["a", "b"]);
    tag_with(&f, 2, &["a"]);
    image(&f, 11, 1, None, T0);
    image(&f, 12, 1, Some(T1), T0);
    image(&f, 13, 2, None, T0);
    f.at(T2);
    assert!(run(delete_article(&f.ctx, &uid(1))).expect("delete"));
    assert_eq!(f.scalar("SELECT count(*) FROM resource_article_tags"), 1);
    assert_eq!(
        f.scalar("SELECT count(*) FROM resource_images WHERE article_id IS NULL"),
        2
    );
    let orphaned = |n: u32| {
        f.text(&format!(
            "SELECT coalesce(orphaned_at, '') FROM resource_images WHERE id = '{}'",
            uid(n)
        ))
    };
    assert_eq!(orphaned(11), T2);
    assert_eq!(orphaned(12), T1);
    assert_eq!(orphaned(13), "");
    assert!(!run(delete_article(&f.ctx, &uid(1))).expect("again"));
}

// CA-R2-3: limits.

#[test]
fn the_thousand_and_first_article_is_refused() {
    let f = Fixture::create();
    bulk(&f, 1, 999, "''");
    create(&f, 1_000);
    assert_eq!(
        run(create_article(&f.ctx, &new_article(1_001, "T"))).expect_err("limit"),
        DataError::LimitReached
    );
    assert_eq!(
        run(create_article(&f.ctx, &new_article(1_000, "T"))).expect_err("same id"),
        DataError::Conflict
    );
    assert_eq!(f.scalar("SELECT count(*) FROM resource_articles"), 1_000);
}

#[test]
fn the_corpus_is_capped_at_32_mib() {
    let f = Fixture::create();
    // 83 bodies of 400 000 bytes, then one leaving exactly 400 bytes free.
    bulk(&f, 1, 83, &emoji_sql(100_000));
    bulk(&f, 84, 84, &emoji_sql(88_508));
    assert_eq!(
        f.scalar("SELECT sum(octet_length(body)) FROM resource_articles"),
        MAX_CORPUS_BYTES - 400
    );
    create(&f, 100);
    create(&f, 101);
    let full = "a".repeat(400);
    update(&f, 100, &input("T", &full, &["a"])).expect("at the limit");
    update(&f, 100, &input("T", &full, &["a"])).expect("own body not counted twice");
    assert_eq!(
        update(&f, 100, &input("N", &"a".repeat(401), &["b"])).expect_err("over"),
        DataError::LimitReached
    );
    assert_eq!(
        update(&f, 101, &input("N", "a", &["b"])).expect_err("full"),
        DataError::LimitReached
    );
    let stored = get(&f, 100);
    assert_eq!((stored.title.as_str(), stored.body), ("T", full));
    assert_eq!(stored.tags, ["a"]);
    assert_eq!(get(&f, 101).title, "Titre");
    assert!(get(&f, 101).tags.is_empty());
}

// CA-R2-4: search pages.

/// Every page in turn: the number of documents of each, and every id.
fn pages(f: &Fixture) -> (Vec<usize>, Vec<String>) {
    let (mut lengths, mut ids) = (Vec::new(), Vec::new());
    let mut after: Option<String> = None;
    loop {
        let page = run(search_page(&f.ctx, after.as_deref())).expect("page");
        lengths.push(page.documents.len());
        ids.extend(page.documents.into_iter().map(|d| d.id));
        match page.next {
            Some(next) => {
                assert_eq!(ids.last(), Some(&next));
                after = Some(next);
            }
            None => return (lengths, ids),
        }
    }
}

#[test]
fn an_empty_corpus_is_one_empty_page() {
    let f = Fixture::create();
    assert_eq!(pages(&f), (vec![0], Vec::new()));
}

#[test]
fn pages_hold_at_most_50_documents_each_article_once() {
    let f = Fixture::create();
    bulk(&f, 1, 50, "'x'");
    assert_eq!(pages(&f).0, [50]);
    bulk(&f, 51, 101, "'x'");
    let (lengths, ids) = pages(&f);
    assert_eq!(lengths, [50, 50, 1]);
    assert_eq!(ids, (1..=101).map(uid).collect::<Vec<_>>());
}

#[test]
fn large_documents_are_paged_by_size() {
    let f = Fixture::create();
    bulk(&f, 1, 7, &emoji_sql(100_000));
    let (lengths, ids) = pages(&f);
    assert_eq!(lengths, [2, 2, 2, 1]);
    assert_eq!(ids, (1..=7).map(uid).collect::<Vec<_>>());
}

#[test]
fn a_page_keeps_one_document_and_stops_before_1_mib() {
    let max = i64::try_from(SEARCH_PAGE_BYTES).expect("bytes");
    assert_eq!(page_len([]), 0);
    assert_eq!(page_len([max + 1, 1]), 1);
    assert_eq!(page_len([max - 1, 1, 1]), 2);
    assert_eq!(page_len([1; 51]), 50);
}

#[test]
fn a_document_carries_its_text_category_and_tags() {
    let f = Fixture::create();
    category(&f, 50);
    create(&f, 1);
    create(&f, 2);
    let mut change = input("Un", "corps", &["b", "A"]);
    change.category_id = Some(uid(50));
    update(&f, 1, &change).expect("update");
    let page = run(search_page(&f.ctx, None)).expect("page");
    assert_eq!(
        page.documents[0],
        ResourceSearchDocDto {
            id: uid(1),
            title: "Un".to_owned(),
            body: "corps".to_owned(),
            category_id: Some(uid(50)),
            tags: vec!["A".to_owned(), "b".to_owned()],
        }
    );
    assert!(page.documents[1].tags.is_empty());
    assert_eq!(page.next, None);
}

// CA-R2-5: a staged restoration refuses every write before any disk access.

#[test]
fn writes_are_refused_while_a_restoration_is_pending() {
    let f = Fixture::create();
    create(&f, 1);
    let mut no_disk = f.without_disk();
    no_disk.writes_allowed = false;
    for ctx in [f.read_only(), no_disk] {
        // Invalid input too: the refusal comes first.
        assert_eq!(
            run(create_article(&ctx, &new_article(2, ""))).expect_err("create"),
            DataError::Unavailable
        );
        assert_eq!(
            run(update_article(&ctx, &uid(1), &input("", "", &[]))).expect_err("update"),
            DataError::Unavailable
        );
        assert_eq!(
            run(delete_article(&ctx, &uid(1))).expect_err("delete"),
            DataError::Unavailable
        );
    }
    let ctx = f.read_only();
    assert_eq!(run(list_articles(&ctx)).expect("list").len(), 1);
    assert_eq!(run(get_article(&ctx, &uid(1))).expect("get").title, "Titre");
    assert_eq!(
        run(search_page(&ctx, None)).expect("page").documents.len(),
        1
    );
}

// Pins (spec resource-pins).

/// A category under `parent` (`None` = root).
fn child(f: &Fixture, n: u32, parent: Option<u32>) {
    let parent = parent.map_or_else(|| "NULL".to_owned(), |p| format!("'{}'", uid(p)));
    f.exec(&format!(
        "INSERT INTO resource_categories (id, parent_id, name, name_key, created_at, updated_at)
         VALUES ('{id}', {parent}, 'c{n}', 'c{n}', '{T0}', '{T0}')",
        id = uid(n)
    ));
}

/// 21 > 22 > 23, and 24 alone; article 1 in 22.
fn pin_fixture() -> Fixture {
    let f = Fixture::create();
    child(&f, 21, None);
    child(&f, 22, Some(21));
    child(&f, 23, Some(22));
    child(&f, 24, None);
    create(&f, 1);
    move_to(&f, 1, Some(22));
    f
}

fn move_to(f: &Fixture, n: u32, category: Option<u32>) -> ResourceArticleSummaryDto {
    let mut change = input("Titre", "", &[]);
    change.category_id = category.map(uid);
    update(f, n, &change).expect("update")
}

fn pin(
    f: &Fixture,
    n: u32,
    view: &str,
    pinned: bool,
) -> Result<ResourceArticleSummaryDto, DataError> {
    run(set_pinned(&f.ctx, &uid(n), view, pinned))
}

fn views(summary: &ResourceArticleSummaryDto) -> Vec<&str> {
    summary.pins.iter().map(|p| p.view.as_str()).collect()
}

#[test]
fn a_view_must_contain_the_article_to_pin_it() {
    let f = pin_fixture();
    for view in ["all".to_owned(), uid(21), uid(22)] {
        pin(&f, 1, &view, true).expect("contained");
    }
    for view in ["none".to_owned(), uid(23), uid(24), uid(99)] {
        invalid(pin(&f, 1, &view, true), "view");
    }
    create(&f, 2);
    pin(&f, 2, "none", true).expect("uncategorised");
    invalid(pin(&f, 2, &uid(21), true), "view");
    assert_eq!(f.scalar("SELECT count(*) FROM resource_pins"), 4);
}

#[test]
fn a_malformed_view_and_an_absent_article_are_refused() {
    let f = pin_fixture();
    for view in ["", "All", "nothing", &"a".repeat(10_000)] {
        invalid(pin(&f, 1, view, true), "view");
        invalid(pin(&f, 1, view, false), "view");
    }
    for pinned in [true, false] {
        assert_eq!(
            pin(&f, 9, "all", pinned).expect_err("absent"),
            DataError::NotFound
        );
    }
}

#[test]
fn pinning_is_idempotent_and_leaves_the_article_untouched() {
    let f = pin_fixture();
    f.at(T1);
    let pinned = pin(&f, 1, "all", true).expect("pin");
    assert_eq!(pinned.updated_at, T0);
    assert_eq!(
        pinned.pins,
        [ResourcePinDto {
            view: "all".into(),
            pinned_at: T1.into()
        }]
    );
    f.at(T2);
    assert_eq!(pin(&f, 1, "all", true).expect("again"), pinned);
    let unpinned = pin(&f, 1, "all", false).expect("unpin");
    assert!(unpinned.pins.is_empty());
    assert_eq!(pin(&f, 1, "all", false).expect("again"), unpinned);
    assert!(pin(&f, 1, &uid(99), false).expect("absent").pins.is_empty());
}

#[test]
fn pins_are_ordered_by_date_then_view_everywhere() {
    let f = pin_fixture();
    create(&f, 2);
    pin(&f, 1, &uid(22), true).expect("pin");
    pin(&f, 1, &uid(21), true).expect("pin");
    f.at(T1);
    let last = pin(&f, 1, "all", true).expect("pin");
    assert_eq!(views(&last), ["all".to_owned(), uid(21), uid(22)]);
    let listed = list(&f);
    let of = |n: u32| listed.iter().find(|a| a.id == uid(n)).expect("listed");
    assert_eq!(of(1), &last);
    assert!(of(2).pins.is_empty());
    assert_eq!(move_to(&f, 1, Some(22)).pins, last.pins);
}

#[test]
fn the_twenty_first_pin_of_a_view_is_refused() {
    let f = pin_fixture();
    bulk(&f, 100, 120, "''");
    for n in 100..120 {
        pin(&f, n, "all", true).expect("pin");
    }
    assert_eq!(
        pin(&f, 120, "all", true).expect_err("21st"),
        DataError::LimitReached
    );
    assert_eq!(f.scalar("SELECT count(*) FROM resource_pins"), 20);
    pin(&f, 100, "all", true).expect("already pinned");
    pin(&f, 120, "none", true).expect("another view");
    pin(&f, 100, "all", false).expect("unpin");
    pin(&f, 120, "all", true).expect("a free place");
}

#[test]
fn a_pin_left_by_a_moved_category_is_kept_but_does_not_count() {
    let f = pin_fixture();
    let view = uid(21);
    pin(&f, 1, &view, true).expect("pin");
    bulk(&f, 100, 120, "''");
    for n in 100..=120 {
        move_to(&f, n, Some(21));
    }
    // 22 (with article 1) leaves 21.
    f.exec(&format!(
        "UPDATE resource_categories SET parent_id = NULL WHERE id = '{}'",
        uid(22)
    ));
    for n in 100..120 {
        pin(&f, n, &view, true).expect("the stale pin is not counted");
    }
    assert_eq!(
        pin(&f, 120, &view, true).expect_err("21st"),
        DataError::LimitReached
    );
    invalid(pin(&f, 1, &view, true), "view");
    // It comes back: 21 pins, nothing removed, only new pins are refused.
    f.exec(&format!(
        "UPDATE resource_categories SET parent_id = '{}' WHERE id = '{}'",
        uid(21),
        uid(22)
    ));
    assert_eq!(views(&pin(&f, 1, &view, true).expect("again")), [uid(21)]);
    pin(&f, 100, &view, true).expect("already pinned");
    assert_eq!(
        pin(&f, 120, &view, true).expect_err("still full"),
        DataError::LimitReached
    );
    assert_eq!(f.scalar("SELECT count(*) FROM resource_pins"), 21);
}

#[test]
fn changing_the_category_keeps_the_views_that_still_contain_the_article() {
    let f = pin_fixture();
    for view in ["all".to_owned(), uid(21), uid(22)] {
        pin(&f, 1, &view, true).expect("pin");
    }
    // Down: every view still contains it.
    assert_eq!(move_to(&f, 1, Some(23)).pins.len(), 3);
    // Up: 22 does not contain it any more.
    let up = move_to(&f, 1, Some(21));
    assert_eq!(views(&up), [uid(21), "all".to_owned()]);
    // Elsewhere.
    assert_eq!(views(&move_to(&f, 1, Some(24))), ["all"]);
    pin(&f, 1, &uid(24), true).expect("pin");
    assert_eq!(views(&move_to(&f, 1, None)), ["all"]);
    pin(&f, 1, "none", true).expect("pin");
    assert_eq!(views(&move_to(&f, 1, Some(24))), ["all"]);
}

#[test]
fn deleting_the_article_removes_its_pins() {
    let f = pin_fixture();
    pin(&f, 1, "all", true).expect("pin");
    pin(&f, 1, &uid(21), true).expect("pin");
    assert!(run(delete_article(&f.ctx, &uid(1))).expect("delete"));
    assert_eq!(f.scalar("SELECT count(*) FROM resource_pins"), 0);
}
