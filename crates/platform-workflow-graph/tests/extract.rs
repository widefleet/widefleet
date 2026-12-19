use platform_workflow_graph::extract;
use serde_json::{Value, json};

fn graph(source: &str, name: &str) -> Result<Value, Box<dyn std::error::Error>> {
    let bytes = extract(source.as_bytes(), [name]).ok_or("missing diagram")?;
    let graphs: Value = serde_json::from_slice(&bytes)?;
    assert_eq!(graphs["format"], 1);
    assert_eq!(graphs["workflows"][0]["class_name"], name);
    Ok(graphs["workflows"][0].clone())
}

#[test]
fn recognizes_bundled_factories_and_never_enters_step_callbacks()
-> Result<(), Box<dyn std::error::Error>> {
    let source = r#"
    throw Error("not executed");
    var f=x=>class extends W {async run(e,s) {
      try {await s.do("build",{},()=>s.do("hidden",fn))}
      catch(err){throw await s.do("record-failure",fn),err}
      finally {await s.sleep(`cooldown`,100)}
    }},b=f(runtime);
    export {b as Build};
    "#;
    assert!(extract(source.as_bytes(), ["b", "f"]).is_none());
    assert_eq!(
        graph(source, "Build")?,
        json!({"class_name":"Build","partial":false,"nodes":[
            {"kind":"try","paths":[
                {"label":"try","nodes":[{"kind":"do","name":"build"}]},
                {"label":"catch","nodes":[{"kind":"do","name":"record-failure"},{"kind":"exit","action":"throw"}]},
                {"label":"finally","nodes":[{"kind":"sleep","name":"cooldown","duration":"100 ms"}]}]}
        ]})
    );
    Ok(())
}

#[test]
fn follows_aliases_closures_helpers_and_inheritance() -> Result<(), Box<dyn std::error::Error>> {
    let source = r#"
        async function load(s) {await s.do("load",fn)}
        class Base {async run(e,s){const a=s;await load(a);}}
        export class Orders extends Base {
            async run(e,step) {
                await super.run(e,step);
                const ask=()=>step["waitForEvent"]("approval",{type:"private"});
                await ask();
                { const step=e.payload; step.do("unrelated",fn) }
                await this.finish(step);
            }
            finish(s){return s.sleepUntil(event.name,42)}
        }
        export class Hidden {run(e,s){s.do("other",fn)}}
    "#;
    assert_eq!(
        graph(source, "Orders")?["nodes"],
        json!([
            {"kind":"do","name":"load"},{"kind":"waitForEvent","name":"approval","eventType":"private"},{"kind":"sleepUntil","name":null,"duration":"42"}
        ])
    );
    Ok(())
}

#[test]
fn distinguishes_parallel_steps_from_awaited_sequences() -> Result<(), Box<dyn std::error::Error>> {
    for group in [
        "await Promise.all([s.do('a',f),s.do('b',f)])",
        "const ctx={step:s}; const a=ctx.step.do('a',f), b=ctx.step.do('b',f); await Promise.all([a,b])",
        "const tasks=[]; tasks.push(s.do('a',f)); tasks.push(s.do('b',f)); await Promise.all(tasks)",
        "const load=async n=>{await s.do(n,f)}; const a=load('a'); const b=load('b'); await Promise.all([a,b])",
        "await Promise.any([s.do('a',f),s.do('b',f)])",
        "await Promise.race([s.do('a',f),s.do('b',f)])",
        "const tasks=[s.do('a',f),s.do('b',f)]; await Promise.all(tasks)",
        "const a=s.do('a',f), b=s.do('b',f); await Promise.allSettled([a,b])",
        "await Promise.all([(async()=>{return s.do('a',f)})(),s.do('b',f)])",
        "await Promise.all([(async()=>{await s.do('a',f)})(),s.do('b',f)])",
    ] {
        let source =
            format!("export class Jobs {{ async run(e,s) {{ {group}; await s.do('done',f) }} }}");
        let g = graph(&source, "Jobs")?;
        let n = &g["nodes"];
        if group.contains("push") {
            assert_eq!(g["partial"], true);
            assert_eq!(n[0]["kind"], "start");
            assert_eq!(n[1]["kind"], "start");
            assert_eq!(n[2]["name"], "done");
        } else {
            let mode = group
                .split("Promise.")
                .nth(1)
                .and_then(|m| m.split('(').next())
                .ok_or("missing mode")?;
            assert_eq!(n[0]["kind"], "parallel", "{group}");
            for (i, name) in ["a", "b"].iter().enumerate() {
                assert_eq!(
                    n[0]["lanes"][i],
                    json!({"starts":0,"resolves":1,"mode":mode,"nodes":[{"kind":"do","name":name}]}),
                    "{group}"
                );
            }
            assert_eq!(n[1]["name"], "done");
            assert_eq!(g["partial"], false, "{group}");
        }
        assert_eq!(occurrences(n), "abdone");
    }
    Ok(())
}

#[test]
fn handles_many_early_returns_without_deep_nesting() -> Result<(), Box<dyn std::error::Error>> {
    let mut source = String::from("export class Decide{run(e,s){if(!e)throw new Error();");
    for i in 0..30 {
        source.push_str(&format!("if(e.x==={i})return s.do('case-{i}',f);"))
    }
    source.push_str("return s.do('other',f);s.do('unreachable',f)}}");
    let g = graph(&source, "Decide")?;
    let nodes = &g["nodes"];
    assert_eq!(nodes.as_array().map(Vec::len), Some(32));
    assert_eq!(nodes[0]["paths"][0]["nodes"][0]["action"], "throw");
    assert_eq!(nodes[30]["paths"][0]["nodes"][0]["name"], "case-29");
    assert_eq!(nodes[30]["paths"][0]["nodes"][1]["action"], "return");
    assert_eq!(nodes[31]["name"], "other");
    assert!(!g.to_string().contains("unreachable"));
    Ok(())
}

