mod control;
mod project;
mod values;
use super::{Module, Node, Nodes, Path, StepLabel, SymbolId};
use oxc_ast::ast::{
    Argument, ArrayExpression, ArrayExpressionElement, AssignmentExpression, AssignmentPattern,
    AssignmentTargetPropertyIdentifier, AssignmentTargetWithDefault, AwaitExpression,
    BindingPattern, CallExpression, Class, ConditionalExpression, Expression as Expr,
    FormalParameters, LogicalExpression, LogicalOperator,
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
    awaits: usize,
    awaits_at_step_start: usize,
    active: BTreeSet<u32>,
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
        awaits: 0,
        awaits_at_step_start: 0,
        active: BTreeSet::from([run.span.start]),
        remaining: 8192,
        partial: false,
    };
    let nodes = analysis.sequence(&run.body.as_ref()?.statements, scope, 0);
    Some((nodes, analysis.partial))
}

fn path(label: &'static str, nodes: Nodes) -> Path {
    Path { label, nodes }
}

fn branch(mut paths: Vec<Path>) -> Nodes {
    if !paths.iter().any(|p| !p.nodes.is_empty()) {
        return vec![];
    }
    if paths.len() == 1 && paths[0].label != "loop" {
        return paths.remove(0).nodes;
    }
    vec![Node::Branch { paths }]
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
            name: None,
            name_prefix: (!text.trim().is_empty()).then(|| text.to_owned()),
        }
    } else {
        StepLabel {
            name: Some(text.to_owned()),
            name_prefix: None,
        }
    })
}

fn parallel(groups: Vec<Nodes>) -> Nodes {
    branch(
        groups
            .into_iter()
            .filter(|v| !v.is_empty())
            .map(|v| path("parallel", v))
            .collect(),
    )
}

fn conditional(label: &'static str, nodes: Nodes) -> Nodes {
    branch(vec![path(label, nodes), path("skip", vec![])])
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
        self.analysis.partial |= value.is_some();
    }

    fn visit_await_expression(&mut self, e: &AwaitExpression<'a>) {
        self.visit_expression(&e.argument);
        self.analysis.awaits += 1;
    }

    fn visit_call_expression(&mut self, c: &CallExpression<'a>) {
        let c = self.alloc(c);
        let callee = self
            .analysis
            .value(&c.callee, self.scope, self.depth, self.out);
        let nodes = self.analysis.call(c, callee, self.scope, self.depth);
        if c.optional
            || c.callee
                .as_member_expression()
                .is_some_and(|m| m.optional())
        {
            self.out.extend(conditional("if", nodes));
        } else {
            self.out.extend(nodes);
        }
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
        self.out.extend(branch(vec![
            path(
                "if",
                self.analysis.expr(&e.consequent, self.scope, self.depth),
            ),
            path(
                "else",
                self.analysis.expr(&e.alternate, self.scope, self.depth),
            ),
        ]));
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

    // A caller can start several promises before suspending.
    fn collect_parallel(
        &mut self,
        pending: &mut Vec<Nodes>,
        before: usize,
        mut nodes: Nodes,
    ) -> Nodes {
        if self.awaits == before {
            if !nodes.is_empty() {
                pending.push(nodes);
            }
            return vec![];
        }
        // Earlier promises may outlive this await.
        self.partial |= !pending.is_empty() && !nodes.is_empty();
        // In step.do(await name(), ...), suspension precedes the call.
        // Leave the final step open, keeping its prerequisites in order.
        if self.awaits_at_step_start == self.awaits
            && !matches!(nodes.last(), Some(Node::Branch { .. }))
            && let Some(step) = nodes.pop()
        {
            let mut ready = parallel(std::mem::take(pending));
            ready.extend(nodes);
            pending.push(vec![step]);
            return ready;
        }
        pending.push(nodes);
        parallel(std::mem::take(pending))
    }

    fn parallel_items(
        &mut self,
        group: &'a ArrayExpression<'a>,
        scope: &Scope<'a>,
        depth: usize,
    ) -> Nodes {
        let mut out = vec![];
        let mut pending = vec![];
        for expr in group.elements.iter().filter_map(|item| match item {
            ArrayExpressionElement::SpreadElement(s) => Some(&s.argument),
            _ => item.as_expression(),
        }) {
            let before = self.awaits;
            let nodes = self.expr(expr, scope, depth);
            out.extend(self.collect_parallel(&mut pending, before, nodes));
        }
        out.extend(parallel(pending));
        out
    }

    fn call(
        &mut self,
        c: &'a CallExpression<'a>,
        callee: Option<Value<'a>>,
        scope: &Scope<'a>,
        depth: usize,
    ) -> Nodes {
        let args = &c.arguments;
        let mut out = vec![];
        if let Some(Value::Method(key)) = callee {
            // Evaluate argument expressions, never the step callback's body.
            for arg in args {
                if let Argument::SpreadElement(spread) = arg {
                    out.extend(self.expr(&spread.argument, scope, depth));
                } else if let Some(e) = arg.as_expression() {
                    self.partial |= self.value(e, scope, depth, &mut out).is_some();
                }
            }
            let label = args
                .first()
                .and_then(|a| a.as_expression())
                .and_then(|expr| label_expr(self.module, expr, scope))
                .and_then(step_label)
                .unwrap_or_default();
            out.push(match key {
                "do" => Node::Do(label),
                "sleep" => Node::Sleep(label),
                "sleepUntil" => Node::SleepUntil(label),
                "waitForEvent" => Node::WaitForEvent(label),
                _ => {
                    self.partial = true;
                    return out;
                }
            });
            self.awaits_at_step_start = self.awaits;
            return out;
        }
        if let Some(m) = c.callee.as_member_expression() {
            let key = m.static_property_name().and_then(|v| v.as_str());
            if matches!(key, Some("all" | "allSettled" | "race" | "any"))
                && m.object()
                    .is_global_reference_name("Promise".into(), &self.module.scoping)
                && let [Argument::ArrayExpression(group)] = args.as_slice()
            {
                return self.parallel_items(group, scope, depth);
            }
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
                    out: &mut out,
                };
                for arg in &args[1..] {
                    expressions.visit_argument(arg);
                }
                let nodes = self.invoke(f, &[], scope, None, depth);
                if !nodes.is_empty() {
                    self.partial = true;
                }
                out.extend(branch(vec![path("loop", nodes), path("exit", vec![])]));
                return out;
            }
        }
        let values = self.arguments(c, scope, depth, &mut out);
        let passed = values.iter().any(|arg| arg.value.is_some());
        if let Some((f, owner)) = self.target(c, scope) {
            if passed || owner.is_none() || c.callee.is_member_expression() {
                let nodes = self.invoke(f, &values, scope, owner, depth);
                self.partial |= passed && nodes.is_empty();
                out.extend(nodes);
            }
        } else if passed {
            self.partial = true;
        }
        out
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
        // Awaiting inside an async helper does not suspend its caller.
        let saved = (self.awaits, self.awaits_at_step_start);
        let nodes = match f {
            Helper::Function(f) => f
                .body
                .as_ref()
                .map(|body| self.sequence(&body.statements, scope, depth))
                .unwrap_or_default(),
            Helper::Arrow(f) => {
                if let Some(e) = f.get_expression() {
                    self.expr(e, &scope, depth)
                } else if let Some(body) = f.body.as_function_body() {
                    self.sequence(&body.statements, scope, depth)
                } else {
                    vec![]
                }
            }
        };
        (self.awaits, self.awaits_at_step_start) = saved;
        self.active.remove(&start);
        nodes
    }
}
