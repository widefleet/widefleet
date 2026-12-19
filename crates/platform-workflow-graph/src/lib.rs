//! Static diagrams for bundled ES modules. Project only workflow metadata,
//! never source slices, arbitrary option objects or callback bodies.
mod flow;
mod schedule;

use oxc_allocator::Allocator;
use oxc_ast::ast::{Class, ClassElement, Declaration, Expression, Function, Statement};
use oxc_ast_visit::VisitJs;
use oxc_parser::{ParseOptions, Parser};
use oxc_semantic::{Scoping, SemanticBuilder, SymbolId};
use oxc_span::{GetSpan, SourceType};
use serde::Serialize;
use std::collections::BTreeSet;

type Nodes = Vec<Node>;
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Node {
    Do(StepLabel),
    Sleep(StepLabel),
    SleepUntil(StepLabel),
    WaitForEvent(StepLabel),
    Call {
        definition: u32,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        terminal: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        nodes: Nodes,
    },
    Ref {
        definition: u32,
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        terminal: bool,
    },
    Parallel {
        lanes: Vec<Lane>,
    },
    Barrier,
    Exit {
        action: &'static str,
    },
    Start {
        id: u32,
        nodes: Nodes,
    },
    Wait {
        mode: &'static str,
        ids: Vec<u32>,
    },
    #[serde(untagged)]
    Block(Block),
}

#[derive(Serialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Kind {
    If,
    Switch,
    Try,
    Loop,
    Chain,
    Map,
}

#[derive(Serialize)]
struct Block {
    kind: Kind,
    paths: Vec<Path>,
    #[serde(skip_serializing_if = "Option::is_none")]
    condition: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    terminal: bool,
}

#[derive(Serialize)]
struct Lane {
    starts: usize,
    resolves: usize,
    mode: &'static str,
    nodes: Nodes,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Options {
    #[serde(skip_serializing_if = "Option::is_none")]
    duration: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    event_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timeout: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retries: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    delay: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    backoff: Option<&'static str>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct StepLabel {
    #[serde(flatten)]
    options: Options,
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    name_prefix: Option<String>,
}

#[derive(Serialize)]
struct Path {
    label: &'static str,
    nodes: Nodes,
}

#[derive(Serialize)]
struct Diagram<'a> {
    class_name: &'a str,
    nodes: Nodes,
    partial: bool,
}

#[derive(Serialize)]
struct Graphs<'a> {
    format: u8,
    workflows: Vec<Diagram<'a>>,
}

struct Module<'a> {
    scoping: Scoping,
    body: &'a [Statement<'a>],
}

impl<'a> Module<'a> {
    // Oxc already records each binding's declaration span. Search only the
    // top-level statements instead of retaining a second index of every node.
    fn declaration(&self, symbol: SymbolId) -> Option<&'a Declaration<'a>> {
        if self.scoping.symbol_scope_id(symbol) != self.scoping.root_scope_id() {
            return None;
        }
        let start = self.scoping.symbol_span(symbol).start;
        match self
            .body
            .get(self.body.partition_point(|s| s.span().end <= start))?
        {
            Statement::ExportDeclaration(export) => Some(&export.declaration),
            stmt => stmt.as_declaration(),
        }
    }

    fn variable(&self, symbol: SymbolId) -> Option<&'a Expression<'a>> {
        let Declaration::VariableDeclaration(vars) = self.declaration(symbol)? else {
            return None;
        };
        vars.declarations
            .iter()
            .find(|var| {
                var.id
                    .get_binding_identifier()
                    .and_then(|id| id.symbol_id.get())
                    == Some(symbol)
            })?
            .init
            .as_ref()
    }

    fn function(&self, symbol: SymbolId) -> Option<&'a Function<'a>> {
        let Declaration::FunctionDeclaration(f) = self.declaration(symbol)? else {
            return None;
        };
        (f.id.as_ref()?.symbol_id.get() == Some(symbol)).then_some(f)
    }