#[test]
fn keeps_loops_switches_conditions_and_dynamic_labels() -> Result<(), Box<dyn std::error::Error>> {
    let source = r#"export class Main{async run(e,s){
    for(const i of e.items) await s.do(`item-${i}`,f);
    if(e.flag) await s.sleep("wait",5); else await s.do("start",f);
    switch(e.type){case "secret":return s.do("a",f); default:return s.do("b",f)}
 }}"#;
    let g = graph(source, "Main")?;
    assert_eq!(
        g["nodes"][0]["paths"][0],
        json!({"label":"loop","nodes":[{"kind":"do","name":null,"namePrefix":"item-"}]})
    );
    assert_eq!(g["nodes"][1]["paths"][1]["nodes"][0]["name"], "start");
    assert_eq!(g["nodes"][2]["paths"][1]["label"], "default");
    assert!(!g.to_string().contains("secret"));
    Ok(())
}

#[test]
fn unavailable_or_truncated_analysis_stays_local_to_one_class()
-> Result<(), Box<dyn std::error::Error>> {
    assert!(extract(b"invalid }", ["A"]).is_none());
    assert!(
        extract(
            b"export class A {run(e,s){const unused=()=>s.do('secret',fn);other.do('wrong',fn)}}",
            ["A"]
        )
        .is_none()
    );
    let source = "export class A{run(e,s){unknown(s);return s.do('ok',f)}}";
    assert_eq!(graph(source, "A")?["partial"], true);
    let many = format!(
        "export class B{{run(e,s){{ {} }} }} {source}",
        "s.do('test',f);".repeat(513)
    );
    let graphs: Value =
        serde_json::from_slice(&extract(many.as_bytes(), ["B", "A", "A"]).ok_or("missing A")?)?;
    assert_eq!(graphs["workflows"], json!([graph(source, "A")?]));
    Ok(())
}

#[test]
fn stops_recursive_calls_and_keeps_caller_variables_local() -> Result<(), Box<dyn std::error::Error>>
{
    let source = r#"
        async function visit(s) { step.do("unrelated",fn); await s.do("visit",fn); await visit(s) }
        export class Main {
            async run(e,step) { await visit(step); await this.end(step); }
            end(s) { step.do("unrelated",fn); return s.do("end",fn) }
        }"#;
    let diagram = graph(source, "Main")?;
    assert_eq!(diagram["partial"], true);
    assert_eq!(
        diagram["nodes"],
        json!([{"kind":"call","definition":1,"name":"visit","nodes":[{"kind":"do","name":"visit"}]},{"kind":"do","name":"end"}])
    );
    Ok(())
}

#[test]
fn only_continuing_paths_reach_the_next_step() -> Result<(), Box<dyn std::error::Error>> {
    for (condition, first, second) in [
        (
            "try {await s.do('charge',f)} catch(e) {await s.do('refund',f); throw e}",
            "try",
            "catch",
        ),
        (
            "if(e.ok) {await s.do('charge',f)} else {return s.do('refund',f)}",
            "if",
            "else",
        ),
    ] {
        let source =
            format!("export class Job {{async run(e,s){{ {condition} await s.do('ship',f) }} }}");
        assert_eq!(
            graph(&source, "Job")?["nodes"][0]["paths"],
            json!([
                    {"label":first,"nodes":[{"kind":"do","name":"charge"}]},
                    {"label":second,"nodes":[{"kind":"do","name":"refund"},{"kind":"exit","action":(if first=="try" {"throw"}else{"return"})}]}
            ])
        );
        let graph = graph(&source, "Job")?;
        assert_eq!(graph["nodes"][0]["kind"], first);
        assert_eq!(graph["nodes"][1]["name"], "ship");
    }
    let g = graph(
        "export class Job{run(e,s){if(e.skip){s.do('skip',f);return}else{s.do('charge',f)}s.do('ship',f)}}",
        "Job",
    )?;
    assert_eq!(g["nodes"][1]["nodes"][0]["name"], "ship");
    let g = graph(
        "export class Job{run(e,s){if(e.skip)return s.do('skip',f);else return s.do('stop',f);s.do('never',f)}}",
        "Job",
    )?;
    assert!(!g.to_string().contains("never"));
    Ok(())
}

#[test]
fn marks_untracked_step_values_as_partial() -> Result<(), Box<dyn std::error::Error>> {
    for usage in [
        "notify({s})",
        "const ctx = {step:s}; handle(ctx)",
        "notify([s])",
        "new Mailer(s).send()",
        "this.step = s; this.rest()",
        "notify({steps:wrap(s)})",
    ] {
        let source = format!(
            "function wrap(step){{return {{go:()=>step.do('hidden',f)}}}} export class Job {{ async run(e,s) {{await s.do('a',f); {usage} }} }}"
        );
        let g = graph(&source, "Job")?;
        assert_eq!(g["partial"], true, "{usage}");
        assert_eq!(g["nodes"], json!([{"kind":"do","name":"a"}]));
    }
    let g = graph(
        "function load(step){return step.do('load',f)} export class Job{run(e,s){const a=s;return load(a)}}",
        "Job",
    )?;
    assert_eq!(g["partial"], false);
    Ok(())
}

#[test]
fn finally_runs_before_continuing_and_before_returning() -> Result<(), Box<dyn std::error::Error>> {
    let source = r#"export class Job {async run(e,s){
        try {return await s.do("fetch",f)}
        catch {await s.do("retry",f)}
        finally {await s.do("close",f)}
        await s.do("save",f)
    }}"#;
    let g = graph(source, "Job")?;
    let paths = &g["nodes"][0]["paths"];
    assert_eq!(
        paths[0]["nodes"],
        json!([{"kind":"do","name":"fetch"},{"kind":"exit","action":"return"}])
    );
    assert_eq!(paths[1]["nodes"], json!([{"kind":"do","name":"retry"}]));
    assert_eq!(
        paths[2],
        json!({"label":"finally","nodes":[{"kind":"do","name":"close"}]})
    );
    assert_eq!(g["nodes"][1]["name"], "save");
    Ok(())
}

#[test]
fn allows_bundles_up_to_four_mib() {
    let mut source = b"export class Job{run(e,s){s.do('ok',f)}}".to_vec();
    source.resize(4 * 1024 * 1024, b' ');
    assert!(extract(&source, ["Job"]).is_some());
    source.push(b' ');
    assert!(extract(&source, ["Job"]).is_none());
}

