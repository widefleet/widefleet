// Track only values derived from run's step parameter. Names of functions,
// object properties and local aliases can all change during bundling.
use super::{
    Analysis, Expr, Expressions, Helper, Nodes, Scope, SymbolId, binding, conditional, helper,
    params,
};
use oxc_ast::StaticPropertyName;
use oxc_ast::ast::{
    BindingPattern, CallExpression, MemberExpression, ObjectPropertyKind, PropertyKey, Statement,
};
use std::collections::BTreeMap;
use std::rc::Rc;

fn property<'a>(key: &'a PropertyKey<'a>) -> Option<&'a str> {
    match key.static_name()? {
        StaticPropertyName::Borrowed(name) => name.as_str(),
        StaticPropertyName::Owned(_) => None,
    }
}

#[derive(Clone)]
pub(super) enum Value<'a> {
    Step,
    Task(&'static str, Vec<u32>),
    List(Vec<u32>),
    Method(&'a str),
    Fields(Rc<BTreeMap<&'a str, Value<'a>>>),
}

impl<'a> Value<'a> {
    fn field(&self, key: &'a str) -> Option<Self> {
        match self {
            Self::Step => Some(Self::Method(key)),
            Self::Fields(fields) => fields.get(key).cloned(),
            Self::Method(_) | Self::Task(..) | Self::List(_) => None,
        }
    }
}

// Only a direct return is transparent. A wrapper with additional control
// flow must go through the ordinary statement analysis.
fn forwarding_body<'a>(f: Helper<'a>) -> Option<(SymbolId, &'a Expr<'a>)> {
    let first = &params(f).items.first()?.pattern;
    let name = binding(first)?;
    let body = match f {
        Helper::Function(f) => f.body.as_ref()?.statements.as_slice(),
        Helper::Arrow(f) => {
            if let Some(expr) = f.get_expression() {
                return Some((name, expr));
            }
            f.body.as_function_body()?.statements.as_slice()
        }
    };
    let [Statement::ReturnStatement(ret)] = body else {
        return None;
    };
    Some((name, ret.argument.as_ref()?))
}

impl<'a> Analysis<'a> {
    // A method can capture a step without passing it to the constructor.
    // Use Oxc bindings so an unrelated class or shadowed name stays harmless.
    pub(super) fn check_class(&mut self, class: &oxc_ast::ast::Class<'a>, scope: &Scope<'a>) {
        let Some(id) = class.scope_id.get() else {
            return;
        };
        let scoping = &self.module.scoping;
        for &symbol in scope.values.keys().chain(scope.helpers.keys()) {
            for reference in scoping.get_resolved_references(symbol) {
                if !self.enter(0)
                    || scoping
                        .scope_ancestors(reference.scope_id())
                        .any(|s| s == id)
                {
                    self.partial = true;
                    return;
                }
            }
        }
    }

    pub(super) fn bind(
        &mut self,
        scope: &mut Scope<'a>,
        pattern: &'a BindingPattern<'a>,
        value: Option<Value<'a>>,
        depth: usize,
    ) {
        if !self.enter(depth) {
            return;
        }
        match pattern {
            BindingPattern::BindingIdentifier(id) => {
                if let (Some(key), Some(value)) = (id.symbol_id.get(), value) {
                    if self.module.reassigned(key) {
                        self.partial = true;
                    } else {
                        scope.values.insert(key, value);
                    }
                }
            }
            BindingPattern::ObjectPattern(obj) => {
                for p in &obj.properties {
                    let field = property(&p.key).and_then(|key| value.as_ref()?.field(key));
                    self.bind(scope, &p.value, field, depth + 1);
                }
                self.partial |= value.is_some() && obj.rest.is_some();
            }
            BindingPattern::AssignmentPattern(p) => self.bind(scope, &p.left, value, depth + 1),
            _ => self.partial |= value.is_some(),
        }
    }