    fn symbol(&self, expr: &Expression<'_>) -> Option<SymbolId> {
        let id = expr.get_identifier_reference()?.reference_id.get()?;
        self.scoping.get_reference(id).symbol_id()
    }

    fn reassigned(&self, symbol: SymbolId) -> bool {
        !self.scoping.symbol_redeclarations(symbol).is_empty()
            || self.scoping.symbol_is_mutated(symbol)
    }

    // Follow esbuild export aliases and simple factories returning a class.
    // The limit also stops circular aliases.
    fn class(&self, mut symbol: SymbolId) -> Option<&'a Class<'a>> {
        for _ in 0..16 {
            if self.reassigned(symbol) {
                return None;
            }
            if let Declaration::ClassDeclaration(class) = self.declaration(symbol)? {
                return Some(class);
            }
            let mut value = self.variable(symbol)?;
            if let Expression::CallExpression(call) = value {
                let factory = self.symbol(&call.callee)?;
                if self.reassigned(factory) {
                    return None;
                }
                value = match self.variable(factory) {
                    Some(Expression::ArrowFunctionExpression(f)) => f
                        .get_expression()
                        .or_else(|| returned(&f.body.as_function_body()?.statements))?,
                    _ => returned(&self.function(factory)?.body.as_ref()?.statements)?,
                };
            }
            match value {
                Expression::ClassExpression(class) => return Some(class),
                Expression::Identifier(_) => symbol = self.symbol(value)?,
                _ => return None,
            }
        }
        None
    }

    fn parent(&self, class: &Class<'a>) -> Option<&'a Class<'a>> {
        self.class(self.symbol(&class.heritage.as_ref()?.expression)?)
    }

    fn method(
        &self,
        mut class: &'a Class<'a>,
        name: &str,
    ) -> Option<(&'a Class<'a>, &'a Function<'a>)> {
        for _ in 0..16 {
            for item in &class.body.body {
                if let ClassElement::MethodDefinition(m) = item
                    && !m.r#static
                    && m.key.is_specific_static_name(name)
                {
                    return Some((class, &m.value));
                }
            }
            class = self.parent(class)?;
        }
        None
    }
}

fn returned<'a>(body: &'a [Statement<'a>]) -> Option<&'a Expression<'a>> {
    match body.last()? {
        Statement::ReturnStatement(stmt) => stmt.argument.as_ref(),
        _ => None,
    }
}

fn has_work(nodes: &[Node]) -> bool {
    nodes.iter().any(|n| match n {
        Node::Block(Block { paths, .. }) => paths.iter().any(|p| has_work(&p.nodes)),
        Node::Call { nodes, .. } | Node::Start { nodes, .. } => has_work(nodes),
        Node::Parallel { lanes } => lanes.iter().any(|l| has_work(&l.nodes)),
        // A helper can wait on a task started by its caller.
        Node::Exit { .. } | Node::Barrier => false,
        _ => true,
    })
}

fn bounded(nodes: &[Node], depth: usize, remaining: &mut usize) -> bool {
    if depth > 16 || nodes.len() > *remaining {
        return false;
    }
    *remaining -= nodes.len();
    nodes.iter().all(|node| match node {
        Node::Parallel { lanes } => {
            lanes.len() <= 64
                && lanes
                    .iter()
                    .all(|l| bounded(&l.nodes, depth + 1, remaining))
        }
        Node::Call { nodes, .. } | Node::Start { nodes, .. } => {
            bounded(nodes, depth + 1, remaining)
        }
        Node::Wait { ids, .. } => !ids.is_empty() && ids.len() <= 64,
        Node::Block(Block { paths, .. }) => {
            paths.len() <= 64
                && paths
                    .iter()
                    .all(|p| bounded(&p.nodes, depth + 1, remaining))
        }
        _ => true,
    })
}