#[test]
fn traces_forwarding_methods_through_contexts_and_destructuring()
-> Result<(), Box<dyn std::error::Error>> {
    let source = r#"
        function adapt(s) {
            return {
                do: (name, config, fn) => s.do(name, config, fn),
                delay(name, ms) { return s.sleep(name, ms) }
            }
        }
        async function start(ctx) {
            const {steps: actions, other} = ctx;
            await actions.do("claim",{},fn);
            other.do("unrelated",fn);
            try {
                await build({actions});
                await ctx.steps.do("publish",{},fn);
            } catch (e) {
                await ctx.steps.do("record failure",{},fn);
                throw e;
            }
        }
        async function build({actions}) {
            await actions.delay("backoff",100);
            await actions.do("build",{},()=>actions.do("hidden",{},fn));
        }
        export class Job { run(e, step) {
            const context = {steps: adapt(step), other: e.payload};
            return start(context);
        }}
    "#;
    assert_eq!(
        graph(source, "Job")?,
        json!({
            "class_name":"Job", "partial":false,
            "nodes":[{"kind":"call","definition":2,"name":"start","nodes":[{"kind":"do","name":"claim"},{"kind":"try","paths":[
                {"label":"try","nodes":[{"kind":"call","definition":1,"name":"build","nodes":[{"kind":"sleep","name":"backoff","duration":"100 ms"},{"kind":"do","name":"build"}]},{"kind":"do","name":"publish"}]},
                {"label":"catch","nodes":[{"kind":"do","name":"record failure"},{"kind":"exit","action":"throw"}]}
            ]}]}]
        })
    );
    Ok(())
}

#[test]
fn tracks_only_bound_step_properties() -> Result<(), Box<dyn std::error::Error>> {
    let source = r#"
        const wrap = x => ({run: name => x.do(name, fn)});
        function use(ctx) {ctx.other.run("wrong"); return ctx.job.run("real");}
        export class Job {async run(e,s){
            await use({job:wrap(s),other:wrap(e)});
            const {step:a}={step:s};
            await a.waitForEvent("ready",config);
            const ctx={step:s,step:e};
            ctx.step.do("overwritten",fn);
        }}"#;
    assert_eq!(
        graph(source, "Job")?["nodes"],
        json!([
            {"kind":"do","name":"real"},{"kind":"waitForEvent","name":"ready"}
        ])
    );
    Ok(())
}

#[test]
fn dynamic_labels_only_include_the_literal_prefix() -> Result<(), Box<dyn std::error::Error>> {
    let source = r#"export class Job {async run(e,s){
        const label = `update ${e.secret} private suffix`;
        await s.do(label, f);
        await s.sleep(`${e.delay}`, 10);
        { const label = e.event; await s.waitForEvent(label, config); }
    }}"#;
    assert_eq!(
        graph(source, "Job")?["nodes"],
        json!([
            {"kind":"do","name":null,"namePrefix":"update "},
            {"kind":"sleep","name":null,"duration":"10 ms"},
            {"kind":"waitForEvent","name":null}
        ])
    );
    Ok(())
}

#[test]
fn marks_steps_captured_by_external_callbacks_as_partial() -> Result<(), Box<dyn std::error::Error>>
{
    for usage in [
        "await retry(() => s.do('charge',f))",
        "lib.run({work: () => s.do('charge',f)})",
        "const work = () => s.do('charge',f); lib.run([work])",
        "new Client(() => s.do('charge',f))",
        "lib.run(...[() => s.do('charge',f)])",
        "const fn=()=>s.do('charge',f); await fn.call(null)",
        "const fn=()=>s.do('charge',f); await fn.apply(null,[])",
        "class T {go(){return s.do('charge',f)}} await new T().go()",
        "await each(e.items, async i => {await s.do('charge',f)})",
        "const work = () => s.do('charge',f); lib.run(work)",
        "await e.ready.then(function() {return s.do('charge',f)})",
    ] {
        let source = format!(
            "function retry(fn){{return fn()}} export class Job {{async run(e,s){{await s.do('a',f); {usage} }} }}"
        );
        let g = graph(&source, "Job")?;
        assert_eq!(g["partial"], true, "{usage}");
        assert_eq!(occurrences(&g["nodes"]), "a", "{usage}");
    }
    let g = graph(
        "export class Job {run(e,s){s.do('a',f); each(e.items, s => s.do('unrelated',f))}}",
        "Job",
    )?;
    assert_eq!(g["partial"], false);
    Ok(())
}

#[test]
fn loop_exits_skip_the_remaining_iteration() -> Result<(), Box<dyn std::error::Error>> {
    for exit in ["break", "continue"] {
        for condition in [
            format!("if (i.skip) {{s.do('skip',f);{exit}}}"),
            format!("try {{s.do('check',f)}} catch {{s.do('skip',f);{exit}}}"),
        ] {
            let source = format!(
                "export class Job{{run(e,s){{for (const i of e.items) {{{condition} s.do('process',f)}} s.do('done',f)}}}}"
            );
            let g = graph(&source, "Job")?;
            let body = &g["nodes"][0]["paths"][0]["nodes"];
            let skip = usize::from(condition.starts_with("try"));
            let nodes = &body[0]["paths"][skip]["nodes"];
            assert_eq!(nodes[0]["nodes"][0]["name"], "skip");
            assert_eq!(nodes[1]["action"], exit);
            assert_eq!(body[1]["nodes"][0]["name"], "process");
            assert_eq!(g["nodes"][1]["nodes"][0]["name"], "done");
            assert_eq!(g["partial"], false);
        }
    }
    Ok(())
}

#[test]
fn else_if_returns_do_not_rejoin_the_next_step() -> Result<(), Box<dyn std::error::Error>> {
    let source = "export class Job{run(e,s){if(e.a){return s.do('x',f)}else if(e.b){return s.do('y',f)}s.do('z',f)}}";
    let g = graph(source, "Job")?;
    let rest = &g["nodes"][0]["paths"][1]["nodes"];
    assert_eq!(rest.as_array().map(Vec::len), Some(1));
    assert_eq!(rest[0]["paths"][0]["nodes"][0]["name"], "y");
    assert_eq!(rest[0]["paths"][0]["nodes"][1]["action"], "return");
    assert_eq!(g["nodes"][1]["nodes"][0]["name"], "z");
    assert_eq!(g["partial"], false);
    Ok(())
}

