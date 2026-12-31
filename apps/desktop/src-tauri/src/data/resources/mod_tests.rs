//! Wire shape of the DTOs (the front validates the same names).

use super::*;

#[test]
fn outputs_are_camel_case() {
    let image = ResourceImageDto {
        id: "i".into(),
        path: "images/i.webp".into(),
        width: 2,
        height: 3,
        byte_size: 4,
    };
    assert_eq!(
        serde_json::to_string(&image).expect("json"),
        r#"{"id":"i","path":"images/i.webp","width":2,"height":3,"byteSize":4}"#
    );
}

#[test]
fn pins_are_camel_case() {
    let pin = ResourcePinDto {
        view: "all".into(),
        pinned_at: "t".into(),
    };
    assert_eq!(
        serde_json::to_string(&pin).expect("json"),
        r#"{"view":"all","pinnedAt":"t"}"#
    );
}

#[test]
fn link_choices_are_snake_case() {
    for (choice, text) in [
        (LinkChoice::Trusted, r#""trusted""#),
        (LinkChoice::Blocked, r#""blocked""#),
    ] {
        assert_eq!(serde_json::to_string(&choice).expect("json"), text);
        assert_eq!(
            serde_json::from_str::<LinkChoice>(text).expect("choice"),
            choice
        );
    }
    assert!(serde_json::from_str::<LinkChoice>(r#""Trusted""#).is_err());
}

#[test]
fn inputs_read_camel_case_and_refuse_unknown_fields() {
    let input: ResourceArticleNewDto =
        serde_json::from_str(r#"{"id":"a","title":"t","categoryId":"c"}"#).expect("input");
    assert_eq!(input.category_id.as_deref(), Some("c"));
    for json in [
        r#"{"id":"a","title":"t","category_id":"c"}"#,
        r#"{"id":"a","title":"t","categoryId":null,"body":""}"#,
    ] {
        assert!(
            serde_json::from_str::<ResourceArticleNewDto>(json).is_err(),
            "{json}"
        );
    }
    assert!(serde_json::from_str::<ResourceCategoryNewDto>(
        r#"{"id":"a","parentId":null,"name":"n","path":"x"}"#
    )
    .is_err());
    assert!(serde_json::from_str::<ResourceCategoryInputDto>(
        r#"{"parentId":null,"name":"n","id":"a"}"#
    )
    .is_err());
    assert!(serde_json::from_str::<ResourceArticleInputDto>(
        r#"{"title":"t","body":"","categoryId":null,"tags":[],"id":"a"}"#
    )
    .is_err());
    assert!(serde_json::from_str::<ResourceLinkChoiceInputDto>(
        r#"{"id":"a","url":"https://a.example/","choice":"trusted","createdAt":"x"}"#
    )
    .is_err());
}