    // Collect any steps evaluated while constructing an argument, even when
    // another field of the same object carries the step API to a helper.
    pub(super) fn value(
        &mut self,
        e: &'a Expr<'a>,
        scope: &Scope<'a>,
        depth: usize,
        out: &mut Nodes,
    ) -> Option<Value<'a>> {
        if !self.enter(depth) {
            return None;
        }
        if let Expr::UnaryExpression(u) = e
            && e.is_void()
        {
            self.discard(&u.argument, scope, depth + 1, out);
            return None;
        }
        if let Expr::Identifier(_) = e {
            return scope.values.get(&self.module.symbol(e)?).cloned();
        }
        if let Some(m) = e.get_member_expr() {
            let object = self.argument(m.object(), scope, depth + 1, out);
            if let MemberExpression::ComputedMemberExpression(key) = m
                && m.static_property_name().is_none()
            {
                let nodes = self.expr(&key.expression, scope, depth + 1);
                out.extend(if key.optional {
                    conditional("if", nodes)
                } else {
                    nodes
                });
            }
            let object = object?;
            if matches!(object, Value::Task(..)) {
                self.partial = true;
                return None;
            }
            // A method such as pop or splice can change which promises
            // remain in a list. Never reuse its initial contents as a join.
            if let Value::List(ids) = object {
                self.escaped.extend(ids);
                self.partial = true;
                return None;
            }
            let Some(key) = m.static_property_name().and_then(|k| k.as_str()) else {
                self.partial = true;
                return None;
            };
            return object.field(key);
        }
        if let Expr::ObjectExpression(obj) = e {
            let mut fields = BTreeMap::new();
            for prop in &obj.properties {
                match prop {
                    ObjectPropertyKind::ObjectProperty(p) => {
                        if p.computed
                            && let Some(key) = p.key.as_expression()
                        {
                            out.extend(self.expr(key, scope, depth + 1));
                        }
                        let value = self.argument(&p.value, scope, depth + 1, out);
                        if let Some(key) = property(&p.key) {
                            if let Some(v) = value {
                                fields.insert(key, v);
                            } else {
                                fields.remove(key);
                            }
                        } else {
                            self.partial |= value.is_some();
                        }
                    }
                    ObjectPropertyKind::SpreadProperty(p) => {
                        if let Some(v) = self.value(&p.argument, scope, depth + 1, out) {
                            let Value::Fields(source) = v else {
                                self.partial = true;
                                continue;
                            };
                            for (&key, item) in source.iter() {
                                if !self.enter(depth) {
                                    break;
                                }
                                fields.insert(key, item.clone());
                            }
                        }
                    }
                }
            }
            return (!fields.is_empty()).then(|| Value::Fields(Rc::new(fields)));
        }
        // Minifiers often combine a statement and a return into a comma
        // expression. Only its last operand supplies the returned promise.
        if let Expr::SequenceExpression(sequence) = e
            && let Some((last, prefix)) = sequence.expressions.split_last()
        {
            for item in prefix {
                self.discard(item, scope, depth + 1, out);
            }
            return self.value(last, scope, depth + 1, out);
        }
        if let Expr::ArrayExpression(array) = e {
            let mut ids = vec![];
            let mut unknown = false;
            for item in &array.elements {
                let Some(expr) = item.as_expression() else {
                    if let oxc_ast::ast::ArrayExpressionElement::SpreadElement(spread) = item {
                        out.extend(self.expr(&spread.argument, scope, depth + 1));
                    }
                    unknown = true;
                    continue;
                };
                match self.argument(expr, scope, depth + 1, out) {
                    Some(Value::Task("await", task)) => ids.extend(task),
                    Some(_) => {
                        self.partial = true;
                        unknown = true;
                    }
                    None => unknown = true,
                }
            }
            self.partial |= unknown && !ids.is_empty();
            return (!ids.is_empty() && !unknown).then_some(Value::List(ids));
        }
        if let Expr::CallExpression(call) = e {
            return self
                .wrapper(call, scope, depth)
                .or_else(|| self.call(call, scope, depth + 1, out));
        }
        if let Expr::ClassExpression(class) = e {
            self.check_class(class, scope);
            return None;
        }
        // Functions are deferred. Only invoke a known helper
        // at its call site, with that call's actual step arguments.
        if !matches!(
            e,
            Expr::FunctionExpression(_) | Expr::ArrowFunctionExpression(_)
        ) {
            oxc_ast_visit::walk_js::walk_expression(
                &mut Expressions {
                    analysis: self,
                    scope,
                    depth: depth + 1,
                    out,
                },
                e,
            );
        }
        None
    }

    // Recognize wrappers like const make = s => ({run: (n, f) => s.do(n, f)}).
    // Only methods that actually forward the name to this step count.
    fn wrapper(
        &mut self,
        call: &'a CallExpression<'a>,
        scope: &Scope<'a>,
        depth: usize,
    ) -> Option<Value<'a>> {
        let [arg] = call.arguments.as_slice() else {
            return None;
        };
        let id = self.module.symbol(arg.as_expression()?)?;
        if !matches!(scope.values.get(&id), Some(Value::Step)) {
            return None;
        }
        let symbol = self.module.symbol(&call.callee)?;
        let factory = scope
            .helpers
            .get(&symbol)
            .copied()
            .or_else(|| self.global_helper(symbol))?;
        let (param, Expr::ObjectExpression(obj)) = forwarding_body(factory)? else {
            return None;
        };
        let mut fields = BTreeMap::new();
        for prop in &obj.properties {
            if !self.enter(depth) {
                return None;
            }
            let ObjectPropertyKind::ObjectProperty(p) = prop else {
                return None;
            };
            let key = property(&p.key)?;
            let method = helper(&p.value)?;
            let (label, Expr::CallExpression(c)) = forwarding_body(method)? else {
                return None;
            };
            let m = c.callee.as_member_expression()?;
            if self.module.symbol(m.object())? != param
                || self.module.symbol(c.arguments.first()?.as_expression()?)? != label
            {
                return None;
            }
            fields.insert(key, Value::Method(m.static_property_name()?.as_str()?));
        }
        (!fields.is_empty()).then(|| Value::Fields(Rc::new(fields)))
    }
}