// Read lexical occurrences, including starts. Never reconstruct possible
// execution paths from a structure diagram.
fn occurrences(nodes: &Value) -> String {
    nodes
        .as_array()
        .into_iter()
        .flatten()
        .map(|n| match n["kind"].as_str() {
            Some("parallel") => n["lanes"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|p| occurrences(&p["nodes"]))
                .collect(),
            Some("if" | "switch" | "chain" | "loop" | "map" | "try") => n["paths"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|p| occurrences(&p["nodes"]))
                .collect(),
            Some("start" | "call") => occurrences(&n["nodes"]),
            Some("wait" | "exit" | "barrier") => String::new(),
            _ => n["name"].as_str().unwrap_or("?").to_owned(),
        })
        .collect()
}

#[test]
fn nested_exits_never_duplicate_the_continuation() -> Result<(), Box<dyn std::error::Error>> {
    for (body, steps, exits) in [
        (
            "if(e.a){if(e.b)return s.do('x',f);s.do('y',f)}",
            "xyz",
            "return",
        ),
        (
            "switch(e.a){case 1:s.do('a',f);case 2:s.do('b',f);break;default:return s.do('c',f)}",
            "abcz",
            "fallthrough break return",
        ),
        (
            "try{if(e.a)throw e;s.do('a',f);throw e}catch{s.do('b',f)}",
            "abz",
            "throw",
        ),
        ("for(const i of s.do('a',f)){s.do('b',f)}", "abz", ""),
        (
            "try{return s.do('a',f)}finally{s.do('b',f)}",
            "ab",
            "return",
        ),
        ("switch(e.a){default:s.do('a',f);break}", "az", ""),
        (
            "for(let step=s;e.ready;){step.do('x',f);break}",
            "xz",
            "break",
        ),
        ("switch(e.a){case 1:throw s.do('x',f)}", "xz", "throw"),
        (
            "try{return s.do('a',f)}catch{s.do('c',f)}finally{throw e}",
            "ac",
            "return throw",
        ),
        (
            "do {s.do('a',f);if(e.a)break;s.do('b',f)}while(e.b)",
            "abz",
            "break",
        ),
        (
            "for(const i of e.items){if(i.skip)return s.do('x',f);s.do('y',f)}",
            "xyz",
            "return",
        ),
        (
            "try{if(e.a)throw e;s.do('a',f)}catch{if(e.b)return s.do('b',f);s.do('c',f)}finally{s.do('d',f)}",
            "abcdz",
            "throw return",
        ),
        (
            "try{for(const i of e.items){s.do('a',f);break} s.do('b',f)}finally{s.do('c',f)}",
            "abcz",
            "break",
        ),
        (
            "outer:for(const i of e.items){try{if(i.skip){s.do('a',f);continue outer} s.do('b',f)}finally{s.do('c',f)}s.do('d',f)}",
            "abcdz",
            "continue",
        ),
        (
            "try{try{if(e.a)return s.do('a',f);s.do('b',f)}finally{s.do('c',f)}}finally{s.do('d',f)}",
            "abcdz",
            "return",
        ),
    ] {
        let source = format!("export class Job{{run(e,s){{ {body} s.do('z',f) }} }}");
        let g = graph(&source, "Job")?;
        assert_eq!(occurrences(&g["nodes"]), steps, "{body}");
        assert_eq!(
            g["partial"],
            body.contains("outer:") || body.contains("of s.do(") || body.contains("throw s.do("),
            "{body}"
        );
        for action in exits.split_whitespace() {
            assert!(g.to_string().contains(action), "{body}");
        }
    }
    Ok(())
}

#[test]
fn helper_returns_are_scoped_to_the_helper() -> Result<(), Box<dyn std::error::Error>> {
    let source="async function work(e,s){if(e.a){if(e.b)return s.do('a',f);await s.do('b',f)}await s.do('c',f)}
        export class Job{async run(e,s){await work(e,s);await s.do('d',f)}}";
    let g = graph(source, "Job")?;
    assert_eq!(occurrences(&g["nodes"]), "abcd");
    assert_eq!(g["nodes"][0]["kind"], "call");
    assert_eq!(g["nodes"][1]["name"], "d");
    Ok(())
}

#[test]
fn independent_branches_share_their_tail() -> Result<(), Box<dyn std::error::Error>> {
    let mut source = String::from("export class Job{run(e,s){");
    for i in 0..32 {
        source.push_str(&format!(
            "switch(e.f{i}){{case true:s.do('x{i}',f);break;default:break;}}"
        ));
    }
    source.push_str("s.do('done',f)}}");
    let g = graph(&source, "Job")?;
    assert_eq!(g["nodes"].as_array().map(Vec::len), Some(33));
    assert_eq!(g["nodes"][32]["nodes"][0]["name"], "done");
    assert_eq!(g.to_string().matches("done").count(), 1);
    Ok(())
}

#[test]
fn distinguishes_step_bindings_in_loops_catches_and_closures()
-> Result<(), Box<dyn std::error::Error>> {
    let source = r#"export class Job {async run(e, step) {
        const save = () => step.do("save", f);
        for (const step of e.items) await step.do("unrelated", f);
        try { await step.do("load", f) }
        catch (step) { step.do("unrelated", f) }
        { const step = e.logger; await save() }
    }}"#;
    let g = graph(source, "Job")?;
    assert_eq!(g["partial"], false);
    assert_eq!(
        g["nodes"],
        json!([{"kind":"try","paths":[{"label":"try","nodes":[{"kind":"do","name":"load"}]},{"label":"catch","nodes":[]}]},{"kind":"do","name":"save"}])
    );
    Ok(())
}

#[test]
fn resolves_step_labels_in_their_lexical_scope() -> Result<(), Box<dyn std::error::Error>> {
    let source = r#"export class Job {async run(e, step) {
        const label = `outer`;
        try { e.load() } catch (label) { await step.do(label, f) }
        await step.do(label, f)
    }}"#;
    let g = graph(source, "Job")?;
    assert_eq!(
        g["nodes"][0]["paths"][1]["nodes"][0],
        json!({"kind":"do","name":null})
    );
    assert_eq!(g["nodes"][1]["name"], "outer");
    Ok(())
}

