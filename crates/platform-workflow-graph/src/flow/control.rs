//! Build a CFG for a workflow and its direct helper calls. Oxc resolves jumps and
//! fallthrough. The diagram shows one iteration per loop and treats a handler
//! as an alternative to the protected work, without an edge from every call.
use super::{
    Analysis, Expr, Expressions, Helper, Nodes, Scope, binding, helper, parallel, project,
};
use oxc_allocator::{Allocator, ArenaVec, CloneIn, Dummy, GetAllocator};
use oxc_ast::{
    ast::{
        BlockStatement, CatchClause, ForStatementInit, LabelIdentifier, Program, Statement as Stmt,
        SwitchCase, VariableDeclarationKind,
    },
    builder::AstBuilder,
};
use oxc_ast_visit::VisitJs;
use oxc_span::{GetSpan, Span};

impl<'a> Analysis<'a> {
    pub(super) fn sequence(
        &mut self,
        body: &'a [Stmt<'a>],
        scope: Scope<'a>,
        depth: usize,
    ) -> Nodes {
        let arena = Allocator::default();
        let mut flow = Flow {
            ast: AstBuilder::new(&arena),
            steps: Vec::new(),
            first_step: 0,
            nested: self.active.len() > 1,
            analysis: self,
            scope,
            regions: vec![],
        };
        let mut program = Program::dummy(&arena);
        program.body = flow.body(body, depth, true);
        if flow.steps.is_empty() {
            return vec![];
        }
        let result = project::diagram(&program, flow.steps, &mut self.remaining);
        self.partial |= result.is_none();
        result.unwrap_or_default()
    }
}

// Expressions have already been analyzed with the original module's symbol
// IDs. Replace them with markers indexed by span, so nested functions and
// potentially large step callbacks never enter this second semantic pass.
struct Flow<'a, 'b, 'm> {
    ast: AstBuilder<'b>,
    steps: Vec<Nodes>,
    first_step: usize,
    analysis: &'m mut Analysis<'a>,
    nested: bool,
    // Oxc assigns a unique SymbolId to each lexical binding. A call needs
    // its own parameter values, but blocks can share the same maps.
    scope: Scope<'a>,
    regions: Vec<Region<'a>>,
}

// A jump runs only the finalizers it leaves. Its actual destination is
// resolved by Oxc, including jumps to a labeled outer loop.
enum Region<'a> {
    Finally(&'a [Stmt<'a>]),
    Catch,
    Cleanup,
    Call(u32, Box<Scope<'a>>),
    Loop,
    Switch,
    Label(&'a str),
}

impl Region<'_> {
    fn handles(&self, stmt: &Stmt<'_>) -> bool {
        match stmt {
            Stmt::ReturnStatement(_) => matches!(self, Self::Call(..)),
            Stmt::ThrowStatement(_) => matches!(self, Self::Catch),
            Stmt::BreakStatement(s) => match &s.label {
                Some(id) => matches!(self, Self::Label(name) if *name == id.name.as_str()),
                None => matches!(self, Self::Switch | Self::Loop),
            },
            Stmt::ContinueStatement(s) => match &s.label {
                Some(id) => matches!(self, Self::Label(name) if *name == id.name.as_str()),
                None => matches!(self, Self::Loop),
            },
            _ => false,
        }
    }
}

type Body<'b> = ArenaVec<'b, Stmt<'b>>;

