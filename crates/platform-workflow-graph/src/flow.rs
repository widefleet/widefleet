mod control;
mod metadata;
mod values;
use super::{Block, Kind, Module, Node, Nodes, Path, StepLabel, SymbolId};
use oxc_ast::ast::{
    Argument, AssignmentExpression, AssignmentPattern, AssignmentTargetPropertyIdentifier,
    AssignmentTargetWithDefault, AwaitExpression, BindingPattern, CallExpression, Class,
    ConditionalExpression, Expression as Expr, FormalParameters, LogicalExpression,
    LogicalOperator,
};
use oxc_ast_visit::VisitJs;
use oxc_semantic::IsGlobalReference;
use std::collections::{BTreeMap, BTreeSet};
use values::Value;

type Helper<'a> = oxc_ast::FunctionKind<'a, 'a>;

fn params<'a>(f: Helper<'a>) -> &'a FormalParameters<'a> {
    match f {
        Helper::Function(f) => &f.params,
        Helper::Arrow(f) => &f.params,
    }
}

fn helper<'a>(expr: &'a Expr<'a>) -> Option<Helper<'a>> {
    match expr {
        Expr::ArrowFunctionExpression(f) => Some(Helper::Arrow(f)),
        Expr::FunctionExpression(f) => Some(Helper::Function(f)),
        _ => None,
    }
}

fn binding(pattern: &BindingPattern<'_>) -> Option<SymbolId> {
    pattern.get_binding_identifier()?.symbol_id.get()
}

#[derive(Clone)]
struct Scope<'a> {
    class: &'a Class<'a>,
    values: BTreeMap<SymbolId, Value<'a>>,
    helpers: BTreeMap<SymbolId, Helper<'a>>,
    labels: BTreeMap<SymbolId, &'a Expr<'a>>,
}

#[derive(Default)]
struct CallInput<'a> {
    value: Option<Value<'a>>,
    label: Option<&'a Expr<'a>>,
}

struct Analysis<'a> {
    module: &'a Module<'a>,
    // 'this' dispatches on the exported class. 'super' starts at the
    // parent of the lexical method owner stored in Scope.
    receiver: &'a Class<'a>,
    active: BTreeSet<u32>,
    escaped: BTreeSet<u32>,
    definitions: BTreeMap<u32, u32>,
    next_id: u32,
    remaining: usize,
    partial: bool,
}

pub(super) fn inspect<'a>(module: &'a Module<'a>, class: &'a Class<'a>) -> Option<(Nodes, bool)> {
    let receiver = class;
    let (class, run) = module.method(class, "run")?;
    let param = binding(&run.params.items.get(1)?.pattern)?;
    if module.reassigned(param) {
        return None;
    }
    let scope = Scope {
        class,
        values: BTreeMap::from([(param, Value::Step)]),
        helpers: BTreeMap::new(),
        labels: BTreeMap::new(),
    };
    let mut analysis = Analysis {
        module,
        receiver,
        active: BTreeSet::from([run.span.start]),
        escaped: BTreeSet::new(),
        definitions: BTreeMap::new(),
        next_id: 0,
        remaining: 8192,
        partial: false,
    };
    let nodes = analysis.sequence(&run.body.as_ref()?.statements, scope, 0);
    Some((nodes, analysis.partial))
}

fn path(label: &'static str, nodes: Nodes) -> Path {
    Path { label, nodes }
}

fn block(kind: Kind, paths: Vec<Path>, condition: Option<String>) -> Nodes {
    if !paths.iter().any(|p| !p.nodes.is_empty()) {
        return vec![];
    }
    let terminal = control::terminal(kind, &paths);
    vec![Node::Block(Block {
        kind,
        paths,
        condition,
        terminal,
    })]
}

fn label_expr<'a>(
    module: &Module<'a>,
    expr: &'a Expr<'a>,
    scope: &Scope<'a>,
) -> Option<&'a Expr<'a>> {
    let expr = if let Some(id) = module.symbol(expr) {
        if module.reassigned(id) {
            return None;
        }
        scope
            .labels
            .get(&id)
            .copied()
            .or_else(|| module.variable(id))?
    } else {
        expr
    };
    matches!(expr, Expr::StringLiteral(_) | Expr::TemplateLiteral(_)).then_some(expr)
}