#[test]
fn marks_shadowed_helpers_and_reassigned_steps_as_partial() -> Result<(), Box<dyn std::error::Error>>
{
    for usage in [
        "const notify = e.notify; notify(step)",
        "let alias = step; alias = e.logger; alias.do('unrelated', f)",
        "var alias = step; var alias = e.logger; alias.do('unrelated', f)",
        "let save = () => step.do('unrelated', f); save = e.save; save()",
        "send(step)",
    ] {
        let source = format!(
            "function notify(s) {{s.do('unrelated', f)}}
             let send = s => s.do('unrelated', f);
             send = external;
             export class Job {{ async run(e, step) {{await step.do('start', f); {usage} }} }}"
        );
        let g = graph(&source, "Job")?;
        assert_eq!(g["nodes"], json!([{"kind":"do","name":"start"}]), "{usage}");
        assert_eq!(g["partial"], true, "{usage}");
    }
    Ok(())
}

#[test]
fn visits_eager_expressions_in_order_without_running_callbacks()
-> Result<(), Box<dyn std::error::Error>> {
    let source = r#"class WorkerJob {async run(e, s) {
        const callback = () => s.do('hidden', f);
        const key = `id-${await s.do('a',f)}`;
        const payload = { [await s.do('b', f)]: [...await s.do('c', f)] };
        new Client(...await s.do('d', f));
        await import(await s.do('e',f));
        send(...await s.do('f',callback));
        await s.do('g', { retries: await s.do('h',f) }, () => s.do('hidden',f));
    }} export { WorkerJob as Job }"#;
    let g = graph(source, "Job")?;
    assert_eq!(occurrences(&g["nodes"]), "abcdefhg");
    assert_eq!(g["partial"], false);
    Ok(())
}

#[test]
fn preserves_optional_access_and_conditional_defaults() -> Result<(), Box<dyn std::error::Error>> {
    for usage in [
        "const x = (await s.do('a', f))?.[await s.do('b', f)]",
        "e[await s.do('a',f)] ??= await s.do('b', f)",
        "e.items.map(x => x, await s.do('a',f)); e.ready &&= await s.do('b', f)",
        "const {x = s.do('b', f)} = await s.do('a', f)",
        "let x; ({x = s.do('b', f)} = await s.do('a', f))",
        "let x; [x = s.do('b', f)] = await s.do('a', f)",
        "await s.do('a',f); e.save?.(await s.do('b',f))",
    ] {
        let source =
            format!("export class Job {{async run(e,s){{ {usage}; await s.do('c',f) }} }}");
        let g = graph(&source, "Job")?;
        assert_eq!(occurrences(&g["nodes"]), "abc", "{usage}");
        assert_eq!(g["nodes"][1]["paths"][1]["label"], "skip", "{usage}");
        assert_eq!(g["partial"], usage.contains("x = s.do("), "{usage}");
    }
    Ok(())
}

#[test]
fn uses_only_local_exports_and_the_global_promise_for_parallel_calls()
-> Result<(), Box<dyn std::error::Error>> {
    let source = r#"class Job {run(e,s) {
        const Promise = e.client;
        Promise.all([s.do('a', f), s.do('b', f)])
    }}
    export { Job as Local };
    export { Job } from './remote.js';"#;
    assert!(extract(source.as_bytes(), ["Job"]).is_none());
    let g = graph(source, "Local")?;
    assert_eq!(occurrences(&g["nodes"]), "ab");
    assert_eq!(g["partial"], true);
    assert!(!g.to_string().contains("mode"));
    Ok(())
}

#[test]
fn awaited_arguments_do_not_start_parallel_steps() -> Result<(), Box<dyn std::error::Error>> {
    for usage in [
        "const a=s.do('a',f); const result=await a; const b=s.do('b',f)",
        "await s.do('a',await e.options(),f); await s.do('b',f)",
        "const x=JSON.parse(await s.do('a',f)); const y=JSON.parse(await s.do('b',f))",
        "await Promise.all([await s.do('a',f),await s.do('b',f)])",
        "await Promise.all([JSON.parse(await s.do('a',f)),JSON.parse(await s.do('b',f))])",
        "const label='a'; const x=s.do(label,f); await x; const y=s.do('b',f)",
    ] {
        let source = format!("export class Job {{async run(e,s){{ {usage} }} }}");
        let g = graph(&source, "Job")?;
        assert_eq!(occurrences(&g["nodes"]), "ab", "{usage}");
        assert_eq!(g["partial"], false);
    }
    Ok(())
}

