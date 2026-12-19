// Keep each statement in its lexical block. In particular, never copy the
// rest of a function into its branches or its finalizer into every exit.
use super::*;
use oxc_ast::ast::{ForStatementInit, Statement as Stmt, VariableDeclaration};

fn exit(action: &'static str) -> Node {
    Node::Exit { action }
}

fn ends(nodes: &[Node]) -> bool {
    matches!(
        nodes.last(),
        Some(
            Node::Exit { .. }
                | Node::Block(Block { terminal: true, .. })
                | Node::Call { terminal: true, .. }
        )
    )
}

// A return resumes the caller. Even a final throw can be bypassed by
// an earlier return, so only propagate a proven exceptional exit.
pub(super) fn throws(nodes: &[Node]) -> bool {
    let Some((last, prefix)) = nodes.split_last() else {
        return false;
    };
    if prefix.iter().any(|n| matches!(n, Node::Block(_))) {
        return false;
    }
    match last {
        Node::Exit { action: "throw" } | Node::Call { terminal: true, .. } => true,
        Node::Block(b) if b.kind == Kind::If => b.paths.iter().all(|p| throws(&p.nodes)),
        _ => false,
    }
}

// A break only leaves its own switch. A fallthrough inherits the next case's
// outcome. Keep return/throw separate from local jumps, even inside an if.
fn breaks_switch(nodes: &[Node]) -> bool {
    nodes.iter().any(|n| match n {
        Node::Exit { action: "break" } => true,
        Node::Block(Block {
            kind: Kind::If | Kind::Try,
            paths,
            ..
        }) => paths.iter().any(|p| breaks_switch(&p.nodes)),
        _ => false,
    })
}

fn try_exits(paths: &[Path], test: impl Fn(&[Node]) -> bool) -> bool {
    paths.iter().any(|p| p.label == "finally" && test(&p.nodes))
        || paths
            .iter()
            .filter(|p| p.label != "finally")
            .all(|p| test(&p.nodes))
}

pub(super) fn terminal(kind: Kind, paths: &[Path]) -> bool {
    match kind {
        Kind::If => paths.iter().all(|p| ends(&p.nodes)),
        Kind::Switch => paths
            .iter()
            .all(|p| ends(&p.nodes) && !breaks_switch(&p.nodes)),
        Kind::Try => try_exits(paths, ends),
        Kind::Loop | Kind::Map | Kind::Chain => false,
    }
}