fn step_label(expr: &Expr<'_>) -> Option<StepLabel> {
    let (text, dynamic) = match expr {
        Expr::StringLiteral(v) => (v.value.as_str()?, false),
        Expr::TemplateLiteral(t) => (
            t.quasis.first()?.value.cooked?.as_str()?,
            !t.expressions.is_empty(),
        ),
        _ => return None,
    };
    if text.len() > 1024 || text.encode_utf16().count() > 256 || text.chars().any(|c| c < ' ') {
        return None;
    }
    // A template's literal prefix helps identify the step without exposing
    // interpolation expressions or inventing a name for selective restart.
    Some(if dynamic {
        StepLabel {
            options: Default::default(),
            name: None,
            name_prefix: (!text.trim().is_empty()).then(|| text.to_owned()),
        }
    } else {
        StepLabel {
            options: Default::default(),
            name: Some(text.to_owned()),
            name_prefix: None,
        }
    })
}

fn conditional(label: &'static str, nodes: Nodes) -> Nodes {
    block(
        Kind::If,
        vec![path(label, nodes), path("skip", vec![])],
        None,
    )
}

// Oxc visits eager subexpressions in order. Intercept only calls and
// control flow. Every child goes through the same symbol and budget checks.
struct Expressions<'a, 'b> {
    analysis: &'b mut Analysis<'a>,
    scope: &'b Scope<'a>,
    depth: usize,
    out: &'b mut Nodes,
}

impl<'a> Expressions<'a, '_> {
    fn short_circuit(&mut self, operator: LogicalOperator, right: &'a Expr<'a>) {
        let label = match operator {
            LogicalOperator::And => "if",
            LogicalOperator::Or => "else",
            LogicalOperator::Coalesce => "fallback",
        };
        self.out.extend(conditional(
            label,
            self.analysis.expr(right, self.scope, self.depth),
        ));
    }
}

impl<'a> VisitJs<'a> for Expressions<'a, '_> {
    fn visit_expression(&mut self, e: &Expr<'a>) {
        let value = self
            .analysis
            .argument(self.alloc(e), self.scope, self.depth, self.out);
        // Value consumers (await, return, bindings and known arguments) go
        // through value() directly. The generic visitor cannot pair a task
        // with a later wait, even when it recognizes the original call.
        self.analysis.partial |= value.is_some();
    }

    fn visit_await_expression(&mut self, e: &AwaitExpression<'a>) {
        let before = self.out.len();
        self.analysis
            .resolve(self.alloc(&e.argument), self.scope, self.depth, self.out);
        if self.out.len() == before {
            self.out.push(Node::Barrier);
        }
    }

    fn visit_call_expression(&mut self, c: &CallExpression<'a>) {
        let c = self.alloc(c);
        let mut out = vec![];
        self.analysis.partial |= self
            .analysis
            .call(c, self.scope, self.depth, &mut out)
            .is_some();
        self.out.extend(conditional("if", out));
    }

    fn visit_logical_expression(&mut self, e: &LogicalExpression<'a>) {
        self.visit_expression(&e.left);
        self.short_circuit(e.operator, self.alloc(&e.right));
    }

    fn visit_assignment_expression(&mut self, e: &AssignmentExpression<'a>) {
        // Destructuring evaluates the source before computing the targets.
        if e.left.is_assignment_target_pattern() {
            self.visit_expression(&e.right);
            self.visit_assignment_target(&e.left);
            return;
        }
        self.visit_assignment_target(&e.left);
        if let Some(op) = e.operator.to_logical_operator() {
            self.short_circuit(op, self.alloc(&e.right));
        } else {
            self.visit_expression(&e.right);
        }
    }

    fn visit_assignment_pattern(&mut self, p: &AssignmentPattern<'a>) {
        self.short_circuit(LogicalOperator::Coalesce, self.alloc(&p.right));
        self.visit_binding_pattern(&p.left);
    }

    fn visit_assignment_target_with_default(&mut self, p: &AssignmentTargetWithDefault<'a>) {
        self.short_circuit(LogicalOperator::Coalesce, self.alloc(&p.init));
        self.visit_assignment_target(&p.binding);
    }

    fn visit_assignment_target_property_identifier(
        &mut self,
        p: &AssignmentTargetPropertyIdentifier<'a>,
    ) {
        if let Some(init) = &p.init {
            self.short_circuit(LogicalOperator::Coalesce, self.alloc(init));
        }
    }