#[test]
fn helper_throws_reach_the_callers_handler_and_returns_resume()
-> Result<(), Box<dyn std::error::Error>> {
    for (usage, want) in [
        ("await pay(s); s.do('c',f)", "abc"),
        ("const x=await pay(s); s.do('c',f)", "abc"),
        ("try{await pay(s);s.do('c',f)}catch{s.do('d',f)}", "abcd"),
        ("try{await pay(s)}finally{s.do('d',f)}s.do('c',f)", "abdc"),
        ("await relay(s);s.do('c',f)", "abc"),
        (
            "const payLocal=async()=>{await pay(s)};await payLocal();s.do('c',f)",
            "abc",
        ),
    ] {
        let source = format!("async function pay(p){{const r=await p.do('a',f);if(r.ok)return;await p.do('b',f);throw r}}
            async function relay(p){{return pay(p)}} export class Job {{async run(e,s){{ {usage} }} }}");
        let g = graph(&source, "Job")?;
        assert_eq!(occurrences(&g["nodes"]), want, "{usage} {g}");
        for marker in ["call", "return", "throw"] {
            assert!(g.to_string().contains(marker));
        }
        assert_eq!(g["partial"], false, "{usage}");
    }
    Ok(())
}

#[test]
fn retains_exceptional_exits_inside_expressions_and_finalizers()
-> Result<(), Box<dyn std::error::Error>> {
    for usage in [
        "const x=JSON.parse(await pay(s)); s.do('c',f)",
        "pay(s); s.do('c',f)",
        "try{try{return s.do('a',f)}catch{s.do('b',f)}finally{throw e}}catch{s.do('c',f)}s.do('d',f)",
    ] {
        let source = format!(
            "async function pay(p){{await p.do('a',f);throw 0}}
            export class Job {{async run(e,s){{ {usage} }} }}"
        );
        assert!(
            graph(&source, "Job")?.to_string().contains("throw"),
            "{usage}"
        );
    }
    Ok(())
}

#[test]
fn inherited_methods_dispatch_on_the_exported_class() -> Result<(), Box<dyn std::error::Error>> {
    let source = r#"
        class Base {
            async run(e, s) { await this.prepare(s); await s.do("finish", f) }
            prepare(s) { return s.do("base", f) }
        }
        export class Job extends Base {
            async prepare(s) { await super.prepare(s); await s.do("custom", f) }
        }
    "#;
    let g = graph(source, "Job")?;
    assert_eq!(
        g["nodes"],
        json!([
            {"kind":"call","definition":1,"name":"prepare","nodes":[{"kind":"do","name":"base"}, {"kind":"do","name":"custom"}]}, {"kind":"do","name":"finish"}
        ])
    );
    assert_eq!(g["partial"], false);
    Ok(())
}

#[test]
fn resolves_fixed_names_through_helper_parameters() -> Result<(), Box<dyn std::error::Error>> {
    let source = r#"
        const LABEL = "charge";
        function record(s, name) { return s.do(name, f) }
        export class Job { async run(e,s) {
            const exec = (name, fn) => s.do(name, opts, fn);
            await exec(LABEL, f);
            await exec("refund", f);
            await record(s, "finish");
            await exec(e.name, f);
            await exec(...e.args, "unknown");
            const rename = name => { name = e.other; return s.do(name, f) };
            await rename("original");
        }}
    "#;
    let g = graph(source, "Job")?;
    assert_eq!(
        g["nodes"],
        json!([
            {"kind":"do","name":"charge"}, {"kind":"do","name":"refund"},
            {"kind":"do","name":"finish"}, {"kind":"do","name":null},
            {"kind":"do","name":null}, {"kind":"do","name":null}
        ])
    );
    assert_eq!(g["partial"], false);
    Ok(())
}

#[test]
fn groups_started_promises_across_chains_and_helpers() -> Result<(), Box<dyn std::error::Error>> {
    let source = r#"async function load(s) {await s.do('a',f); await s.do('b',f)}
        export class Job {async run(e,s){
            const timeout=s.sleep('timeout',10);
            const event=s.waitForEvent('event',{}).then(x=>x.payload);
            const work=load(s);
            await Promise.race([event,timeout,work]);
            await s.do('done',f)
        }}"#;
    let g = graph(source, "Job")?;
    let n = &g["nodes"];
    assert_eq!(occurrences(n), "timeouteventabdone");
    let lanes = n[0]["lanes"].as_array().ok_or("no lanes")?;
    assert_eq!(lanes.len(), 3);
    assert!(
        lanes
            .iter()
            .all(|l| l["mode"] == "race" && l["starts"] == 0 && l["resolves"] == 1)
    );
    assert_eq!(occurrences(&lanes[2]["nodes"]), "ab");
    assert_eq!(n[1]["name"], "done");
    assert_eq!(g["partial"], false);
    Ok(())
}

#[test]
fn awaiting_a_step_argument_does_not_await_the_step() -> Result<(), Box<dyn std::error::Error>> {
    for usage in [
        "const a=s.do(`item ${await e.id()}`,f); const b=s.do('b',f); await Promise.all([a,b])",
        "await Promise.all([s.do(`item ${await e.id()}`,f),s.do('b',f)])",
    ] {
        let source =
            format!("export class Job {{async run(e,s){{ {usage}; await s.do('done',f) }} }}");
        let g = graph(&source, "Job")?;
        let n = &g["nodes"];
        assert_eq!(n[0]["lanes"][0]["nodes"][0]["namePrefix"], "item ");
        assert_eq!(n[0]["lanes"][1]["nodes"][0]["name"], "b");
        assert_eq!(n[0]["lanes"][0]["mode"], "all");
        assert_eq!(n[1]["name"], "done");
        assert_eq!(g["partial"], false);
    }
    let g = graph(
        "export class Job {async run(e,s){
        const a=s.do('a',await s.do('options',f),f);
        const b=s.do('b',f);
        await Promise.all([a,b])
    }}",
        "Job",
    )?;
    assert_eq!(g["nodes"][0]["name"], "options");
    assert_eq!(g["nodes"][1]["lanes"][0]["mode"], "all");
    assert_eq!(occurrences(&g["nodes"]), "optionsab");
    assert_eq!(g["partial"], false);
    Ok(())
}

#[test]
fn marks_do_while_without_an_empty_bypass() -> Result<(), Box<dyn std::error::Error>> {
    let g = graph(
        "export class Job {async run(e,s){
        do {await s.do('poll',f);await s.sleep('wait',10)} while(e.more);
        await s.do('done',f)
    }}",
        "Job",
    )?;
    assert_eq!(
        g["nodes"][0]["paths"],
        json!([
            {"label":"loop","nodes":[{"kind":"do","name":"poll"},{"kind":"sleep","name":"wait","duration":"10 ms"}]}
        ])
    );
    assert_eq!(occurrences(&g["nodes"]), "pollwaitdone");
    assert_eq!(g["partial"], false);
    Ok(())
}

#[test]
fn keeps_guards_in_aliased_local_helpers_after_work_started()
-> Result<(), Box<dyn std::error::Error>> {
    let g = graph(
        "export class Job {async run(e,s){
        const check=async()=>{if(!e.ok) throw e; await s.do('b',f)};
        const alias=check;
        class Unrelated { go(s){return s.do('ignore', f)} }
        await s.do('a',f); await alias(); await s.do('z',f)
    }}",
        "Job",
    )?;
    assert_eq!(occurrences(&g["nodes"]), "abz");
    assert_eq!(g["partial"], false);
    Ok(())
}

#[test]
fn keeps_staggered_waits_and_early_do_while_exits_local() -> Result<(), Box<dyn std::error::Error>>
{
    let g = graph(
        "export class Job {async run(e,s){
        const started=s.do('a',f); await s.do('b',f); await started
    }}",
        "Job",
    )?;
    assert_eq!(g["nodes"][0]["kind"], "parallel");
    assert_eq!(g["nodes"][0]["lanes"][0]["resolves"], 2);
    assert_eq!(g["nodes"][0]["lanes"][1]["nodes"][0]["name"], "b");
    assert_eq!(g["nodes"][0]["lanes"][1]["resolves"], 1);
    assert_eq!(g["partial"], false);
    let g = graph(
        "export class Job {async run(e,s){
        do {await s.do('a',f);if(e.done)return;await s.do('b',f)} while(e.more);
        await s.do('z',f)
    }}",
        "Job",
    )?;
    assert_eq!(occurrences(&g["nodes"]), "abz");
    assert_eq!(g["partial"], false);
    Ok(())
}

