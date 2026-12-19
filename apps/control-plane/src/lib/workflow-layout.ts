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
  toggle?: string | undefined;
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
export function workflowLayout(nodes: WorkflowNode[], folded: ReadonlySet<string> = new Set()) {
  const tiles: Tile[] = [];
  const edges: { from: number[]; to: number[]; path: string }[] = [];

  function connect(x: number, y: number, end: number, to: number, path: string) {
    const a = [x, y];
    const b = [end, to];
    edges.push({ from: y <= to ? a : b, to: y <= to ? b : a, path });
  }

  const frames: { x: number; y: number; width: number; height: number }[] = [];
  const dots: { x: number; y: number }[] = [];
  const controls: string[] = [];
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
    if (y !== to) connect(x, y, x, to, `M${x} ${y}V${to}`);
  }

  function arm(x: number, y: number, end: number, to: number, crossings: number[] = []) {
    if (x === end) return line(x, y, to);
    const r = Math.min(10, Math.abs(end - x), Math.abs(y - to));
    // Leave a gap where the horizontal segment crosses an open lane.
    let path = `M${x} ${y}`;

    for (const cx of crossings) {
      if (x < cx && cx < end) path += `H${cx - 4}M${cx + 4} ${y}`;
    }

    connect(
      x,
      y,
      end,
      to,
      `${path}H${end - Math.sign(end - x) * r}Q${end} ${y} ${end} ${y + Math.sign(to - y) * r}V${to}`,
    );
  }

  function tile(text: string, toggle?: string, step?: Step): Box {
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

  function frame(title: string, node: string | undefined, content: Box): Box {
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

  // Columns only allocate space. Every lane connects the split at its
  // start row to the join at its own wait, regardless of column reuse.
  function parallel(node: Parallel, key: string): Box {
    const waits = new Map(
      node.lanes.filter((l) => l.mode !== "work").map((l) => [l.resolves, l.mode]),
    );

    const caption = (mode: string) => (mode === "await" ? "Await" : "Promise." + mode);
    const mode = waits.size === 1 ? waits.values().next().value : undefined;
    const label = mode && mode !== "await" ? caption(mode) : "Parallel";
    const tag = tile(label, key);

    if (folded.has(key)) return tag;

    // Keep the first column clear for the continuation when waiting on
    // previously started work. Other columns may span several joins.
    const count = Math.max(...node.lanes.map((l) => l.resolves));

    const rows = Array.from({ length: count }, (_, i) => {
      const wait = waits.get(i + 1);
      const join = waits.size > 1 && wait ? tile(caption(wait)) : blank;

      return { join, split: 0, end: 0, height: 0, through: true };
    });

    const first = { end: 0, width: Math.max(...rows.map((r) => r.join.width)), x: 0 };
    const cols = [first];

    const tasks = node.lanes.map((lane, i) => {
      const box = sequence(lane.nodes, key + "." + i);
      const row = rows[lane.starts];

      if (!row) throw new Error("Missing start row");
      const immediate = lane.resolves === lane.starts + 1;
      let col = cols.find((c) => c.end <= lane.starts && (c !== first || immediate));

      if (!col) {
        col = { end: 0, width: 0, x: 0 };
        cols.push(col);
      }

      col.end = lane.resolves;
      col.width = Math.max(col.width, box.width);
      row.height = Math.max(row.height, box.height);

      if (immediate) row.through = false;

      return { box, col, row, lane };
    });

    let width = -12;

    for (const col of cols) {
      col.x = width + 12 + col.width / 2;
      width += col.width + 12;
    }

    let height = 0;

    for (const [i, row] of rows.entries()) {
      row.split = height;
      row.end = height + (row.height ? row.height + 40 : 20);
      height = row.end + (row.join.height ? row.join.height + 14 : 0) + (i + 1 < count ? 14 : 0);
    }

    const body: Box = {
      width,
      height,
      draw(x, y) {
        const left = x - width / 2;
        const spine = left + first.x;
        const split = (row: (typeof rows)[number]) => (row.split === 0 ? x : spine);
        const merge = (row: (typeof rows)[number]) => (row === rows.at(-1) ? x : spine);

        const crossings = (at: number) =>
          tasks
            .filter((t) => t.lane.starts < at && at < t.lane.resolves)
            .map((t) => left + t.col.x)
            .sort((a, b) => a - b);

        for (const { box, col, row, lane } of tasks) {
          const end = rows[lane.resolves - 1];

          if (!end) throw new Error("Missing wait row");
          const cx = left + col.x;
          const top = y + row.split + 20;
          arm(split(row), y + row.split, cx, top, crossings(lane.starts));
          box.draw(cx, top);
          arm(merge(end), y + end.end, cx, last(box, top), crossings(lane.resolves));
        }

        for (const [i, row] of rows.entries()) {
          const cx = merge(row);
          const bottom = y + row.end;

          if (row.through) {
            const mid = y + (row.split + row.end) / 2;
            arm(split(row), y + row.split, spine, mid);
            arm(cx, bottom, spine, mid);
          }

          if (row.join.height) {
            line(cx, bottom, bottom + 14);
            row.join.draw(cx, bottom + 14);
          }

          const next = rows[i + 1];

          if (next) line(cx, y + next.split - 14, y + next.split);
        }
      },
    };

    return stack([tag, body], 16);
  }

  function block(node: Block, key: string): Box {
    const [main, side, final] = node.paths;

    if (!main) return blank;
    const title = node.kind === "loop" && node.paths.length === 1 ? "do…while" : node.kind;
    const when = node.condition ? " " + node.condition : "";
    const label = (node.kind === "chain" ? main.label : title) + when;

    if (folded.has(key)) return tile(label, key);

    if (node.kind === "loop" || node.kind === "map")
      return frame(label, key, sequence(main.nodes, key));

    if (side?.label === "finally")
      return stack([
        frame("try", key, sequence(main.nodes, key + ".0")),
        frame("finally", undefined, sequence(side.nodes, key + ".1")),
      ]);

    if (node.kind === "chain" && !side) {
      if (main.label === "catch")
        return fork([
          { box: tile("success"), stop: false },
          {
            box: stack([tile("catch", key), sequence(main.nodes, key)], 14),
            stop: stops(main.nodes),
          },
        ]);

      return frame(main.label, key, sequence(main.nodes, key));
    }

    const cleanup = final?.label === "finally";

    const finish = (box: Box) =>
      cleanup ? stack([box, frame("finally", undefined, sequence(final.nodes, key + ".2"))]) : box;

    // Draw guards as a side exit and route empty arms around the body.
    if (!cleanup && side && node.kind !== "switch" && (!side.nodes.length || !main.nodes.length)) {
      const [run, skip] = main.nodes.length ? [main, side] : [side, main];
      const first = run.nodes[0];
      const tag = tile(run.label + (run === main ? when : ""), key);

      if (first?.kind === "exit" && run.nodes.length === 1) {
        const exit = tile(first.action);
        const width = tag.width + 2 * (exit.width + 10);

        return finish({
          width,
          height: tag.height,
          draw(x, y) {
            tag.draw(x, y);
            const right = x + tag.width / 2;
            connect(right, y + 12, right + 10, y + 12, `M${right} ${y + 12}h10`);
            exit.draw(right + 10 + exit.width / 2, y);
          },
        });
      }

      const body = stack([tag, sequence(run.nodes, key)], 14);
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
      const before = sequence(main.nodes.slice(0, -1), key + ".0");
      const tag = tile("try", key);
      const body = stack([tag, before], 16);
      const a = sequence(main.nodes.slice(-1), key + ".last");
      const b = sequence(side.nodes, key + ".1");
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
          connect(
            x + half,
            y + top - 10,
            x + dx,
            y + top,
            `M${x + half} ${y + top - 10}q0 10 -10 10H${x + dx}`,
          );
          error.draw(x + dx, y + top - 12);
          line(x + dx, y + top + 12, y + top + 40);
          a.draw(x - dx, y + top + 40);
          b.draw(x + dx, y + top + 40);

          if (cleanup || !stops(main.nodes)) arm(x, y + height, x - dx, y + top + 40 + a.height);

          if (cleanup || !stops(side.nodes)) arm(x, y + height, x + dx, y + top + 40 + b.height);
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

        const tag = tile(caption, i === 0 && node.kind !== "switch" ? key : undefined);
        const end = p.nodes.at(-1);

        return {
          box: p.nodes.length ? stack([tag, sequence(p.nodes, key + "." + i)], 14) : tag,
          stop:
            !cleanup &&
            stops(p.nodes) &&
            !(node.kind === "switch" && end?.kind === "exit" && end.action === "break"),
        };
      });

    const split = fork(arms, node.terminal);

    return finish(node.kind === "switch" ? stack([tile(label, key), split], 16) : split);
  }

  function stops(list: WorkflowNode[]) {
    const end = list.at(-1);

    return end?.kind === "exit" || (end && "terminal" in end && end.terminal === true) || false;
  }

  function item(n: WorkflowNode, key: string): Box {
    if ("paths" in n) {
      controls.push(key);

      return block(n, key);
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
        controls.push(key);

        return folded.has(key)
          ? tile("Start #" + n.id, key)
          : frame("Start #" + n.id, key, sequence(n.nodes, key));
      case "parallel":
      case "ref":
      case "call": {
        const content = n.kind === "ref" ? definitions.get(n.definition) : n;

        if (!content) return blank;

        controls.push(key);

        if (content.kind === "parallel") return parallel(content, key);
        const name = content.name ?? "Helper " + content.definition;

        return folded.has(key) ? tile(name, key) : frame(name, key, sequence(content.nodes, key));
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

  // Keys follow the call site so repeated helper bodies fold independently.
  function sequence(list: WorkflowNode[], prefix = ""): Box {
    return stack(list.map((n, i) => item(n, prefix + "." + i)));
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
