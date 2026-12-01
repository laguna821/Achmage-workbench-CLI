//! Workbench 0.5.7 additions: search as you type (`typing`) and the relevance style.
use ff10k_core::cjk::completions;
use ff10k_core::{Engine, SearchOptions};

fn titles(engine: &Engine, query: &str, opts: &SearchOptions) -> Vec<String> {
    engine.search(query, opts).hits.into_iter().map(|h| h.title).collect()
}

fn typing() -> SearchOptions { SearchOptions { typing: true, ..Default::default() } }
fn relevance() -> SearchOptions { SearchOptions { relevance: true, now_secs: 1_000_000_000.0, ..Default::default() } }

#[test]
fn completions_of_a_syllable_being_typed() {
    let c = completions('새');
    assert_eq!(c[0], '새');
    assert!(c.contains(&'색') && c.contains(&'생') && c.len() == 28);
    let o = completions('고');
    assert!(o.contains(&'과') && o.contains(&'괴') && o.contains(&'곽') && o.contains(&'괜'));
    let e = completions('으');
    assert!(e.contains(&'의') && e.contains(&'을'));
    assert_eq!(completions('달'), vec!['달', '닭', '닮', '닯', '닰', '닱', '닲', '닳']);
    assert_eq!(completions('검'), vec!['검']);
    assert_eq!(completions('a'), vec!['a']);
}

#[test]
fn the_syllable_being_typed_matches_what_it_may_become() {
    let mut e = Engine::new();
    e.upsert("a.md", 1.0, "# 검색 기록\n도서관 검색 방법");
    e.upsert("b.md", 1.0, "# 검토 회의\n초안 검토");
    e.upsert("c.md", 1.0, "# 탐구\n탐구학습을 중심으로");
    e.upsert("d.md", 1.0, "# 결과\n결과 보고");
    // 검새 on the way to 검색: nothing contains 검새, the completion 검색 is found.
    assert!(titles(&e, "검새", &SearchOptions::default()).is_empty());
    assert_eq!(titles(&e, "검새", &typing()), vec!["a"]);
    // A particle being typed (탐구학습으 → 탐구학습을/으로): found by its stem.
    assert_eq!(titles(&e, "탐구학습으", &typing()), vec!["c"]);
    // A compound vowel being typed (결고 → 결과).
    assert_eq!(titles(&e, "결고", &typing()), vec!["d"]);
    // A finished syllable is itself (검 finds 검색 and 검토 as a substring, as before).
    assert_eq!(titles(&e, "검", &typing()).len(), 2);
}

#[test]
fn the_last_latin_word_being_typed_matches_as_a_beginning() {
    let mut e = Engine::new();
    e.upsert("lecture notes.md", 1.0, "planning");
    e.upsert("other.md", 1.0, "lectern and lecture");
    assert!(titles(&e, "lec", &SearchOptions::default()).is_empty(), "short-word rule without typing");
    let typed = titles(&e, "lec", &typing());
    assert_eq!(typed.len(), 2);
    assert_eq!(typed[0], "lecture notes", "title beginning before body");
    // One letter stays exact (no beginning match for a single letter).
    assert!(titles(&e, "l", &typing()).is_empty());
}

/// Ranking table for the relevance style: (corpus, query, expected first, why).
#[test]
fn relevance_ranking_table() {
    let cases: &[(&[(&str, &str, f64)], &str, &str, &str)] = &[
        // Many body mentions outrank a single body mention (term frequency).
        (&[("one.md", "evaluation once and other words here", 1.0), ("many.md", "evaluation evaluation evaluation of the essay", 1.0)],
            "evaluation", "many", "term frequency in the body"),
        // A title match outranks body mentions (field weight), as in the Fast Find style.
        (&[("body.md", "rubric rubric rubric", 1.0), ("rubric.md", "nothing here", 1.0)], "rubric", "rubric", "title weight"),
        // A rare word decides more than a common one (idf): both words in body, the doc with the rare one twice wins.
        (&[("a.md", "seminar seminar common", 1.0), ("b.md", "common common seminar", 1.0), ("c.md", "common", 1.0), ("d.md", "common", 1.0)],
            "seminar common", "a", "idf"),
        // A newer document is lifted over an equal older one (recency).
        (&[("old.md", "photosynthesis lab", 1.0), ("new.md", "photosynthesis lab", 999_990_000.0)], "photosynthesis", "new", "recency"),
    ];
    for (docs, query, first, why) in cases {
        let mut e = Engine::new();
        for (path, body, mtime) in docs.iter() { e.upsert(path, *mtime, body); }
        let got = titles(&e, query, &relevance());
        assert_eq!(got.first().map(String::as_str), Some(*first), "{why}: {got:?}");
    }
}

#[test]
fn relevance_finds_body_beginnings_and_small_body_typos() {
    let mut e = Engine::new();
    e.upsert("bio.md", 1.0, "The photosynthesis unit starts next week.");
    e.upsert("x.md", 1.0, "unrelated");
    e.upsert("plant.md", 1.0, "photosynthesis in plants");
    // A beginning of a body word (three letters, one word): the Fast Find style does not, the relevance style does.
    assert!(titles(&e, "pho", &SearchOptions::default()).is_empty());
    assert_eq!(titles(&e, "pho", &relevance()).len(), 2);
    // A typo in a body word: only the relevance style.
    assert!(titles(&e, "photosynthsis", &SearchOptions::default()).is_empty());
    assert_eq!(titles(&e, "photosynthsis", &relevance()).len(), 2);
    // Quoted phrases and exclusions keep working.
    assert_eq!(titles(&e, "\"unit starts\"", &relevance()), vec!["bio"]);
    assert_eq!(titles(&e, "photosynthesis -unit", &relevance()), vec!["plant"]);
}

#[test]
fn relevance_gives_several_excerpts() {
    let mut e = Engine::new();
    let filler = "other words ".repeat(60);
    e.upsert("long.md", 1.0, &format!("first rubric here. {filler} second rubric there. {filler} third rubric again."));
    let hit = &e.search("rubric", &relevance()).hits[0];
    assert!(hit.excerpt.is_some());
    assert_eq!(hit.excerpts.len(), 2);
    assert!(e.search("rubric", &SearchOptions::default()).hits[0].excerpts.is_empty());
}