#[test]
fn joins_reference_their_actual_bindings() -> Result<(), Box<dyn std::error::Error>> {
    for (body, expected) in [
        (
            "const a=s.do('a',f); await e.id(); const b=s.do('b',f); await Promise.all([a,b])",
            json!([["a", 0, 2, "all"], ["", 0, 1, "work"], ["b", 1, 2, "all"]]),
        ),
        (
            "const a=s.do('a',f); const alias=a; const tasks=[alias,s.do('b',f)]; await Promise.allSettled(tasks)",
            json!([["a", 0, 1, "allSettled"], ["b", 0, 1, "allSettled"]]),
        ),
        (
            "const a=s.do('a',f); {const a=s.do('b',f); await a} await a",
            json!([["a", 0, 2, "await"], ["b", 0, 1, "await"]]),
        ),
        (
            "const a=s.do('a',f), b=s.do('b',f); await a; await s.do('c',f); await b",
            json!([
                ["a", 0, 1, "await"],
                ["b", 0, 3, "await"],
                ["c", 1, 2, "work"]
            ]),
        ),
    ] {
        let g = graph(
            &format!("export class Job{{async run(e,s){{{body}}}}}"),
            "Job",
        )?;
        let lanes = g["nodes"][0]["lanes"].as_array().ok_or("no lanes")?;
        let rows: Vec<_> = lanes
            .iter()
            .map(|l| {
                json!([
                    occurrences(&l["nodes"]),
                    l["starts"],
                    l["resolves"],
                    l["mode"]
                ])
            })
            .collect();
        assert_eq!(json!(rows), expected, "{body}");
        assert_eq!(g["partial"], false);
    }
    Ok(())
}

#[test]
fn opaque_consumers_never_invent_an_await() -> Result<(), Box<dyn std::error::Error>> {
    for usage in [
        "await external(a,b)",
        "const p=e.ok?a:b; await p",
        "const tasks=[a,b];tasks.pop();await Promise.all(tasks)",
    ] {
        let g = graph(
            &format!(
                "export class Job{{async run(e,s){{const a=s.do('a',f), b=s.do('b',f); {usage}; await s.do('c',f)}}}}"
            ),
            "Job",
        )?;
        assert_eq!(g["partial"], true, "{usage}");
        assert_eq!(occurrences(&g["nodes"]), "abc");
        assert_eq!(g["nodes"][0]["kind"], "start");
        assert_eq!(g["nodes"][1]["kind"], "start");
        assert_eq!(g["nodes"][2]["name"], "c");
    }
    Ok(())
}

#[test]
fn minified_returns_keep_the_last_promises_identity() -> Result<(), Box<dyn std::error::Error>> {
    let a = graph(
        "export class Job{async run(e,s){await s.do('a',f);return s.do('b',f)}}",
        "Job",
    )?;
    let b = graph(
        "export class Job{async run(e,s){return await s.do('a',f),s.do('b',f)}}",
        "Job",
    )?;
    assert_eq!(a, b);
    assert_eq!(
        a["nodes"],
        json!([{"kind":"do","name":"a"},{"kind":"do","name":"b"}])
    );
    Ok(())
}

#[test]
fn switch_exits_distinguish_break_from_aborting_the_workflow()
-> Result<(), Box<dyn std::error::Error>> {
    for (arm, tail) in [
        ("return s.do('a',f)", false),
        ("throw await s.do('a',f)", false),
        ("await s.do('a',f)", false),
        ("await s.do('a',f);break", true),
        ("if(e.stop)break;return s.do('a',f)", true),
    ] {
        let g = graph(
            &format!(
                "export class Job{{async run(e,s){{switch(e.kind){{case 1:{arm};default:return s.do('b',f)}}await s.do('tail',f)}}}}"
            ),
            "Job",
        )?;
        assert_eq!(g["nodes"][0]["kind"], "switch");
        assert_eq!(g["nodes"][0]["terminal"] == true, !tail);
        assert_eq!(occurrences(&g["nodes"]).contains("tail"), tail);
    }
    Ok(())
}

#[test]
fn tracks_chained_callbacks_and_keeps_reused_inputs() -> Result<(), Box<dyn std::error::Error>> {
    let g = graph(
        "export class Job{async run(e,s){const a=s.do('a',f);await a.then(()=>s.do('b',f)).catch(()=>s.do('c',f)).finally(()=>s.do('d',f));await a}}",
        "Job",
    )?;
    assert_eq!(occurrences(&g["nodes"]), "abcd");
    assert_eq!(g["partial"], false);
    assert_eq!(g["nodes"][0]["kind"], "start");
    assert_eq!(g["nodes"][1]["ids"][0], g["nodes"][0]["id"]);
    assert_eq!(g["nodes"][5]["ids"][0], g["nodes"][0]["id"]);
    for (i, key) in ["then", "catch", "finally"].iter().enumerate() {
        assert_eq!(g["nodes"][i + 2]["paths"][0]["label"], *key);
    }
    Ok(())
}

#[test]
fn static_lists_are_specialized_without_executing_code() -> Result<(), Box<dyn std::error::Error>> {
    let g = graph(
        "export class Job{async run(e,s){const names=['a','b'];for(const n of names)await s.do(n,f);await Promise.all(['c','d'].map(n=>s.do(n,f)));for(const n of [])await s.do('never',f)}}",
        "Job",
    )?;
    assert_eq!(occurrences(&g["nodes"]), "abcd");
    assert_eq!(g["nodes"][2]["kind"], "parallel");
    let g = graph(
        "export class Job{async run(e,s){const names=['private'];names.pop();for(const n of names)await s.do(n,f)}}",
        "Job",
    )?;
    assert!(!g.to_string().contains("private"));
    Ok(())
}

#[test]
fn preserves_nested_concurrent_lanes_and_opaque_await_boundaries()
-> Result<(), Box<dyn std::error::Error>> {
    let g=graph("export class Job{async run(e,s){
      const first=async()=>{const a=s.do('a',f),b=s.do('b',f);await s.waitForEvent('c',{type:'approve',timeout:'1 hour'});await s.do('d',f);return Promise.all([a,b])};
      const second=async()=>Promise.all([s.do('e',f),s.do('f',f)]);
      await Promise.all([first(),second()]);await s.sleep('g',1000)
    }}","Job")?;
    assert_eq!(occurrences(&g["nodes"]), "abcdefg");
    let first = &g["nodes"][0]["lanes"][0]["nodes"][0];
    assert_eq!(first["name"], "first");
    let lanes = &first["nodes"][0]["lanes"];
    assert_eq!(lanes[0]["resolves"], 3);
    assert_eq!(lanes[2]["nodes"][0]["eventType"], "approve");
    assert_eq!(lanes[3]["starts"], 1);
    assert_eq!(g["nodes"][1]["duration"], "1000 ms");
    Ok(())
}

