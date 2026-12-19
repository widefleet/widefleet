import type { WorkflowNode } from "@platform/contracts";

type Block = Extract<WorkflowNode, { paths: unknown }>;

type Parallel = Extract<WorkflowNode, { kind: "parallel" }>;

type Step = Extract<WorkflowNode, { kind: "do" | "sleep" | "sleepUntil" | "waitForEvent" }>;

type Box = { width: number; height: number; draw: (x: number, y: number) => void };

type Tile = {
  x: number;
  y: number;
  width: number;
  height: number;
  lines: string[];
  detail: string[];
  icon?: Step["kind"] | undefined;
  toggle?: WorkflowNode | undefined;
};

const gap = 24;

const blank: Box = { width: 0, height: 0, draw: () => {} };

const last = (box: Box, y: number) => y + box.height;

function details(n: Step) {
  const duration = n.duration?.replace(/^(\d+)000 ms$/, "$1 s");

  const values = [
    n.eventType,
    duration,
    n.timeout && "Timeout " + n.timeout,
    n.retries !== undefined ? n.retries + " retries" : undefined,
    n.delay,
    n.backoff,
  ].filter((v) => v !== undefined);

  return values.length ? wrap(values.join(" · "), 30) : [];
}

function wrap(text: string, max: number) {
  const lines: string[] = [];
  let line = "";

  for (const char of text) {
    if (line.length >= max) {
      const split = Math.max(line.lastIndexOf(" "), line.lastIndexOf("-")) + 1;
      const at = split >= max / 2 ? split : line.length;
      lines.push(line.slice(0, at));
      line = line.slice(at);
    }

    line += char;
  }

  return [...lines, line];
}

