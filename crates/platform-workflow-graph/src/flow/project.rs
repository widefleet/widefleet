//! Project Oxc basic blocks into the nested workflow diagram.
use super::{Analysis, Node, Nodes, branch, path};
use oxc_ast::{AstKind, ast::Program};
use oxc_cfg::{
    BlockNodeId as Block, EdgeType, ErrorEdgeKind,
    graph::{
        algo::dominators::{Dominators, simple_fast},
        graph::DiGraph,
        visit::{EdgeRef, Reversed},
    },
};
use oxc_semantic::SemanticBuilder;
use std::collections::BTreeMap;

#[derive(Default)]
struct BlockData {
    steps: Nodes,
    labels: Option<(&'static str, &'static str)>,
    case: Option<&'static str>,
    guard: bool,
    throws: bool,
    do_until: Option<Block>,
}
type Graph = DiGraph<BlockData, ()>;

pub(super) fn diagram(
    program: &Program<'_>,
    mut steps: Vec<Nodes>,
    analysis: &mut Analysis<'_>,
) -> Option<Nodes> {
    let sem = SemanticBuilder::new()
        .with_build_nodes(true)
        .with_cfg(true)
        .build(program)
        .semantic;
    let cfg = &sem.cfg()?.graph;
    let ast = sem.nodes();
    let mut graph = Graph::new();
    for _ in cfg.node_indices() {
        graph.add_node(BlockData::default());
    }
    let exit = graph.add_node(BlockData::default());
    let mut loops = BTreeMap::new();
    for node in ast {
        let b = ast.cfg_id(node.id());
        match node.kind() {
            AstKind::EmptyStatement(s) => {
                graph[b].steps.append(steps.get_mut(s.span.start as usize)?)
            }
            AstKind::IfStatement(s) => {
                let test = &mut graph[ast.cfg_id(s.test.node_id())];
                test.guard = s.alternate.is_none();
                test.labels = Some(("if", "else"));
            }
            AstKind::ThrowStatement(_) => graph[b].throws = true,
            AstKind::TryStatement(s) => {
                let handler = ast.cfg_id(s.handler.as_ref()?.node_id());
                graph[b].labels = Some(("try", "catch"));
                graph.add_edge(b, handler, ());
            }
            AstKind::WhileStatement(s) => {
                let test = ast.cfg_id(s.test.node_id());
                graph[test].labels = Some(("loop", "exit"));
                let after = cfg
                    .edges(test)
                    .find(|e| matches!(e.weight(), EdgeType::Normal))?
                    .target();
                loops.insert(test, after);
            }
            AstKind::DoWhileStatement(s) => {
                graph[b].do_until = Some(
                    cfg.edges(ast.cfg_id(s.test.node_id()))
                        .find(|e| matches!(e.weight(), EdgeType::Normal))?
                        .target(),
                );
            }
            AstKind::SwitchCase(s) => {
                graph[b].case = Some(if s.test.is_some() { "case" } else { "default" })
            }
            _ => {}
        }
    }
    // Both graphs iterate edges in reverse insertion order. Copying in
    // iteration order restores source order (consequent first, then else).
    for b in cfg.node_indices() {
        for e in cfg.edges(b) {
            let next = e.target();
            // The discriminant already branches to every case. At a case
            // take only its body edge, preserving fallthrough between bodies.
            if graph[b].case.is_some() && !matches!(e.weight(), EdgeType::Jump) {
                continue;
            }
            let target = match e.weight() {
                EdgeType::Normal | EdgeType::Join => next,
                // A loop appears once. Its backedge and continue jumps
                // rejoin the path that skips the loop.
                EdgeType::Jump => loops.get(&next).copied().unwrap_or(next),
                EdgeType::Backedge => match loops.get(&next) {
                    Some(&after) => after,
                    None => continue,
                },
                EdgeType::Error(ErrorEdgeKind::Explicit) if graph[b].throws => next,
                _ => continue,
            };
            graph.add_edge(b, target, ());
        }
        if graph.neighbors(b).next().is_none() {
            graph.add_edge(b, exit, ());
        }
    }
    let entry = ast.cfg_id(program.body.first()?.node_id());
    // The nearest common post-dominator is the first block reached on
    // every path. Render it once, after all arms, even for nested exits.
    let joins = simple_fast(Reversed(&graph), exit);
    walk(&graph, &joins, entry, exit, 0, analysis)
}

fn walk(
    graph: &Graph,
    joins: &Dominators<Block>,
    mut b: Block,
    stop: Block,
    depth: usize,
    analysis: &mut Analysis<'_>,
) -> Option<Nodes> {
    let mut out = vec![];
    while b != stop {
        if !analysis.enter(depth) {
            return None;
        }
        let block = &graph[b];
        // A shared block can occur on several paths. Charge each copy
        // (including nested helper steps) before allocating the output.
        if !crate::bounded(&block.steps, 0, &mut analysis.remaining) {
            return None;
        }
        out.extend(block.steps.iter().cloned());
        let mut edges = graph.neighbors(b);
        let first = edges.next()?;
        // The first iteration is mandatory. Only wrap the body when
        // all paths rejoin at the loop exit, keeping early returns intact.
        if let Some(after) = block.do_until {
            if after == stop
                || joins
                    .dominators(first)?
                    .take_while(|&n| n != stop)
                    .any(|n| n == after)
            {
                let body = walk(graph, joins, first, after, depth + 1, analysis)?;
                out.extend(branch(vec![path("loop", body)]));
                b = after;
                continue;
            }
            analysis.partial = true;
        }
        if edges.next().is_none() {
            b = first;
            continue;
        }
        let join = joins.immediate_dominator(b)?;
        let mut paths = Vec::new();
        for (i, next) in graph.neighbors(b).enumerate() {
            let label = match block.labels {
                Some((yes, no)) => {
                    if i == 0 {
                        yes
                    } else {
                        no
                    }
                }
                None => graph[next].case.unwrap_or("skip"),
            };
            let nodes = walk(graph, joins, next, join, depth + 1, analysis)?;
            paths.push(path(label, nodes));
        }
        if block.labels == Some(("try", "catch")) && paths[1].nodes.is_empty() {
            paths.pop();
        }
        // Flatten consecutive early returns without nesting every guard.
        if block.guard
            && let [Node::Branch { paths: nested }] = paths[1].nodes.as_mut_slice()
            && nested.first()?.label == "if"
        {
            nested[0].label = "else if";
            let rest = std::mem::take(nested);
            paths.pop();
            paths.extend(rest);
        }
        out.extend(branch(paths));
        b = join;
    }
    Some(out)
}