#[test]
fn keeps_call_site_arguments_and_only_public_step_options() -> Result<(), Box<dyn std::error::Error>>
{
    let g=graph("async function task(s,n){await s.do(n,{retries:{limit:3,delay:'2 seconds',backoff:'linear'},timeout:1000,other:'secret'},f);await s.sleep('pause',10)}
    export class Job{async run(e,s){await task(s,'one');await task(s,'two');await task(s,'one');if(e.token==='secret')return s.do('stop',f)}}","Job")?;
    let n = &g["nodes"];
    assert_ne!(n[0]["definition"], n[1]["definition"]);
    assert_eq!(n[2], json!({"kind":"ref","definition":n[0]["definition"]}));
    assert_eq!(
        n[0]["nodes"][0],
        json!({"kind":"do","name":"one","retries":3,"delay":"2 seconds","backoff":"linear","timeout":"1000 ms"})
    );
    assert_eq!(n[1]["nodes"][0]["name"], "two");
    assert!(!g.to_string().contains("secret"));
    Ok(())
}

#[test]
fn distinguishes_discarded_calls_from_lost_task_values() -> Result<(), Box<dyn std::error::Error>> {
    for usage in [
        "let p; try { p = s.do('a',f); await s.do('b',f) } finally { await p }",
        "const p = e.x ? s.do('a',f) : s.do('b',f); await s.do('c',f); await p",
        "this.pending = s.do('a',f); await this.pending",
        "const jobs={};jobs[e.n]=s.do('a',f);await jobs[e.n]",
        "function* gen(s){yield s.do('a',f)} for(const p of gen(s))await p",
        "return e.x && s.do('a',f)",
        "await s?.do('a',f)",
        "const x = s.do('a',f).promise;await x",
    ] {
        let g = graph(
            &format!("export class Job{{async run(e,s){{{usage}}}}}"),
            "Job",
        )?;
        assert_eq!(g["partial"], true, "{usage} {g}");
    }
    for usage in ["s.do('a',f)", "void s.do('a',f)", "s.do('a',f),void 0"] {
        let g = graph(
            &format!("export class Job{{async run(e,s){{{usage}}}}}"),
            "Job",
        )?;
        assert_eq!(g["partial"], false, "{usage}");
        assert_eq!(g["nodes"][0]["kind"], "start");
    }
    Ok(())
}

#[test]
fn keeps_conditional_waits_inside_a_helper() -> Result<(), Box<dyn std::error::Error>> {
    let g = graph(
        "export class Job{async run(e,s){const p=s.do('a',f); const join=async()=>{if(e.x) await p}; await join()}}",
        "Job",
    )?;
    let n = &g["nodes"];
    assert_eq!(n[0]["kind"], "start");
    let wait = &n[1]["nodes"][0]["paths"][0]["nodes"][0];
    assert_eq!(wait["kind"], "wait");
    assert_eq!(wait["ids"][0], n[0]["id"]);
    assert_eq!(g["partial"], false);
    Ok(())
}

#[test]
fn tracks_joins_of_mapped_tasks_but_not_for_each() -> Result<(), Box<dyn std::error::Error>> {
    for usage in [
        "await Promise.all(e.items.map(i=>s.do(`item-${i}`,f)))",
        "const tasks=e.items.map(async i=>{await s.do('work',f)});await Promise.all(tasks)",
    ] {
        let g = graph(
            &format!("export class Job{{async run(e,s){{{usage};await s.do('end',f)}}}}"),
            "Job",
        )?;
        assert_eq!(g["partial"], false, "{usage}");
        let lane = &g["nodes"][0]["lanes"][0];
        assert_eq!(lane["mode"], "all");
        assert_eq!(lane["nodes"][0]["kind"], "map");
        assert_eq!(g["nodes"][1]["name"], "end");
    }
    let g = graph(
        "export class Job{async run(e,s){e.items.forEach(async i=>await s.do('work',f))}}",
        "Job",
    )?;
    assert_eq!(g["partial"], true);
    assert_eq!(g["nodes"][0]["kind"], "map");
    Ok(())
}

#[test]
fn respects_top_level_mutations_during_specialization() -> Result<(), Box<dyn std::error::Error>> {
    let g = graph(
        "const names=['a','b'];names.push('c');export class Job{async run(e,s){for(const n of names)await s.do(n,f)}}",
        "Job",
    )?;
    assert_eq!(g["nodes"][0]["kind"], "loop");
    for mutation in ["if (globalThis.x) h=other", "(()=>{h=other})()"] {
        let g = graph(
            &format!(
                "let h=async s=>s.do('a',f);{mutation};export class Job{{async run(e,s){{await h(s);await s.do('z',f)}}}}"
            ),
            "Job",
        )?;
        assert_eq!(g["partial"], true);
        assert_eq!(occurrences(&g["nodes"]), "z");
    }
    Ok(())
}

#[test]
fn only_an_awaited_unconditional_throw_ends_the_caller() -> Result<(), Box<dyn std::error::Error>> {
    for (usage, want) in [
        ("await fail(s);await s.do('z',f)", "a"),
        ("fail(s);await s.do('z',f)", "az"),
        (
            "try{await fail(s);await s.do('z',f)}catch{await s.do('b',f)}",
            "ab",
        ),
        ("await maybe(s);await s.do('z',f)", "az"),
    ] {
        let g = graph(
            &format!(
                "async function fail(s){{await s.do('a',f);throw Error()}}
        async function maybe(s){{if(ok)return;await s.do('a',f);throw Error()}}
        export class Job{{async run(e,s){{{usage}}}}}"
            ),
            "Job",
        )?;
        assert_eq!(occurrences(&g["nodes"]), want, "{usage}");
        if want == "a" {
            assert_eq!(g["nodes"][0]["terminal"], true);
        }
    }
    Ok(())
}
