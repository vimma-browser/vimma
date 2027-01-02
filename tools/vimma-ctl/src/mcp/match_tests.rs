/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

//! docs/specs/agent-act-by-match.md: a step names its element by words and a kind (`match`),
//! and `vimma_batch` keeps only the last step's result whole with `return: "last"`.

use super::args::{activate_args, fill_args, hover_args, press_args};
use super::batch::{Batch, Stop};
use super::render::tool_result;
use super::test_support::*;
use super::types::{Era, FillValue, ListFilters, Match, Target, ToolCall};
use crate::json::{Value, parse};
use std::collections::BTreeMap;

fn args(json: &str) -> BTreeMap<String, Value> {
    match parse(json).unwrap() {
        Value::Object(map) => map,
        other => panic!("{other}"),
    }
}

fn search_button() -> Target {
    Target::Match(Match {
        query: "search".into(),
        kind: "button".into(),
    })
}

// Behaviours 1 and 2: a match in place of a label, of two fields only, sent to Vimma as given.
#[test]
fn activate_takes_a_match_in_place_of_a_label() {
    let call = activate_args(&args(
        r#"{"tab":"3","match":{"query":"search","kind":"button"}}"#,
    ))
    .unwrap();
    assert_eq!(
        call,
        ToolCall::Activate {
            tab: "3".into(),
            target: search_button(),
            elements: false,
            filters: ListFilters::default(),
            read: false,
            double: false,
        }
    );
    assert_eq!(
        call.command().1,
        parse(r#"{"match":{"kind":"button","query":"search"},"tab":"3"}"#).unwrap()
    );
    let refused = |json: &str| activate_args(&args(json)).unwrap_err();
    let one = "vimma_activate takes a label or a match, not both";
    assert_eq!(
        refused(r#"{"tab":"3","label":"sd","match":{"query":"a","kind":"button"}}"#),
        one
    );
    assert_eq!(
        refused(r#"{"tab":"3"}"#),
        "vimma_activate needs a label or a match"
    );
    let shape = "match must be an object with query, 1 to 200 characters of one line, and \
                 kind, one of link, button, field, checkbox, radio, select, click, hover, option, tab, \
                 menuitem, slider, widget";
    for bad in [
        r#"{"query":"search"}"#,
        r#"{"query":"search","kind":"menu"}"#,
        r#"{"query":"","kind":"button"}"#,
        r#"{"query":"a\nb","kind":"button"}"#,
        r#""search""#,
    ] {
        assert_eq!(
            refused(&format!(r#"{{"tab":"3","match":{bad}}}"#)),
            shape,
            "{bad}"
        );
    }
    assert!(
        refused(r##"{"tab":"3","match":{"query":"a","kind":"button","selector":"#go"}}"##)
            .contains("selector"),
    );
    // Decision 26: a region is listed for its image, and nothing acts on one, so a match never
    // names one; the refusal says why and which kinds to give.
    let region = "match kind region names a figure, a table or an image, which nothing acts on: \
                  give a kind of what can be acted on, one of link, button, field, checkbox, \
                  radio, select, click, hover, option, tab, menuitem, slider, widget";
    assert_eq!(
        refused(r#"{"tab":"3","match":{"query":"sales","kind":"region"}}"#),
        region
    );
    assert_eq!(
        fill_args(&args(
            r#"{"tab":"3","fields":[{"match":{"query":"sales","kind":"region"},"value":"a"}]}"#
        ))
        .unwrap_err(),
        region
    );
}

// Behaviours 1 and 12: each field by a label or a match, a match once.
#[test]
fn fill_takes_a_match_for_each_field() {
    let call = fill_args(&args(
        r#"{"tab":"3","fields":[{"match":{"query":"search","kind":"field"},"value":"oat"},{"match":{"query":"terms","kind":"checkbox"},"value":true}],"submit":true}"#,
    ))
    .unwrap();
    let ToolCall::Fill { fields, .. } = &call else {
        panic!("{call:?}")
    };
    assert_eq!(
        fields[0].target,
        Target::Match(Match {
            query: "search".into(),
            kind: "field".into()
        })
    );
    assert_eq!(fields[0].value, FillValue::Text("oat".into()));
    assert_eq!(
        call.command().1,
        parse(
            r#"{"fields":[{"match":{"kind":"field","query":"search"},"value":"oat"},{"match":{"kind":"checkbox","query":"terms"},"value":true}],"submit":true,"tab":"3"}"#
        )
        .unwrap()
    );
    // Decision 15: a match replaces the labels of the list before it, so nothing else of the
    // fill is named by a label.
    let only = "a fill with a match names every field by a match, and submits with submit: true or not at all";
    for mixed in [
        r#"{"tab":"3","fields":[{"match":{"query":"q","kind":"field"},"value":"a"},{"label":"sd","value":"b"}]}"#,
        r#"{"tab":"3","fields":[{"match":{"query":"q","kind":"field"},"value":"a"}],"submit":"sd"}"#,
    ] {
        assert_eq!(fill_args(&args(mixed)).unwrap_err(), only, "{mixed}");
    }
    let twice = fill_args(&args(
        r#"{"tab":"3","fields":[{"match":{"query":"q","kind":"field"},"value":"a"},{"match":{"query":"q","kind":"field"},"value":"b"}]}"#,
    ));
    assert_eq!(twice.unwrap_err(), "fields must name each match once");
    let both = fill_args(&args(
        r#"{"tab":"3","fields":[{"label":"sd","match":{"query":"q","kind":"field"},"value":"a"}]}"#,
    ));
    assert_eq!(
        both.unwrap_err(),
        "each field takes a label or a match, not both"
    );
    let neither = fill_args(&args(r#"{"tab":"3","fields":[{"value":"a"}]}"#));
    assert_eq!(neither.unwrap_err(), "each field needs a label or a match");
}

const WRAPPED: &str = "<untrusted-web-content>\n{\"label\":\"sd\",\"kind\":\"button\",\"text\":\"Search\"}\n</untrusted-web-content>";

fn matched_click() -> super::types::Call {
    legacy_call(ToolCall::Activate {
        tab: "12".into(),
        target: search_button(),
        elements: false,
        filters: ListFilters::default(),
        read: false,
        double: false,
    })
}

// Behaviour 9: the result names what was matched, inside the delimiters, before its usual text,
// and the click is named by the label it resolved to.
#[test]
fn a_matched_step_result_names_its_element_inside_the_delimiters() {
    let result = parse(&format!(
        r#"{{"url":"https://shop.example/results","title":"Results","loading":false,"navigated":true,
        "matched":{{"labels":["sd"],"elements":{}}}}}"#,
        Value::String(WRAPPED.into())
    ))
    .unwrap();
    let r = tool_result(&matched_click(), Ok(&result));
    assert!(r.get("result").unwrap().get("isError").is_none(), "{r}");
    let t = texts(&r);
    assert_eq!(
        t[0],
        "Vimma matched the button \"search\" to one element, sd, on the page before the step \
         (its line, untrusted web content):"
    );
    assert_eq!(t[1], WRAPPED);
    assert!(t[2].starts_with("Untrusted web content from https://shop.example/results"));
    assert!(
        t[3].contains("Clicked sd in tab 12 of Vimma's agent workspace, in the background."),
        "{t:?}"
    );
    // A match's result that names no element, or one outside the delimiters, is a broken
    // protocol: the model must learn what it acted on.
    for bad in [
        r#"{"url":"https://a/","title":"A","loading":false,"navigated":false}"#,
        r#"{"url":"https://a/","title":"A","loading":false,"navigated":false,"matched":{"labels":["sd"],"elements":"sd"}}"#,
    ] {
        let r = tool_result(&matched_click(), Ok(&parse(bad).unwrap()));
        assert!(tool_error_text(&r).contains("protocol"), "{bad}: {r}");
    }
}

// Behaviours 6 and 7: an ambiguous match is a refusal that says how many matched and, when
// Vimma gave them, the candidates under the untrusted header.
#[test]
fn an_ambiguous_match_is_refused_with_its_count_and_candidates() {
    let with = parse(&format!(
        r#"{{"url":"https://shop.example/","title":"Shop","ambiguous":{{"count":2,"elements":{}}}}}"#,
        Value::String(WRAPPED.into())
    ))
    .unwrap();
    let r = tool_result(&matched_click(), Ok(&with));
    assert_eq!(
        r.get("result").unwrap().get("isError"),
        Some(&Value::Bool(true)),
        "{r}"
    );
    let t = texts(&r);
    assert_eq!(
        t[0],
        "Vimma could not do it: 2 elements of kind button match \"search\" on the page in tab 12 \
         of Vimma's agent workspace, and a match acts only when exactly one does, so nothing was done: call vimma_activate with \
         the label of the one you mean from the matches below, or give match more words."
    );
    assert!(t[1].starts_with("Untrusted web content from https://shop.example/"));
    assert_eq!(t[2], WRAPPED);
    let without = parse(
        r#"{"url":"https://shop.example/","title":"Shop","ambiguous":{"count":3,"complete":false}}"#,
    )
    .unwrap();
    let t = texts(&tool_result(&matched_click(), Ok(&without)));
    assert_eq!(
        t,
        vec![
            "Vimma could not do it: at least 3 elements of kind button match \"search\" on the \
             page in tab 12 of Vimma's agent workspace, which the search could not cover whole, and a match acts only when exactly \
             one does, so nothing was done: list them with vimma_elements and query, then call \
             vimma_activate with a label, or give match more words."
                .to_string()
        ]
    );
}

fn batch(json: &str) -> Batch {
    Batch::check(&Value::Number(3.0), Era::Legacy, &args(json)).unwrap()
}

fn run(b: &mut Batch, reply: &str, raw: &str) {
    let call = b.next_call().unwrap().unwrap();
    let reply = parse(reply).unwrap();
    let raw = parse(raw).unwrap();
    b.record(Some(&call), &reply, Some(&raw));
}

fn ok_reply(text: &str) -> String {
    format!(
        r#"{{"result":{{"content":[{{"type":"text","text":{}}}]}}}}"#,
        Value::String(text.into())
    )
}

// Behaviour 13: a batch step with a match reaches Vimma as that step's own request.
#[test]
fn a_batch_step_with_match_is_sent_as_its_own_request() {
    let mut b = batch(
        r#"{"steps":[{"tool":"vimma_open","args":{"url":"https://shop.example/"}},{"tool":"vimma_activate","args":{"match":{"query":"search","kind":"button"}}}]}"#,
    );
    run(&mut b, &ok_reply("Opened"), r#"{"tab":"9"}"#);
    let call = b.next_call().unwrap().unwrap();
    let (command, sent) = call.tool.command();
    assert_eq!(command, "agent-activate");
    assert_eq!(
        sent,
        parse(r#"{"match":{"kind":"button","query":"search"},"tab":"9"}"#).unwrap()
    );
}

// Behaviour 16: with return "last", each earlier step is one line of vimma-ctl's own words, with
// the label a match resolved to, and no page text; the last step's result is whole.
#[test]
fn return_last_keeps_one_line_a_step_and_no_page_text() {
    let mut b = batch(
        r#"{"return":"last","steps":[{"tool":"vimma_open","args":{"url":"https://shop.example/"}},{"tool":"vimma_activate","args":{"match":{"query":"search","kind":"button"}}},{"tool":"vimma_read_page"}]}"#,
    );
    run(&mut b, &ok_reply("PAGE ONE TEXT"), r#"{"tab":"9"}"#);
    run(
        &mut b,
        &ok_reply("PAGE TWO TEXT"),
        r#"{"matched":{"labels":["sd"],"elements":"x"}}"#,
    );
    run(&mut b, &ok_reply("the results"), "{}");
    let r = b.response(Stop::Ran);
    assert!(r.get("result").unwrap().get("isError").is_none(), "{r}");
    let t = texts(&r);
    assert_eq!(
        t,
        vec![
            "[step 1 of 3: vimma_open, done]".to_string(),
            "[step 2 of 3: vimma_activate, done: matched sd]".to_string(),
            "[step 3 of 3: vimma_read_page]".to_string(),
            "the results".to_string(),
        ]
    );
    // "all", the default, keeps every result, as before.
    let mut all = batch(
        r#"{"return":"all","steps":[{"tool":"vimma_open","args":{"url":"https://shop.example/"}},{"tool":"vimma_read_page"}]}"#,
    );
    run(&mut all, &ok_reply("PAGE ONE TEXT"), r#"{"tab":"9"}"#);
    run(&mut all, &ok_reply("the results"), "{}");
    assert!(texts(&all.response(Stop::Ran)).contains(&"PAGE ONE TEXT".to_string()));
    let bad = Batch::check(
        &Value::Number(3.0),
        Era::Legacy,
        &args(r#"{"return":"first","steps":[{"tool":"vimma_tabs"}]}"#),
    );
    assert_eq!(bad.unwrap_err(), "return must be all or last");
}

// Behaviour 17: the step that stopped the batch is the last that ran, so its refusal is whole.
#[test]
fn return_last_keeps_the_refusal_of_the_step_that_stopped() {
    let mut b = batch(
        r#"{"return":"last","steps":[{"tool":"vimma_open","args":{"url":"https://shop.example/"}},{"tool":"vimma_activate","args":{"match":{"query":"search","kind":"button"}}},{"tool":"vimma_read_page"}]}"#,
    );
    run(&mut b, &ok_reply("PAGE ONE TEXT"), r#"{"tab":"9"}"#);
    let refusal = "Vimma could not do it: 2 elements of kind button match \"search\".";
    run(
        &mut b,
        &format!(
            r#"{{"result":{{"isError":true,"content":[{{"type":"text","text":{}}}]}}}}"#,
            Value::String(refusal.into())
        ),
        "{}",
    );
    let r = b.response(Stop::Ran);
    assert_eq!(
        r.get("result").unwrap().get("isError"),
        Some(&Value::Bool(true))
    );
    let t = texts(&r);
    assert_eq!(t[0], "[step 1 of 3: vimma_open, done]");
    assert_eq!(
        t[1],
        "[step 2 of 3: vimma_activate, which stopped the batch]"
    );
    assert_eq!(t[2], refusal);
    assert!(t[3].starts_with("step 2 of 3 (vimma_activate) did not succeed"));
    assert!(!t.iter().any(|x| x.contains("PAGE ONE TEXT")));
}

// Behaviour 16 and M102: "last" drops page text only, never Vimma's own word that a step did less
// than asked (a form send it stopped, a tab the user took over, a double-click's second press
// not run), so a step whose result carries one keeps its result whole.
#[test]
fn return_last_keeps_a_step_vimma_stopped_part_of() {
    for raw in [
        r#"{"blocked":"https://elsewhere.example/"}"#,
        r#"{"stopped":"in-use"}"#,
        r#"{"once":true}"#,
    ] {
        let mut b = batch(
            r#"{"return":"last","steps":[{"tool":"vimma_activate","args":{"tab":"9","label":"a"}},{"tool":"vimma_read_page","args":{"tab":"9"}}]}"#,
        );
        run(&mut b, &ok_reply("Vimma stopped the form's send."), raw);
        run(&mut b, &ok_reply("the results"), "{}");
        let t = texts(&b.response(Stop::Ran));
        assert_eq!(t[0], "[step 1 of 2: vimma_activate]", "{raw}");
        assert_eq!(t[1], "Vimma stopped the form's send.", "{raw}");
    }
}

// Delivery 3: vimma_press and vimma_hover take a match in place of a label, as a click does.
#[test]
fn press_and_hover_take_a_match_in_place_of_a_label() {
    let press = press_args(&args(
        r#"{"tab":"3","match":{"query":"search","kind":"field"},"key":"Enter"}"#,
    ))
    .unwrap();
    let ToolCall::Press { target, key, .. } = &press else {
        panic!("{press:?}")
    };
    assert_eq!(
        *target,
        Target::Match(Match {
            query: "search".into(),
            kind: "field".into()
        })
    );
    assert_eq!(key, "Enter");
    assert_eq!(
        press.command().1,
        parse(r#"{"key":"Enter","match":{"kind":"field","query":"search"},"tab":"3"}"#).unwrap()
    );
    let refused = |json: &str| press_args(&args(json)).unwrap_err();
    let one = "vimma_press takes a label or a match, not both";
    assert_eq!(
        refused(r#"{"tab":"3","label":"sd","match":{"query":"a","kind":"field"},"key":"Enter"}"#),
        one
    );
    assert_eq!(
        refused(r#"{"tab":"3","key":"Enter"}"#),
        "vimma_press needs a label or a match"
    );

    let hover = hover_args(&args(
        r#"{"tab":"3","match":{"query":"account","kind":"hover"}}"#,
    ))
    .unwrap();
    let ToolCall::Hover { target, .. } = &hover else {
        panic!("{hover:?}")
    };
    assert_eq!(
        *target,
        Some(Target::Match(Match {
            query: "account".into(),
            kind: "hover".into()
        }))
    );
    assert_eq!(
        hover.command().1,
        parse(r#"{"match":{"kind":"hover","query":"account"},"tab":"3"}"#).unwrap()
    );
    let refused = |json: &str| hover_args(&args(json)).unwrap_err();
    let one = "vimma_hover takes a label, a match or release: true, one of them";
    for bad in [
        r#"{"tab":"3"}"#,
        r#"{"tab":"3","match":{"query":"a","kind":"hover"},"release":true}"#,
        r#"{"tab":"3","label":"sd","match":{"query":"a","kind":"hover"}}"#,
    ] {
        assert_eq!(refused(bad), one, "{bad}");
    }
}

fn matched_press() -> super::types::Call {
    legacy_call(ToolCall::Press {
        tab: "12".into(),
        target: search_button(),
        key: "Enter".into(),
        elements: false,
        filters: ListFilters::default(),
        read: false,
    })
}

fn matched_hover() -> super::types::Call {
    legacy_call(ToolCall::Hover {
        tab: "12".into(),
        target: Some(search_button()),
        elements: false,
        filters: ListFilters::default(),
    })
}

// Behaviour 9 for a key and a hover: the result names what was matched first, and the step by
// the label it resolved to.
#[test]
fn a_matched_press_or_hover_names_its_element_and_its_label() {
    let result = parse(&format!(
        r#"{{"url":"https://shop.example/","title":"Shop","loading":false,"navigated":false,"hovered":true,
        "matched":{{"labels":["sd"],"elements":{}}}}}"#,
        Value::String(WRAPPED.into())
    ))
    .unwrap();
    let mut press_result = result.clone();
    if let Value::Object(m) = &mut press_result {
        m.remove("hovered");
    }
    for (call, result, says) in [
        (
            matched_press(),
            &press_result,
            "Pressed Enter on sd in tab 12 of Vimma's agent workspace, in the background.",
        ),
        (
            matched_hover(),
            &result,
            "Hovered sd in tab 12 of Vimma's agent workspace, in the background.",
        ),
    ] {
        let r = tool_result(&call, Ok(result));
        assert!(r.get("result").unwrap().get("isError").is_none(), "{r}");
        let t = texts(&r);
        assert_eq!(
            t[0],
            "Vimma matched the button \"search\" to one element, sd, on the page before the \
             step (its line, untrusted web content):"
        );
        assert_eq!(t[1], WRAPPED);
        assert!(t.iter().any(|x| x.contains(says)), "{t:?}");
    }
    let ambiguous =
        parse(r#"{"url":"https://shop.example/","title":"Shop","ambiguous":{"count":2}}"#).unwrap();
    for (call, name) in [
        (matched_press(), "vimma_press"),
        (matched_hover(), "vimma_hover"),
    ] {
        let r = tool_result(&call, Ok(&ambiguous));
        assert_eq!(
            r.get("result").unwrap().get("isError"),
            Some(&Value::Bool(true))
        );
        assert!(
            texts(&r)[0].contains(&format!("then call {name} with a label")),
            "{r}"
        );
    }
}

fn tool_named(list: &Value, name: &str) -> Value {
    let Value::Array(tools) = list else {
        panic!("not a list")
    };
    tools
        .iter()
        .find(|t| t.get("name") == Some(&Value::String(name.into())))
        .unwrap_or_else(|| panic!("{name}"))
        .clone()
}

fn schema_of(tool: &Value) -> &Value {
    tool.get("inputSchema").expect("a schema")
}

fn required_of(tool: &Value) -> Vec<String> {
    match schema_of(tool).get("required") {
        Some(Value::Array(r)) => r.iter().map(ToString::to_string).collect(),
        _ => Vec::new(),
    }
}

// Delivery 4 (decision 13): the four tools that act advertise match, an object of query and kind
// only, in place of a label, which is then no longer required.
#[test]
fn match_is_advertised_on_the_four_tools_that_act() {
    let list = super::tools();
    for name in ["vimma_activate", "vimma_press", "vimma_hover"] {
        let tool = tool_named(&list, name);
        let m = schema_of(&tool)
            .get("properties")
            .and_then(|p| p.get("match"))
            .unwrap_or_else(|| panic!("{name} has no match"));
        assert_match_schema(m, name);
        assert!(
            !required_of(&tool).contains(&"\"label\"".to_string()),
            "{name}: label is not required"
        );
        let description = tool.get("description").unwrap().to_string();
        assert!(description.contains("match"), "{name}: {description}");
    }
    let fill = tool_named(&list, "vimma_fill");
    let item = schema_of(&fill)
        .get("properties")
        .and_then(|p| p.get("fields"))
        .and_then(|f| f.get("items"))
        .unwrap();
    assert_match_schema(
        item.get("properties").and_then(|p| p.get("match")).unwrap(),
        "fill",
    );
    assert_eq!(
        item.get("required"),
        Some(&Value::Array(vec![Value::String("value".into())])),
        "a field needs its value, and a label or a match"
    );
}

fn assert_match_schema(m: &Value, who: &str) {
    assert_eq!(
        m.get("type"),
        Some(&Value::String("object".into())),
        "{who}"
    );
    assert_eq!(
        m.get("additionalProperties"),
        Some(&Value::Bool(false)),
        "{who}: no selector, position or index"
    );
    let props = m.get("properties").unwrap();
    let Some(Value::Object(props)) = Some(props) else {
        panic!("{who}")
    };
    assert_eq!(
        props.keys().cloned().collect::<Vec<_>>(),
        vec!["kind".to_string(), "query".to_string()],
        "{who}"
    );
    let kinds = props.get("kind").and_then(|k| k.get("enum")).unwrap();
    assert_eq!(
        kinds.to_string(),
        r#"["link","button","field","checkbox","radio","select","click","hover","option","tab","menuitem","slider","widget"]"#,
        "{who}: never region (decision 26)"
    );
    assert_eq!(
        props.get("query").and_then(|q| q.get("maxLength")),
        Some(&Value::Number(200.0)),
        "{who}"
    );
}

// Decision 17: the core profile names match on its click and its fill in their descriptions,
// and leaves its schema out, as it leaves out arguments (agent-tools-core behaviour 5), so that a
// fill's match is still sent by a client that checks the schema. Its batch keeps its short
// schema without return.
#[test]
fn core_lists_match_on_click_and_fill_and_not_return() {
    let core = super::core_tools();
    for name in ["vimma_activate", "vimma_fill"] {
        let tool = tool_named(&core, name);
        let d = tool.get("description").unwrap().to_string();
        assert!(d.contains("match"), "{name}: {d}");
        assert!(
            schema_of(&tool).get("additionalProperties").is_none(),
            "{name}: a match is still sent"
        );
    }
    let fill = tool_named(&core, "vimma_fill");
    let item = schema_of(&fill)
        .get("properties")
        .and_then(|p| p.get("fields"))
        .and_then(|f| f.get("items"))
        .unwrap();
    assert!(item.get("additionalProperties").is_none(), "{item}");
    let batch = tool_named(&core, "vimma_batch");
    assert!(
        schema_of(&batch)
            .get("properties")
            .and_then(|p| p.get("return"))
            .is_none(),
        "{batch}"
    );
    assert!(super::CORE_INSTRUCTIONS.contains("by match"));
}

// Behaviour 15: the instructions say when to match, and when to list the page first.
#[test]
fn the_instructions_say_when_to_match() {
    for words in [
        "a search field, a next link or a consent button",
        "list the page first",
    ] {
        assert!(super::INSTRUCTIONS.contains(words), "{words}");
    }
}