    fn visit_conditional_expression(&mut self, e: &ConditionalExpression<'a>) {
        self.visit_expression(&e.test);
        let e = self.alloc(e);
        self.out.extend(block(
            Kind::If,
            vec![
                path(
                    "if",
                    self.analysis.expr(&e.consequent, self.scope, self.depth),
                ),
                path(
                    "else",
                    self.analysis.expr(&e.alternate, self.scope, self.depth),
                ),
            ],
            metadata::condition(&e.test),
        ));
    }
}

impl<'a> Analysis<'a> {
    fn enter(&mut self, depth: usize) -> bool {
        if depth > 64 || self.remaining == 0 {
            self.partial = true;
            return false;
        }
        self.remaining -= 1;
        true
    }

    fn bind_helper(&mut self, scope: &mut Scope<'a>, symbol: SymbolId, f: Helper<'a>) {
        if self.module.reassigned(symbol) {
            self.partial = true;
        } else {
            scope.helpers.insert(symbol, f);
        }
    }

    // A standalone call or an explicitly discarded result has no later
    // consumer. Keep its start without claiming that the caller waited.
    fn discard(&mut self, e: &'a Expr<'a>, scope: &Scope<'a>, depth: usize, out: &mut Nodes) {
        if matches!(e, Expr::CallExpression(_)) {
            let value = self.value(e, scope, depth, out);
            self.partial |= !matches!(value, Some(Value::Task(..)) | None);
        } else {
            out.extend(self.expr(e, scope, depth));
        }
    }

    fn expr(&mut self, e: &'a Expr<'a>, scope: &Scope<'a>, depth: usize) -> Nodes {
        let mut out = vec![];
        Expressions {
            analysis: self,
            scope,
            depth,
            out: &mut out,
        }
        .visit_expression(e);
        out
    }

    // Only expand a literal array or an unmodified binding read solely
    // at this site. A const array can still be mutated or escape.
    fn literal_list(&self, expr: &'a Expr<'a>, scope: &Scope<'a>) -> Option<Vec<&'a Expr<'a>>> {
        let expr = if let Some(id) = self.module.symbol(expr) {
            if self.module.reassigned(id)
                || self.module.scoping.get_resolved_references(id).count() != 1
            {
                return None;
            }
            scope
                .labels
                .get(&id)
                .copied()
                .or_else(|| self.module.variable(id))?
        } else {
            expr
        };
        let Expr::ArrayExpression(array) = expr else {
            return None;
        };
        if array.elements.len() > 64 {
            return None;
        }
        array
            .elements
            .iter()
            .map(|item| {
                let e = item.as_expression()?;
                matches!(e, Expr::StringLiteral(_)).then_some(e)
            })
            .collect()
    }