// Coordinates are relative to the centre of each block's top edge. The
// analyzer supplies the joins and exits. Folding only changes geometry.
export function workflowLayout(
  nodes: WorkflowNode[],
  folded: ReadonlySet<WorkflowNode> = new Set(),
) {
  const tiles: Tile[] = [];
  const edges: string[] = [];
  const frames: { x: number; y: number; width: number; height: number }[] = [];
  const dots: { x: number; y: number }[] = [];
  const controls: WorkflowNode[] = [];
  const definitions = new Map<number, Extract<WorkflowNode, { kind: "call" }>>();

  // Index before folding. A visible call can reference a collapsed definition.
  function index(items: WorkflowNode[]) {
    for (const n of items) {
      if (n.kind === "call") definitions.set(n.definition, n);

      if ("nodes" in n) index(n.nodes);
      else if ("paths" in n) for (const path of n.paths) index(path.nodes);
      else if (n.kind === "parallel") for (const lane of n.lanes) index(lane.nodes);
    }
  }

  index(nodes);

  function line(x: number, y: number, to: number) {
    if (y !== to) edges.push(`M${x} ${y}V${to}`);
  }

  function arm(x: number, y: number, end: number, to: number) {
    if (x === end) return line(x, y, to);
    const r = Math.min(10, Math.abs(end - x), Math.abs(y - to));
    edges.push(
      `M${x} ${y}H${end - Math.sign(end - x) * r}Q${end} ${y} ${end} ${y + Math.sign(to - y) * r}V${to}`,
    );
  }

  function tile(text: string, toggle?: WorkflowNode, step?: Step): Box {
    const lines = wrap(text, step ? 26 : 29);
    const detail = step ? details(step) : [];

    const measure = (line: string, size: number) =>
      Array.from(line).reduce(
        (w, char) =>
          w +
          size *
            (/[ilI., ']/u.test(char)
              ? 0.35
              : /[MW@]/u.test(char) || char.charCodeAt(0) > 255
                ? 1
                : /[A-Z]/u.test(char)
                  ? 0.74
                  : 0.6),
        0,
      );

    const length = Math.max(
      ...lines.map((l) => measure(l, step ? 13 : 12)),
      ...detail.map((l) => measure(l, 11)),
    );

    const width = Math.max(step ? 54 : 39, Math.ceil(length) + (step ? 42 : toggle ? 32 : 18));
    const height = (step ? 38 : 24) + (lines.length - 1) * 17 + detail.length * 15;

    return {
      width,
      height,
      draw: (x, y) => tiles.push({ x, y, width, height, lines, detail, icon: step?.kind, toggle }),
    };
  }

  function stack(items: Box[], spacing = gap): Box {
    const width = Math.max(0, ...items.map((b) => b.width));
    const height = items.reduce((sum, b) => sum + b.height + spacing, -spacing);

    if (!items.length) return blank;

    return {
      width,
      height,
      draw(x, y) {
        for (const [i, b] of items.entries()) {
          if (i) line(x, y - spacing, y);
          b.draw(x, y);
          y += b.height + spacing;
        }
      },
    };
  }

  function frame(title: string, node: WorkflowNode, content: Box): Box {
    const tag = tile(title, node);
    const width = Math.max(tag.width, content.width) + 14;
    const height = tag.height + content.height + 32;

    return {
      width,
      height,
      draw(x, y) {
        frames.push({ x: x - width / 2, y: y + 12, width, height: height - 12 });
        tag.draw(x, y);
        line(x, y + tag.height, y + tag.height + 16);
        content.draw(x, y + tag.height + 16);
      },
    };
  }

  function fork(paths: { box: Box; stop: boolean }[], terminal = false): Box {
    const width = paths.reduce((sum, p) => sum + p.box.width + 18, -18);
    const height = Math.max(...paths.map((p) => p.box.height)) + 44;

    return {
      width,
      height,
      draw(x, y) {
        let left = x - width / 2;

        for (const { box, stop } of paths) {
          const cx = left + box.width / 2;
          arm(x, y, cx, y + 22);
          box.draw(cx, y + 22);

          if (!stop) arm(x, y + height, cx, y + 22 + box.height);
          left += box.width + 18;
        }

        if (terminal) return;

        if (paths.every((p) => p.stop)) line(x, y + height - 10, y + height);
      },
    };
  }

  // Pack non-overlapping intervals into the same column. A lane can
  // span several waits while shorter tasks continue alongside it.
  function parallel(node: Parallel): Box {
    const rows = Math.max(...node.lanes.map((l) => l.resolves));
    const cols: { end: number; width: number }[] = [];
    const heights = Array.from({ length: rows }, () => 0);

    const tasks = node.lanes.map((lane) => {
      const box = sequence(lane.nodes);
      let col = cols.find((c) => c.end <= lane.starts);

      if (!col) {
        col = { end: 0, width: 0 };
        cols.push(col);
      }

      col.end = lane.resolves;
      col.width = Math.max(col.width, box.width);
      heights[lane.starts] = Math.max(heights[lane.starts] ?? 0, box.height);

      return { box, col, lane };
    });

    const width = cols.reduce((sum, c) => sum + c.width + 12, -12);
    const offsets = [0];

    for (const h of heights) offsets.push((offsets.at(-1) ?? 0) + (h ? h + 40 : 0));
    const height = offsets.at(-1) ?? 0;

    const modes = [
      ...new Set(node.lanes.map((l) => l.mode).filter((m) => m !== "work" && m !== "await")),
    ];

    const label = modes.length === 1 ? "Promise." + modes[0] : "Parallel";

    const body: Box = {
      width,
      height,
      draw(x, y) {
        let left = x - width / 2;

        for (const col of cols) {
          const cx = left + col.width / 2;
          const column = tasks.filter((t) => t.col === col);
          let cursor = y;

          for (const { box, lane } of column) {
            const top = y + (offsets[lane.starts] ?? 0) + 20;

            if (cursor === y) arm(x, y, cx, top);
            else line(cx, cursor, top);
            box.draw(cx, top);
            cursor = last(box, top);
          }

          arm(x, y + height, cx, cursor);
          left += col.width + 12;
        }
      },
    };

    return stack([tile(label, node), body], 16);
  }

  function block(node: Block): Box {
    const [main, side, final] = node.paths;

    if (!main) return blank;
    const title = node.kind === "loop" && node.paths.length === 1 ? "do…while" : node.kind;
    const when = node.condition ? " " + node.condition : "";
    const label = (node.kind === "chain" ? main.label : title) + when;

    if (folded.has(node)) return tile(label, node);

    if (node.kind === "loop" || node.kind === "map")
      return frame(label, node, sequence(main.nodes));

    if (side?.label === "finally")
      return stack([
        frame("try", node, sequence(main.nodes)),
        frame("finally", node, sequence(side.nodes)),
      ]);

    if (node.kind === "chain" && !side) {
      if (main.label === "catch")
        return fork([
          { box: tile("success"), stop: false },
          { box: stack([tile("catch", node), sequence(main.nodes)], 14), stop: stops(main.nodes) },
        ]);

      return frame(main.label, node, sequence(main.nodes));
    }

    const finish = (box: Box) =>
      final?.label === "finally"
        ? stack([box, frame("finally", node, sequence(final.nodes))])
        : box;

    // Draw guards as a side exit and route empty arms around the body.
    if (side && node.kind !== "switch" && (!side.nodes.length || !main.nodes.length)) {
      const [run, skip] = main.nodes.length ? [main, side] : [side, main];
      const first = run.nodes[0];
      const tag = tile(run.label + (run === main ? when : ""), node);

      if (first?.kind === "exit" && run.nodes.length === 1) {
        const exit = tile(first.action);
        const width = tag.width + 2 * (exit.width + 10);

        return finish({
          width,
          height: tag.height,
          draw(x, y) {
            tag.draw(x, y);
            const right = x + tag.width / 2;
            edges.push(`M${right} ${y + 12}h10`);
            exit.draw(right + 10 + exit.width / 2, y);
          },
        });
      }

      const body = stack([tag, sequence(run.nodes)], 14);
      const bypass = tile(skip.label);
      const half = Math.max(body.width / 2 + 14, bypass.width + 24);
      const height = body.height + 50;

      return finish({
        width: half * 2,
        height,
        draw(x, y) {
          line(x, y, y + 25);
          arm(x, y, x + half, y + height / 2);
          arm(x, y + height, x + half, y + height / 2);
          bypass.draw(x + half - bypass.width / 2 - 9, y - 12);
          body.draw(x, y + 25);

          if (!stops(run.nodes)) line(x, y + 25 + body.height, y + height);
        },
      });
    }

    // Keep a short error handler beside the last step, even when the
    // protected body contains nested loops.
    if (
      node.kind === "try" &&
      side &&
      main.nodes.length > 1 &&
      side.nodes.length <= 2 &&
      !side.nodes.some((n) => "paths" in n)
    ) {
      const before = sequence(main.nodes.slice(0, -1));
      const tag = tile("try", node);
      const body = stack([tag, before], 16);
      const a = sequence(main.nodes.slice(-1));
      const b = sequence(side.nodes);
      const error = tile("catch");
      const half = Math.max(body.width / 2 + 18, Math.max(a.width, b.width) + 10);
      const top = body.height + 42;
      const height = top + 40 + Math.max(a.height, b.height) + 22;

      return finish({
        width: half * 2,
        height,
        draw(x, y) {
          const dx = half / 2;
          line(x, y, y + 20);
          body.draw(x, y + 20);
          line(x, y + 20 + body.height, y + top);
          arm(x, y + top, x - dx, y + top + 40);
          arm(x, y, x + half, y + top - 10);
          edges.push(`M${x + half} ${y + top - 10}q0 10 -10 10H${x + dx}`);
          error.draw(x + dx, y + top - 12);
          line(x + dx, y + top + 12, y + top + 40);
          a.draw(x - dx, y + top + 40);
          b.draw(x + dx, y + top + 40);

          if (!stops(main.nodes)) arm(x, y + height, x - dx, y + top + 40 + a.height);

          if (!stops(side.nodes)) arm(x, y + height, x + dx, y + top + 40 + b.height);
        },
      });
    }

    const arms = node.paths
      .filter((p) => node.kind !== "try" || p.label !== "finally")
      .map((p, i) => {
        const caption =
          p.label === "case"
            ? "case #" + (i + 1)
            : p.label + (i === 0 && node.kind === "if" ? when : "");

        const tag = tile(caption, i === 0 && node.kind !== "switch" ? node : undefined);
        const end = p.nodes.at(-1);

        return {
          box: p.nodes.length ? stack([tag, sequence(p.nodes)], 14) : tag,
          stop:
            stops(p.nodes) &&
            !(node.kind === "switch" && end?.kind === "exit" && end.action === "break"),
        };
      });

    const split = fork(arms, node.terminal);

    return finish(node.kind === "switch" ? stack([tile(label, node), split], 16) : split);
  }

  function stops(list: WorkflowNode[]) {
    const end = list.at(-1);

    return end?.kind === "exit" || (end && "terminal" in end && end.terminal === true) || false;
  }

  function item(n: WorkflowNode): Box {
    if ("paths" in n) {
      controls.push(n);

      return block(n);
    }

    switch (n.kind) {
      case "exit":
        return tile(n.action);
      case "barrier":
        return tile("await");
      case "wait":
        return tile(
          (n.mode === "await" ? "Await" : "Promise." + n.mode) + " #" + n.ids.join(", #"),
        );
      case "start":
        controls.push(n);

        return folded.has(n)
          ? tile("Start #" + n.id, n)
          : frame("Start #" + n.id, n, sequence(n.nodes));
      case "parallel":
      case "ref":
      case "call": {
        const content = n.kind === "ref" ? definitions.get(n.definition) : n;

        if (!content) return blank;

        const name =
          content.kind === "call" ? (content.name ?? "Helper " + content.definition) : "Parallel";

        controls.push(n);

        if (folded.has(n)) return tile(name, n);

        return content.kind === "parallel"
          ? parallel(content)
          : frame(name, n, sequence(content.nodes));
      }

      default:
        return tile(
          n.name === null
            ? n.namePrefix
              ? n.namePrefix + "…"
              : "Dynamic name"
            : n.name || "Unnamed step",
          undefined,
          n,
        );
    }
  }

  function sequence(list: WorkflowNode[]): Box {
    return stack(list.map(item));
  }

  // A single forwarding call has no siblings to distinguish it from.
  const graph = sequence(nodes.length === 1 && nodes[0]?.kind === "call" ? nodes[0].nodes : nodes);
  const width = graph.width + 20;
  const height = graph.height + 68;
  const x = width / 2;
  dots.push({ x, y: 10 });
  line(x, 10, 34);
  graph.draw(x, 34);

  if (!stops(nodes)) {
    line(x, height - 34, height - 10);
    dots.push({ x, y: height - 10 });
  }

  return { tiles, frames, dots, edges, width, height, controls };
}