impl<'a, 'b> Flow<'a, 'b, '_> {
    fn emit(&mut self, out: &mut Body<'b>, nodes: Nodes) {
        if nodes.is_empty() {
            return;
        }
        let id = self.steps.len() as u32;
        self.steps.push(nodes);
        out.push(Stmt::new_empty_statement(Span::new(id, id), &self.ast));
    }

    fn call_label(&self, id: u32) -> LabelIdentifier<'b> {
        // A synthetic name cannot collide with a JS label.
        let name = self.ast.allocator().alloc_str(&format!("#call{id}"));
        LabelIdentifier::new(Span::default(), name, &self.ast)
    }

    // Keep an awaited helper in the caller's CFG. Returning leaves only
    // this block, but throwing can reach a catch or finally in the caller.
    fn inline(&mut self, e: &'a Expr<'a>, returned: bool, d: usize, out: &mut Body<'b>) -> bool {
        let expr = match e {
            Expr::AwaitExpression(a) => &a.argument,
            _ => e,
        };
        let Expr::CallExpression(c) = expr else {
            return false;
        };
        let Some((f, owner)) = self.analysis.target(c, &self.scope) else {
            return false;
        };
        let (body, is_async) = match f {
            Helper::Function(f) => (f.body.as_deref(), f.r#async),
            Helper::Arrow(f) => (f.body.as_function_body(), f.r#async),
        };
        // A rejected, unawaited promise does not throw in the caller.
        if is_async
            && !matches!(e, Expr::AwaitExpression(_))
            && (!returned || self.regions.iter().any(|r| matches!(r, Region::Catch)))
        {
            return false;
        }
        let Some(body) = body else { return false };
        let mut nodes = vec![];
        let values = self.analysis.arguments(c, &self.scope, d, &mut nodes);
        self.emit(out, nodes);
        let passed = values.iter().any(|arg| arg.value.is_some());
        if !passed && owner.is_some() && !c.callee.is_member_expression() {
            return true;
        }
        let Some((id, scope)) = self.analysis.enter_call(f, &values, &self.scope, owner, d) else {
            return true;
        };
        let caller = std::mem::replace(&mut self.scope, scope);
        self.regions.push(Region::Call(id, Box::new(caller)));
        let before = std::mem::replace(&mut self.first_step, self.steps.len());
        let body = self.body(&body.statements, d + 1, true);
        self.analysis.partial |= passed && self.steps.len() == self.first_step;
        self.first_step = before;
        self.analysis.active.remove(&id);
        if let Some(Region::Call(_, caller)) = self.regions.pop() {
            self.scope = *caller;
        }
        out.push(Stmt::new_labeled_statement(
            c.span,
            self.call_label(id),
            Stmt::new_block_statement(c.span, body, &self.ast),
            &self.ast,
        ));
        true
    }

    fn expression(&mut self, e: &'a Expr<'a>, returned: bool, d: usize, out: &mut Body<'b>) {
        if !self.inline(e, returned, d, out) {
            let nodes = self.analysis.expr(e, &self.scope, d);
            self.emit(out, nodes);
        }
    }

    fn body(&mut self, body: &'a [Stmt<'a>], depth: usize, terminal: bool) -> Body<'b> {
        let mut out = ArenaVec::new_in(&self.ast);
        let mut pending = Vec::new();
        for stmt in body {
            if let Stmt::FunctionDeclaration(f) = stmt
                && let Some(id) = f.id.as_ref().and_then(|id| id.symbol_id.get())
            {
                self.analysis
                    .bind_helper(&mut self.scope, id, Helper::Function(f));
            }
        }
        for (i, stmt) in body.iter().enumerate() {
            if !self.analysis.enter(depth) {
                break;
            }
            let vars = match stmt {
                Stmt::VariableDeclaration(vars) => Some(vars),
                Stmt::ForStatement(s) => match &s.init {
                    Some(ForStatementInit::VariableDeclaration(vars)) => Some(vars),
                    _ => None,
                },
                _ => None,
            };
            if let Some(vars) = vars {
                for decl in &vars.declarations {
                    let init = decl.init.as_ref();
                    let mut nodes = vec![];
                    let value = init.and_then(|expr| {
                        if matches!(expr, Expr::AwaitExpression(_)) {
                            self.emit(&mut out, parallel(std::mem::take(&mut pending)));
                            if self.inline(expr, false, depth + 1, &mut out) {
                                return None;
                            }
                        }
                        if let Expr::ArrayExpression(array) = expr
                            && array.elements.iter().all(|item| {
                                item.as_expression()
                                    .is_some_and(|e| self.analysis.starts_step(e, &self.scope))
                            })
                        {
                            nodes = self.analysis.parallel_items(array, &self.scope, depth + 1);
                            return None;
                        }
                        self.analysis
                            .value(expr, &self.scope, depth + 1, &mut nodes)
                    });
                    Expressions {
                        analysis: self.analysis,
                        scope: &self.scope,
                        depth: depth + 1,
                        out: &mut nodes,
                    }
                    .visit_binding_pattern(&decl.id);
                    self.analysis
                        .bind(&mut self.scope, &decl.id, value, depth + 1);
                    if let Some(key) = binding(&decl.id) {
                        if let Some(f) = init.and_then(helper) {
                            self.analysis.bind_helper(&mut self.scope, key, f);
                        } else if vars.kind == VariableDeclarationKind::Const
                            && let Some(expr @ (Expr::TemplateLiteral(_) | Expr::StringLiteral(_))) =
                                init
                        {
                            self.scope.labels.insert(key, expr);
                        }
                    }
                    // Consecutive unawaited calls start in parallel.
                    if !nodes.is_empty() {
                        if nodes.len() == 1
                            && init.is_some_and(|e| self.analysis.starts_step(e, &self.scope))
                        {
                            pending.push(nodes);
                        } else {
                            self.emit(&mut out, parallel(std::mem::take(&mut pending)));
                            self.emit(&mut out, nodes);
                        }
                    }
                }
                if matches!(stmt, Stmt::VariableDeclaration(_)) {
                    continue;
                }
            }
            self.emit(&mut out, parallel(std::mem::take(&mut pending)));
            self.statement(stmt, depth + 1, terminal && i + 1 == body.len(), &mut out);
        }
        self.emit(&mut out, parallel(pending));
        out
    }

    fn arm(&mut self, stmt: &'a Stmt<'a>, d: usize, terminal: bool) -> Stmt<'b> {
        let mut nodes = self.body(std::slice::from_ref(stmt), d, terminal);
        // Keep the iteration statement directly under a label so Oxc can
        // resolve "continue label" to the right loop.
        if nodes.len() == 1
            && let Some(single) = nodes.pop()
        {
            return single;
        }
        Stmt::new_block_statement(stmt.span(), nodes, &self.ast)
    }

    fn statement(&mut self, stmt: &'a Stmt<'a>, d: usize, terminal: bool, out: &mut Body<'b>) {
        let span = stmt.span();
        match stmt {
            Stmt::BlockStatement(b) => out.extend(self.body(&b.body, d, terminal)),
            Stmt::ExpressionStatement(s) => {
                self.expression(&s.expression, false, d, out);
            }
            Stmt::ReturnStatement(_)
            | Stmt::ThrowStatement(_)
            | Stmt::BreakStatement(_)
            | Stmt::ContinueStatement(_) => {
                let expr = match stmt {
                    Stmt::ReturnStatement(r) => r.argument.as_ref(),
                    Stmt::ThrowStatement(t) => Some(&t.argument),
                    _ => None,
                };
                if let Some(e) = expr {
                    self.expression(e, matches!(stmt, Stmt::ReturnStatement(_)), d, out);
                }
                if matches!(stmt, Stmt::ThrowStatement(_))
                    && !self.regions.iter().any(|r| r.handles(stmt))
                {
                    // A helper nested in a larger expression has its own CFG.
                    // Its exceptional exit cannot be joined to the caller.
                    self.analysis.partial |= self.nested;
                }
                // A terminal return shares the implicit exit, so the common
                // finalizer can stay outside the branch.
                if terminal
                    && matches!(stmt, Stmt::ReturnStatement(_) | Stmt::ThrowStatement(_))
                    && !self
                        .regions
                        .iter()
                        .any(|r| r.handles(stmt) || matches!(r, Region::Call(..)))
                {
                    return;
                }
                self.jump(stmt, d, out);
            }
            Stmt::IfStatement(s) => {
                let nodes = self.analysis.expr(&s.test, &self.scope, d);
                self.emit(out, nodes);
                let yes = self.arm(&s.consequent, d, terminal);
                // A failed precondition before any workflow work has no
                // diagram of its own. Preserve every locally caught throw.
                if s.alternate.is_none()
                    && matches!(s.consequent.get_one_child(), Some(Stmt::ThrowStatement(_)))
                    && self.steps.len() == self.first_step
                    && !self
                        .regions
                        .iter()
                        .rev()
                        .take_while(|r| !matches!(r, Region::Call(..)))
                        .any(|r| matches!(r, Region::Catch | Region::Finally(_)))
                {
                    return;
                }
                let no = s.alternate.as_ref().map(|a| self.arm(a, d, terminal));
                out.push(Stmt::new_if_statement(
                    span,
                    Expr::new_null_literal(span, &self.ast),
                    yes,
                    no,
                    &self.ast,
                ));
            }
            Stmt::SwitchStatement(s) => {
                // Oxc links every test to every later test. Bound that quadratic
                // work by the maximum number of paths the wire format permits.
                if s.cases.len() + usize::from(s.cases.iter().all(|c| c.test.is_some())) > 64 {
                    self.analysis.partial = true;
                    return;
                }
                let nodes = self.analysis.expr(&s.discriminant, &self.scope, d);
                self.emit(out, nodes);
                let mut cases = ArenaVec::new_in(&self.ast);
                self.regions.push(Region::Switch);
                for c in &s.cases {
                    let test = c.test.as_ref().map(|e| {
                        self.check_unmodeled(e, d);
                        Expr::new_null_literal(c.span, &self.ast)
                    });
                    let body = self.body(&c.consequent, d, false);
                    cases.push(SwitchCase::new(c.span, test, body, &self.ast));
                }
                self.regions.pop();
                out.push(Stmt::new_switch_statement(
                    span,
                    Expr::new_null_literal(span, &self.ast),
                    cases,
                    &self.ast,
                ));
            }
            Stmt::TryStatement(s) => {
                // Oxc attaches a Finalize edge to *every* protected block.
                // Keep cleanup on normal completion and on jumps leaving
                // this region so we retain the right continuation afterward.
                if let Some(f) = &s.finalizer {
                    self.regions.push(Region::Finally(&f.body));
                }
                if s.handler.is_some() {
                    self.regions.push(Region::Catch);
                }
                let body = self.body(&s.block.body, d, terminal);
                if let Some(handler) = &s.handler {
                    self.regions.pop();
                    let caught = self.body(&handler.body.body, d, terminal);
                    out.push(Stmt::new_try_statement(
                        span,
                        BlockStatement::boxed(s.block.span, body, &self.ast),
                        Some(CatchClause::boxed(
                            handler.span,
                            None,
                            BlockStatement::boxed(handler.body.span, caught, &self.ast),
                            &self.ast,
                        )),
                        None,
                        &self.ast,
                    ));
                } else {
                    out.extend(body);
                }
                if let Some(f) = &s.finalizer {
                    self.regions.pop();
                    out.extend(self.body(&f.body, d, terminal));
                }
            }
            Stmt::LabeledStatement(s) => {
                self.regions.push(Region::Label(s.label.name.as_str()));
                let arm = self.arm(&s.body, d, terminal);
                self.regions.pop();
                out.push(Stmt::new_labeled_statement(
                    span,
                    s.label.clone_in(self.ast.allocator()),
                    arm,
                    &self.ast,
                ));
            }
            _ => {
                let (body, input) = match stmt {
                    Stmt::ForOfStatement(s) => (&s.body, Some(&s.right)),
                    Stmt::ForInStatement(s) => (&s.body, Some(&s.right)),
                    Stmt::WhileStatement(s) => (&s.body, Some(&s.test)),
                    Stmt::DoWhileStatement(s) => {
                        self.check_unmodeled(&s.test, d);
                        (&s.body, None)
                    }
                    Stmt::ForStatement(s) => {
                        if let Some(e) = s.init.as_ref().and_then(ForStatementInit::as_expression) {
                            let nodes = self.analysis.expr(e, &self.scope, d);
                            self.emit(out, nodes);
                        }
                        if let Some(update) = &s.update {
                            self.check_unmodeled(update, d);
                        }
                        (&s.body, s.test.as_ref())
                    }
                    _ => return,
                };
                if let Some(input) = input {
                    let nodes = self.analysis.expr(input, &self.scope, d);
                    self.emit(out, nodes);
                }
                self.regions.push(Region::Loop);
                let arm = self.arm(body, d, false);
                self.regions.pop();
                if matches!(stmt, Stmt::DoWhileStatement(_)) {
                    out.push(Stmt::new_do_while_statement(
                        span,
                        arm,
                        Expr::new_null_literal(span, &self.ast),
                        &self.ast,
                    ));
                    return;
                }
                out.push(Stmt::new_while_statement(
                    span,
                    Expr::new_null_literal(span, &self.ast),
                    arm,
                    &self.ast,
                ));
            }
        }
    }

    // A case test or loop update can run conditionally. Do not silently
    // present the result as complete when it contains workflow work.
    fn check_unmodeled(&mut self, e: &'a Expr<'a>, d: usize) {
        if !self.analysis.expr(e, &self.scope, d).is_empty() {
            self.analysis.partial = true;
        }
    }

    fn jump(&mut self, stmt: &'a Stmt<'a>, d: usize, out: &mut Body<'b>) {
        if self.regions.last().is_some_and(|r| !r.handles(stmt))
            && let Some(mut region) = self.regions.pop()
        {
            if let Region::Finally(cleanup) = region {
                self.regions.push(Region::Cleanup);
                out.extend(self.body(cleanup, d, false));
                self.regions.pop();
            }
            // A jump in a copied finalizer can override the pending jump.
            // Its lexical target in the reduced AST may differ from JS.
            if matches!(region, Region::Cleanup)
                && (matches!(stmt, Stmt::BreakStatement(_) | Stmt::ContinueStatement(_))
                    || (matches!(stmt, Stmt::ThrowStatement(_))
                        && self.regions.iter().any(|r| r.handles(stmt))))
            {
                self.analysis.partial = true;
            }
            if let Region::Call(_, caller) = &mut region {
                std::mem::swap(&mut self.scope, caller);
            }
            self.jump(stmt, d + 1, out);
            if let Region::Call(_, caller) = &mut region {
                std::mem::swap(&mut self.scope, caller);
            }
            self.regions.push(region);
            return;
        }
        let jump = match stmt {
            Stmt::BreakStatement(_) | Stmt::ContinueStatement(_) => {
                stmt.clone_in(self.ast.allocator())
            }
            // A copied finalizer can sit inside the try it just left.
            // An uncaught throw exits the workflow, bypassing that handler.
            Stmt::ThrowStatement(_) if self.regions.is_empty() => {
                Stmt::new_return_statement(stmt.span(), None, &self.ast)
            }
            Stmt::ThrowStatement(_) => Stmt::new_throw_statement(
                stmt.span(),
                Expr::new_null_literal(stmt.span(), &self.ast),
                &self.ast,
            ),
            _ => match self.regions.last() {
                Some(Region::Call(id, _)) => {
                    Stmt::new_break_statement(stmt.span(), Some(self.call_label(*id)), &self.ast)
                }
                _ => Stmt::new_return_statement(stmt.span(), None, &self.ast),
            },
        };
        out.push(jump);
    }
}