    fn global_helper(&self, symbol: SymbolId) -> Option<Helper<'a>> {
        if self.module.reassigned(symbol) {
            return None;
        }
        self.module
            .function(symbol)
            .map(Helper::Function)
            .or_else(|| self.module.variable(symbol).and_then(helper))
    }

    fn local_helper(&self, e: &'a Expr<'a>, scope: &Scope<'a>) -> Option<Helper<'a>> {
        helper(e).or_else(|| scope.helpers.get(&self.module.symbol(e)?).copied())
    }

    // A closure passed on its own or inside a container can run zero or
    // many times. Flag captured steps without inventing an execution order.
    fn argument(
        &mut self,
        e: &'a Expr<'a>,
        scope: &Scope<'a>,
        depth: usize,
        out: &mut Nodes,
    ) -> Option<Value<'a>> {
        if let Some(callback) = self.local_helper(e, scope) {
            self.partial |= !self.invoke(callback, &[], scope, None, depth).is_empty();
            return None;
        }
        self.value(e, scope, depth, out)
    }

    // A start stays at its call site. Only the value consumed by this
    // await (or returned by this function) can complete it.
    fn resolve(&mut self, e: &'a Expr<'a>, scope: &Scope<'a>, depth: usize, out: &mut Nodes) {
        // A minifier may turn two returns into a single conditional
        // expression. Resolve the selected value within each arm.
        if let Expr::ConditionalExpression(test) = e {
            if !self.enter(depth) {
                return;
            }
            out.extend(self.expr(&test.test, scope, depth + 1));
            let (mut yes, mut no) = (vec![], vec![]);
            self.resolve(&test.consequent, scope, depth + 1, &mut yes);
            self.resolve(&test.alternate, scope, depth + 1, &mut no);
            out.extend(block(
                Kind::If,
                vec![path("if", yes), path("else", no)],
                metadata::condition(&test.test),
            ));
            return;
        }
        let before = out.len();
        match self.value(e, scope, depth, out) {
            Some(Value::Task(mode, ids)) => {
                if mode == "await"
                    && out.len() > before
                    && matches!(out.last(), Some(Node::Start { id, .. }) if ids.as_slice() == [*id])
                {
                    if let Some(Node::Start { nodes, .. }) = out.pop() {
                        out.extend(nodes);
                    }
                } else {
                    out.push(Node::Wait { mode, ids });
                }
            }
            Some(_) => self.partial = true,
            None => {}
        }
    }

    fn start(&mut self, nodes: Nodes, out: &mut Nodes) -> u32 {
        self.next_id += 1;
        out.push(Node::Start {
            id: self.next_id,
            nodes,
        });
        self.next_id
    }

    fn task(&mut self, nodes: Nodes, out: &mut Nodes) -> Value<'a> {
        Value::Task("await", vec![self.start(nodes, out)])
    }

    fn call(
        &mut self,
        c: &'a CallExpression<'a>,
        scope: &Scope<'a>,
        depth: usize,
        out: &mut Nodes,
    ) -> Option<Value<'a>> {
        let args = &c.arguments;
        if let Some(m) = c.callee.as_member_expression() {
            let key = m.static_property_name().and_then(|v| v.as_str());
            if let Some(mode) = ["all", "allSettled", "race", "any"]
                .into_iter()
                .find(|mode| Some(*mode) == key)
                && m.object()
                    .is_global_reference_name("Promise".into(), &self.module.scoping)
                && let [arg] = args.as_slice()
                && let Some(e) = arg.as_expression()
            {
                return match self.value(e, scope, depth, out) {
                    Some(Value::List(ids)) if ids.iter().all(|id| !self.escaped.contains(id)) => {
                        Some(Value::Task(mode, ids))
                    }
                    Some(_) => {
                        self.partial = true;
                        None
                    }
                    None => None,
                };
            }
            if matches!(key, Some("then" | "catch" | "finally")) {
                let first = out.len();
                let value = self.argument(m.object(), scope, depth, out);
                if let Some(Value::Task(mode, ids)) = value {
                    let mut paths = vec![];
                    for (i, arg) in args.iter().enumerate() {
                        let action = match (key, i) {
                            (Some("then"), 0) => "then",
                            (Some("catch"), 0) | (Some("then"), 1) => "catch",
                            (Some("finally"), 0) => "finally",
                            _ => {
                                self.partial = true;
                                continue;
                            }
                        };
                        let Some(expr) = arg.as_expression() else {
                            self.partial = true;
                            continue;
                        };
                        let nodes = if let Some(f) = self.local_helper(expr, scope) {
                            self.invoke(f, &[], scope, None, depth)
                        } else {
                            self.partial |= self.argument(expr, scope, depth, out).is_some();
                            vec![]
                        };
                        paths.push(path(action, nodes));
                    }
                    if paths.iter().all(|p| p.nodes.is_empty()) {
                        return Some(Value::Task(mode, ids));
                    }
                    let mut work = if out.len() > first
                        && mode == "await"
                        && matches!(out.last(),Some(Node::Start{id,..}) if ids.as_slice()==[*id])
                    {
                        let Some(Node::Start { nodes, .. }) = out.pop() else {
                            return None;
                        };
                        nodes
                    } else {
                        vec![Node::Wait { mode, ids }]
                    };
                    work.extend(block(Kind::Chain, paths, None));
                    return Some(self.task(work, out));
                }
                let params = self.arguments(c, scope, depth, out);
                self.partial |= params.iter().any(|arg| arg.value.is_some());
                self.partial |= value.is_some();
                return None;
            }
        }
        if let Some(m) = c.callee.as_member_expression()
            && m.static_property_name()
                .is_some_and(|k| k.as_str() == Some("map"))
            && let [arg] = args.as_slice()
            && let Some(f) = arg
                .as_expression()
                .and_then(|e| self.local_helper(e, scope))
            && let Some(items) = self.literal_list(m.object(), scope)
        {
            let mut ids = vec![];
            for item in items {
                let nodes = self.invoke(
                    f,
                    &[CallInput {
                        value: None,
                        label: Some(item),
                    }],
                    scope,
                    None,
                    depth,
                );
                if !nodes.is_empty() {
                    ids.push(self.start(nodes, out));
                }
            }
            return (!ids.is_empty()).then_some(Value::List(ids));
        }
        let callee = self.value(&c.callee, scope, depth, out);
        if let Some(Value::Method(key)) = callee {
            // Evaluate argument expressions, never the step callback's body.
            for arg in args {
                if let Argument::SpreadElement(spread) = arg {
                    out.extend(self.expr(&spread.argument, scope, depth));
                } else if let Some(e) = arg.as_expression() {
                    self.partial |= self.value(e, scope, depth, out).is_some();
                }
            }
            let mut label = args
                .first()
                .and_then(|a| a.as_expression())
                .and_then(|expr| label_expr(self.module, expr, scope))
                .and_then(step_label)
                .unwrap_or_default();
            label.options = metadata::options(key, args);
            let node = match key {
                "do" => Node::Do(label),
                "sleep" => Node::Sleep(label),
                "sleepUntil" => Node::SleepUntil(label),
                "waitForEvent" => Node::WaitForEvent(label),
                _ => {
                    self.partial = true;
                    return None;
                }
            };
            return Some(self.task(vec![node], out));
        }
        if let Some(m) = c.callee.as_member_expression() {
            let key = m.static_property_name().and_then(|v| v.as_str());
            if matches!(key, Some("map" | "forEach"))
                && let Some(f) = args
                    .first()
                    .and_then(|a| a.as_expression())
                    .and_then(helper)
            {
                // Evaluate the optional thisArg before invoking the callback.
                let mut expressions = Expressions {
                    analysis: self,
                    scope,
                    depth,
                    out,
                };
                for arg in &args[1..] {
                    expressions.visit_argument(arg);
                }
                let nodes = self.invoke(f, &[], scope, None, depth);
                let mapped = block(
                    Kind::Map,
                    vec![path("loop", nodes), path("exit", vec![])],
                    None,
                );
                if !mapped.is_empty() {
                    if key == Some("map") {
                        return Some(Value::List(vec![self.start(mapped, out)]));
                    }
                    // forEach discards callback promises.
                    self.partial = true;
                    out.extend(mapped);
                }
                return None;
            }
        }
        let values = self.arguments(c, scope, depth, out);
        let passed = values.iter().any(|arg| arg.value.is_some());
        if let Some((f, owner)) = self.target(c, scope) {
            if passed || owner.is_none() || c.callee.is_member_expression() {
                let mut nodes = self.invoke(f, &values, scope, owner, depth);
                if let [Node::Call { name, .. }] = nodes.as_mut_slice()
                    && name.is_none()
                {
                    let identifier = c
                        .callee
                        .get_identifier_reference()
                        .map(|id| id.name.as_str())
                        .or_else(|| {
                            c.callee
                                .as_member_expression()?
                                .static_property_name()?
                                .as_str()
                        });
                    *name = identifier
                        .filter(|n| {
                            n.len() > 1
                                && n.len() <= 64
                                && n.chars()
                                    .all(|c| c.is_alphanumeric() || matches!(c, '_' | '$'))
                        })
                        .map(str::to_owned);
                }
                self.partial |= passed && nodes.is_empty();
                if !nodes.is_empty() {
                    return Some(self.task(nodes, out));
                }
            }
        } else if passed {
            for input in values {
                if let Some(Value::List(ids)) = input.value {
                    self.escaped.extend(ids);
                }
            }
            self.partial = true;
        }
        None
    }

    fn arguments(
        &mut self,
        c: &'a CallExpression<'a>,
        scope: &Scope<'a>,
        depth: usize,
        out: &mut Nodes,
    ) -> Vec<CallInput<'a>> {
        let mut spread_seen = false;
        c.arguments
            .iter()
            .map(|arg| {
                if let Argument::SpreadElement(spread) = arg {
                    out.extend(self.expr(&spread.argument, scope, depth));
                    spread_seen = true;
                    return CallInput::default();
                }
                let Some(e) = arg.as_expression() else {
                    return CallInput::default();
                };
                let value = self.argument(e, scope, depth, out);
                if spread_seen {
                    // A spread makes later parameter positions unknown.
                    self.partial |= value.is_some();
                    return CallInput::default();
                }
                CallInput {
                    value,
                    label: label_expr(self.module, e, scope),
                }
            })
            .collect()
    }

    fn target(
        &self,
        c: &'a CallExpression<'a>,
        scope: &Scope<'a>,
    ) -> Option<(Helper<'a>, Option<&'a Class<'a>>)> {
        // Only local closures inherit the caller’s step variables.
        let mut owner = None;
        let target = if let Some(symbol) = self.module.symbol(&c.callee) {
            scope.helpers.get(&symbol).copied().or_else(|| {
                owner = Some(scope.class);
                self.global_helper(symbol)
            })
        } else if let Some(m) = c.callee.as_member_expression()
            && matches!(m.object(), Expr::Super(_) | Expr::ThisExpression(_))
        {
            let class = if matches!(m.object(), Expr::Super(_)) {
                self.module.parent(scope.class)
            } else {
                Some(self.receiver)
            };
            class
                .and_then(|class| {
                    self.module
                        .method(class, m.static_property_name()?.as_str()?)
                })
                .map(|(class, f)| {
                    owner = Some(class);
                    Helper::Function(f)
                })
        } else {
            helper(&c.callee)
        };
        Some((target?, owner))
    }

    fn enter_call(
        &mut self,
        f: Helper<'a>,
        args: &[CallInput<'a>],
        caller: &Scope<'a>,
        owner: Option<&'a Class<'a>>,
        depth: usize,
    ) -> Option<(u32, Scope<'a>)> {
        if !self.enter(depth) {
            return None;
        }
        let start = match f {
            Helper::Function(f) => f.span.start,
            Helper::Arrow(f) => f.span.start,
        };
        if !self.active.insert(start) {
            self.partial = true;
            return None;
        }
        let mut scope = match owner {
            Some(class) => Scope {
                class,
                values: BTreeMap::new(),
                helpers: BTreeMap::new(),
                labels: BTreeMap::new(),
            },
            None => caller.clone(),
        };
        for (i, p) in params(f).items.iter().enumerate() {
            self.bind(
                &mut scope,
                &p.pattern,
                args.get(i).and_then(|a| a.value.clone()),
                depth,
            );
            if let Some(label) = args.get(i).and_then(|a| a.label)
                && let Some(id) = binding(&p.pattern)
            {
                scope.labels.insert(id, label);
            }
        }
        Some((start, scope))
    }

    fn invoke(
        &mut self,
        f: Helper<'a>,
        args: &[CallInput<'a>],
        caller: &Scope<'a>,
        owner: Option<&'a Class<'a>>,
        depth: usize,
    ) -> Nodes {
        let Some((start, scope)) = self.enter_call(f, args, caller, owner, depth) else {
            return vec![];
        };
        let nodes = match f {
            Helper::Function(f) => f
                .body
                .as_ref()
                .map(|body| self.sequence(&body.statements, scope, depth))
                .unwrap_or_default(),
            Helper::Arrow(f) => {
                if let Some(e) = f.get_expression() {
                    let mut nodes = vec![];
                    self.resolve(e, &scope, depth, &mut nodes);
                    nodes
                } else if let Some(body) = f.body.as_function_body() {
                    self.sequence(&body.statements, scope, depth)
                } else {
                    vec![]
                }
            }
        };

        self.active.remove(&start);
        if !super::has_work(&nodes) {
            return vec![];
        }
        // Single-step forwarders carry no additional structure. Keep more
        // complex calls scoped, sharing definition identity across call sites.
        if nodes.len() == 1 && !matches!(nodes[0], Node::Block(_) | Node::Exit { .. }) {
            return nodes;
        }
        let next = self.definitions.len() as u32 + 1;
        let definition = *self.definitions.entry(start).or_insert(next);
        let name = match f {
            Helper::Function(f) => {
                f.id.as_ref()
                    .map(|id| id.name.as_str())
                    .filter(|s| s.len() > 1 && s.len() <= 64)
                    .map(str::to_owned)
            }
            Helper::Arrow(_) => None,
        };
        vec![Node::Call {
            terminal: control::throws(&nodes),
            definition,
            name,
            nodes,
        }]
    }
}