// Building scopes for thousands of unrelated initialization callbacks can
// exhaust the WASM heap. Only skip expressions that cannot reference a
// declaration we follow. Oxc resolves shadowing and writes in the rest.
fn retain_module_references(program: &mut oxc_ast::ast::Program<'_>) {
    #[derive(Default)]
    struct References<'a> {
        names: BTreeSet<&'a str>,
        found: bool,
    }

    impl<'a> VisitJs<'a> for References<'a> {
        fn visit_identifier_reference(&mut self, id: &oxc_ast::ast::IdentifierReference<'a>) {
            self.found |= self.names.contains(id.name.as_str());
        }
    }

    let mut refs = References::default();
    for stmt in &program.body {
        let decl = match stmt {
            Statement::ExportDeclaration(e) => &e.declaration,
            _ => match stmt.as_declaration() {
                Some(d) => d,
                None => continue,
            },
        };
        if let Declaration::VariableDeclaration(vars) = decl {
            for var in &vars.declarations {
                if let Some(id) = var.id.get_binding_identifier() {
                    refs.names.insert(id.name.as_str());
                }
            }
        } else if let Some(id) = decl.id() {
            refs.names.insert(id.name.as_str());
        }
    }
    program.body.retain(|stmt| {
        let Statement::ExpressionStatement(expr) = stmt else {
            return true;
        };
        refs.found = false;
        refs.visit_expression(&expr.expression);
        refs.found
    });
}

pub const MAX_SOURCE_BYTES: usize = 4 * 1024 * 1024;

/// Produce the optional, versioned upload part. Unsupported input or a diagram
/// outside the display budget must not prevent the Worker from being deployed.
pub fn extract<'a>(source: &[u8], classes: impl IntoIterator<Item = &'a str>) -> Option<Vec<u8>> {
    let names = classes.into_iter().collect::<BTreeSet<_>>();
    if names.is_empty() || names.len() > 32 || source.len() > MAX_SOURCE_BYTES {
        return None;
    }
    let allocator = Allocator::default();
    let mut result = Parser::new(
        &allocator,
        std::str::from_utf8(source).ok()?,
        SourceType::mjs(),
    )
    .with_options(ParseOptions {
        preserve_parens: false,
        ..ParseOptions::default()
    })
    .parse();
    if !result.diagnostics.is_empty() {
        return None;
    }
    retain_module_references(&mut result.program);
    let scoping = SemanticBuilder::new()
        .with_build_nodes(false)
        .build(&result.program)
        .semantic
        .into_scoping();
    let module = Module {
        body: &result.program.body,
        scoping,
    };
    let record = result.module_record;
    let mut workflows = Vec::new();
    let mut budget = 128 * 1024 - 64;
    for class_name in names {
        // A named export may be an alias. Only local entries have an
        // implementation in this bundle, never follow a re-export.
        let Some(class) = record
            .exported_bindings
            .get(class_name)
            .and_then(|span| {
                record
                    .local_export_entries
                    .iter()
                    .find(|e| e.export_name.span() == Some(*span))
            })
            .and_then(|entry| entry.local_name.name())
            .and_then(|name| module.scoping.get_root_binding(name.as_str().into()))
            .and_then(|symbol| module.class(symbol))
        else {
            continue;
        };
        let Some((nodes, partial)) = flow::inspect(&module, class) else {
            continue;
        };
        if !has_work(&nodes) || !bounded(&nodes, 0, &mut 512) {
            continue;
        }
        let mut nodes = schedule::project(nodes);
        if !bounded(&nodes, 0, &mut 512) {
            continue;
        }
        // Count expanded work first. Sharing must never let a small payload
        // request an unbounded amount of rendering work.
        schedule::share(&mut nodes, &mut std::collections::BTreeMap::new()).ok()?;
        let diagram = Diagram {
            class_name,
            nodes,
            partial,
        };
        let size = serde_json::to_vec(&diagram).ok()?.len() + 1;
        if size <= budget {
            budget -= size;
            workflows.push(diagram);
        }
    }
    if workflows.is_empty() {
        return None;
    }
    serde_json::to_vec(&Graphs {
        format: 1,
        workflows,
    })
    .ok()
}