impl<'a> Analysis<'a> {
    pub(super) fn sequence(
        &mut self,
        body: &'a [Stmt<'a>],
        mut scope: Scope<'a>,
        d: usize,
    ) -> Nodes {
        let mut nodes = self.body(body, &mut scope, d);
        if matches!(nodes.last(), Some(Node::Exit { action: "return" })) {
            nodes.pop();
        }
        nodes
    }

    fn declare(
        &mut self,
        vars: &'a VariableDeclaration<'a>,
        scope: &mut Scope<'a>,
        d: usize,
        out: &mut Nodes,
    ) {
        for decl in &vars.declarations {
            let Some(init) = &decl.init else { continue };
            let value = self.value(init, scope, d, out);
            Expressions {
                analysis: self,
                scope,
                depth: d,
                out,
            }
            .visit_binding_pattern(&decl.id);
            self.bind(scope, &decl.id, value, d);
            if let Some(key) = binding(&decl.id) {
                if let Some(f) = self.local_helper(init, scope) {
                    self.bind_helper(scope, key, f);
                } else if matches!(
                    init,
                    Expr::TemplateLiteral(_) | Expr::StringLiteral(_) | Expr::ArrayExpression(_)
                ) {
                    scope.labels.insert(key, init);
                }
            }
        }
    }

    fn arm(&mut self, stmt: &'a Stmt<'a>, scope: &mut Scope<'a>, d: usize) -> Nodes {
        self.body(std::slice::from_ref(stmt), scope, d)
    }

    // Symbol ids already distinguish block scopes. A fresh scope is only
    // needed when invoking a function with a different set of arguments.
    fn body(&mut self, body: &'a [Stmt<'a>], scope: &mut Scope<'a>, depth: usize) -> Nodes {
        let d = depth + 1;
        let mut out = vec![];
        for s in body {
            if let Stmt::FunctionDeclaration(f) = s
                && let Some(id) = f.id.as_ref().and_then(|id| id.symbol_id.get())
            {
                self.bind_helper(scope, id, Helper::Function(f));
            }
        }
        for stmt in body {
            if !self.enter(d) {
                break;
            }
            match stmt {
                Stmt::VariableDeclaration(v) => self.declare(v, scope, d, &mut out),
                Stmt::ExpressionStatement(s) => self.discard(&s.expression, scope, d, &mut out),
                Stmt::ReturnStatement(r) => {
                    if let Some(e) = &r.argument {
                        self.resolve(e, scope, d, &mut out);
                    }
                    out.push(exit("return"));
                }
                Stmt::ThrowStatement(t) => {
                    out.extend(self.expr(&t.argument, scope, d));
                    out.push(exit("throw"));
                }
                Stmt::BlockStatement(b) => out.extend(self.body(&b.body, scope, d)),
                Stmt::TryStatement(t) => {
                    let mut paths = vec![path("try", self.body(&t.block.body, scope, d))];
                    if let Some(h) = &t.handler {
                        paths.push(path("catch", self.body(&h.body.body, scope, d)));
                    }
                    if let Some(f) = &t.finalizer {
                        paths.push(path("finally", self.body(&f.body, scope, d)));
                    }
                    out.extend(block(Kind::Try, paths, None));
                }
                Stmt::IfStatement(s) => {
                    out.extend(self.expr(&s.test, scope, d));
                    let yes = self.arm(&s.consequent, scope, d);
                    let no = s
                        .alternate
                        .as_ref()
                        .map(|a| self.arm(a, scope, d))
                        .unwrap_or_default();
                    out.extend(block(
                        Kind::If,
                        vec![path("if", yes), path("else", no)],
                        metadata::condition(&s.test),
                    ));
                }
                Stmt::SwitchStatement(s) => {
                    out.extend(self.expr(&s.discriminant, scope, d));
                    let mut paths = Vec::new();
                    for (i, c) in s.cases.iter().enumerate() {
                        if let Some(test) = &c.test {
                            let test_nodes = self.expr(test, scope, d);
                            self.partial |= !test_nodes.is_empty();
                        }
                        let mut nodes = self.body(&c.consequent, scope, d);
                        if i + 1 < s.cases.len() && !ends(&nodes) {
                            nodes.push(exit("fallthrough"));
                        }
                        paths.push(path(
                            if c.test.is_some() { "case" } else { "default" },
                            nodes,
                        ));
                    }
                    if s.cases.iter().all(|c| c.test.is_some()) {
                        paths.push(path("skip", vec![]));
                    }
                    if let [only] = paths.as_mut_slice() {
                        // A lone default always runs. Its break exits the
                        // switch, not the surrounding block.
                        if matches!(only.nodes.last(), Some(Node::Exit { action: "break" })) {
                            only.nodes.pop();
                        }
                        out.append(&mut only.nodes);
                    } else {
                        out.extend(block(
                            Kind::Switch,
                            paths,
                            metadata::condition(&s.discriminant),
                        ));
                    }
                }
                Stmt::FunctionDeclaration(_)
                | Stmt::EmptyStatement(_)
                | Stmt::DebuggerStatement(_) => (),
                Stmt::ClassDeclaration(c) => self.check_class(c, scope),
                Stmt::BreakStatement(s) => {
                    self.partial |= s.label.is_some();
                    out.push(exit("break"));
                }
                Stmt::ContinueStatement(s) => {
                    self.partial |= s.label.is_some();
                    out.push(exit("continue"));
                }
                Stmt::LabeledStatement(s) => out.extend(self.arm(&s.body, scope, d)),
                _ => {
                    let (body, test, update) = match stmt {
                        Stmt::ForOfStatement(s) => {
                            if let oxc_ast::ast::ForStatementLeft::VariableDeclaration(v) = &s.left
                                && let Some(id) =
                                    v.declarations.first().and_then(|v| binding(&v.id))
                                && let Some(items) = self.literal_list(&s.right, scope)
                            {
                                if items.is_empty() {
                                    continue;
                                }
                                let mut expanded = vec![];
                                for item in items {
                                    let mut local = scope.clone();
                                    local.labels.insert(id, item);
                                    let body = self.arm(&s.body, &mut local, d);
                                    if ends(&body)
                                        || body.iter().any(|n| matches!(n, Node::Block(_)))
                                    {
                                        expanded.clear();
                                        break;
                                    }
                                    expanded.extend(body);
                                }
                                if !expanded.is_empty() {
                                    out.extend(expanded);
                                    continue;
                                }
                            }
                            out.extend(self.expr(&s.right, scope, d));
                            (&s.body, None, None)
                        }
                        Stmt::ForInStatement(s) => {
                            out.extend(self.expr(&s.right, scope, d));
                            (&s.body, None, None)
                        }
                        Stmt::WhileStatement(s) => (&s.body, Some(&s.test), None),
                        Stmt::ForStatement(s) => {
                            if let Some(init) = &s.init {
                                if let ForStatementInit::VariableDeclaration(v) = init {
                                    self.declare(v, scope, d, &mut out);
                                } else if let Some(e) = init.as_expression() {
                                    out.extend(self.expr(e, scope, d));
                                }
                            }
                            (&s.body, s.test.as_ref(), s.update.as_ref())
                        }
                        Stmt::DoWhileStatement(s) => (&s.body, None, Some(&s.test)),
                        _ => {
                            self.partial = true;
                            continue;
                        }
                    };
                    let mut nodes = test.map(|e| self.expr(e, scope, d)).unwrap_or_default();
                    nodes.extend(self.arm(body, scope, d));
                    if let Some(e) = update {
                        nodes.extend(self.expr(e, scope, d));
                    }
                    let mut paths = vec![path("loop", nodes)];
                    if !matches!(stmt, Stmt::DoWhileStatement(_)) {
                        paths.push(path("exit", vec![]));
                    }
                    out.extend(block(Kind::Loop, paths, test.and_then(metadata::condition)));
                }
            }
            if ends(&out) {
                break;
            }
        }
        out
    }
}
