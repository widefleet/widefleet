// Project closed groups of promises to logical rows. A row is a dependency
// boundary, not elapsed time. Cross-block and repeated waits retain their IDs.
use super::{Lane, Node, Nodes};
use std::collections::{BTreeMap, BTreeSet};

fn uses(nodes: &[Node], counts: &mut BTreeMap<u32, usize>) {
    for node in nodes {
        match node {
            Node::Wait { ids, .. } => {
                for id in ids {
                    *counts.entry(*id).or_default() += 1
                }
            }
            Node::Block(b) => {
                for p in &b.paths {
                    uses(&p.nodes, counts)
                }
            }
            Node::Start { nodes, .. } | Node::Call { nodes, .. } => uses(nodes, counts),
            _ => (),
        }
    }
}

pub(super) fn project(nodes: Nodes) -> Nodes {
    let mut counts = BTreeMap::new();
    uses(&nodes, &mut counts);
    layout(nodes, &counts)
}

fn layout(nodes: Nodes, counts: &BTreeMap<u32, usize>) -> Nodes {
    let mut out = vec![];
    let mut open = BTreeSet::new();
    let mut begin = 0;
    for mut node in nodes {
        match &mut node {
            Node::Block(b) => {
                for path in &mut b.paths {
                    path.nodes = layout(std::mem::take(&mut path.nodes), counts)
                }
            }
            Node::Start { nodes, .. } | Node::Call { nodes, .. } => {
                *nodes = layout(std::mem::take(nodes), counts)
            }
            _ => (),
        }
        if matches!(&node,Node::Block(b) if b.paths.iter().all(|p|p.nodes.is_empty())) {
            continue;
        }
        match &node {
            Node::Start { id, .. } if counts.get(id) == Some(&1) => {
                if open.is_empty() {
                    begin = out.len();
                }
                open.insert(*id);
            }
            Node::Wait { ids, .. } if ids.iter().all(|id| open.contains(id)) => {
                for id in ids {
                    open.remove(id);
                }
                if open.is_empty() {
                    out.push(node);
                    let window = out.split_off(begin);
                    out.extend(lanes(window));
                    continue;
                }
            }
            Node::Wait { .. } | Node::Start { .. } | Node::Exit { .. } => open.clear(),
            Node::Barrier if open.is_empty() => continue,
            _ => (),
        }
        out.push(node);
    }
    out
}

fn lanes(window: Nodes) -> Nodes {
    let mut lanes: Vec<Lane> = vec![];
    let mut tasks = BTreeMap::new();
    let mut row = 0;
    for node in window {
        match node {
            Node::Start { id, nodes } => {
                tasks.insert(id, lanes.len());
                lanes.push(Lane {
                    starts: row,
                    resolves: row + 1,
                    mode: "await",
                    nodes,
                });
            }
            Node::Wait { mode, ids } => {
                for id in ids {
                    let lane = &mut lanes[tasks[&id]];
                    lane.resolves = row + 1;
                    lane.mode = mode;
                }
                row += 1;
            }
            other => {
                lanes.push(Lane {
                    starts: row,
                    resolves: row + 1,
                    mode: "work",
                    nodes: vec![other],
                });
                row += 1;
            }
        }
    }
    if lanes.len() == 1 && lanes[0].mode == "await" {
        return std::mem::take(&mut lanes[0].nodes);
    }
    vec![Node::Parallel { lanes }]
}

// One Oxc definition can produce different subgraphs at different sites.
// Intern the specialized body only after all waits and labels are known.
// The first call carries its definition. Later equivalent calls refer to it.
pub(super) fn share(
    nodes: &mut [Node],
    definitions: &mut BTreeMap<(u32, Vec<u8>), u32>,
) -> serde_json::Result<()> {
    for node in nodes {
        match node {
            Node::Call {
                definition,
                terminal,
                nodes,
                ..
            } => {
                let key = (*definition, serde_json::to_vec(nodes)?);
                if let Some(&id) = definitions.get(&key) {
                    *node = Node::Ref {
                        definition: id,
                        terminal: *terminal,
                    };
                } else {
                    share(nodes, definitions)?;
                    *definition = definitions.len() as u32 + 1;
                    definitions.insert(key, *definition);
                }
            }
            Node::Start { nodes, .. } => share(nodes, definitions)?,
            Node::Block(b) => {
                for p in &mut b.paths {
                    share(&mut p.nodes, definitions)?
                }
            }
            Node::Parallel { lanes } => {
                for lane in lanes {
                    share(&mut lane.nodes, definitions)?
                }
            }
            _ => (),
        }
    }
    Ok(())
}
