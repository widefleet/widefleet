// Display only known fields. In particular never copy a predicate's source
// text (it may contain credentials) or serialize arbitrary option objects.
use super::{Argument, Expr};
use crate::Options;
use oxc_ast::ast::{ObjectPropertyKind, UnaryOperator};

fn option<'a>(expr: &'a Expr<'a>, name: &str) -> Option<&'a Expr<'a>> {
    let Expr::ObjectExpression(obj) = expr else {
        return None;
    };
    for prop in obj.properties.iter().rev() {
        let ObjectPropertyKind::ObjectProperty(p) = prop else {
            return None;
        };
        if p.computed {
            return None;
        }
        if p.key.is_specific_static_name(name) {
            return Some(&p.value);
        }
    }
    None
}

fn text(e: &Expr<'_>) -> Option<String> {
    let Expr::StringLiteral(s) = e else {
        return None;
    };
    let value = s.value.as_str()?;
    (!value.is_empty() && value.len() <= 128 && !value.chars().any(char::is_control))
        .then(|| value.to_owned())
}

fn duration(e: &Expr<'_>) -> Option<String> {
    if let Expr::NumericLiteral(n) = e {
        return (n.value.is_finite() && (0.0..=9e15).contains(&n.value))
            .then(|| format!("{} ms", n.value));
    }
    text(e).filter(|s| {
        s.starts_with(|c: char| c.is_ascii_digit())
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.'))
    })
}

pub(super) fn options(key: &str, args: &[Argument<'_>]) -> Options {
    let mut result = Options::default();
    let Some(o) = args.get(1).and_then(Argument::as_expression) else {
        return result;
    };
    match key {
        "sleep" => result.duration = duration(o),
        "sleepUntil" => {
            if let Expr::NumericLiteral(n) = o
                && (0.0..=8.64e15).contains(&n.value)
            {
                result.duration = Some(format!("{}", n.value))
            }
        }
        "waitForEvent" => result.event_type = option(o, "type").and_then(text),
        "do" => {
            if let Some(retries) = option(o, "retries") {
                if let Some(Expr::NumericLiteral(n)) = option(retries, "limit")
                    && (0.0..=u32::MAX as f64).contains(&n.value)
                    && n.value.fract() == 0.0
                {
                    result.retries = Some(n.value as u32)
                }
                result.delay = option(retries, "delay").and_then(duration);
                result.backoff = option(retries, "backoff").and_then(text).and_then(|b| {
                    ["constant", "linear", "exponential"]
                        .into_iter()
                        .find(|v| *v == b)
                });
            }
        }
        _ => (),
    }
    result.timeout = option(o, "timeout").and_then(duration);
    result
}

pub(super) fn condition(e: &Expr<'_>) -> Option<String> {
    fn simple(e: &Expr<'_>, depth: u8) -> Option<String> {
        let d = depth.checked_sub(1)?;
        match e {
            Expr::Identifier(i) => Some(i.name.as_str().to_owned()),
            Expr::StaticMemberExpression(m) => Some(format!(
                "{}.{}",
                simple(&m.object, d)?,
                m.property.name.as_str()
            )),
            Expr::UnaryExpression(u) if u.operator == UnaryOperator::LogicalNot => {
                Some(format!("!{}", simple(&u.argument, d)?))
            }
            Expr::BinaryExpression(b) => Some(format!(
                "{} {} {}",
                simple(&b.left, d)?,
                b.operator.as_str(),
                simple(&b.right, d)?
            )),
            Expr::NumericLiteral(n) if n.value.abs() < 10000.0 => Some(n.value.to_string()),
            Expr::BooleanLiteral(b) => Some(b.value.to_string()),
            _ => None,
        }
    }
    simple(e, 4).filter(|v| v.len() <= 64)
}
