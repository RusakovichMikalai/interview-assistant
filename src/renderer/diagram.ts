// Integration diagram in a hint (11.8f). The model writes edges as text, one per
// line "From -> To: label", inside a ```diagram fence; this module lays the graph
// out left to right in layers and paints it as an SVG; a wide one scrolls sideways. No layout library: graphs
// are capped at about 8 nodes by the prompt.

export interface Edge {
  from: string;
  to: string;
  label: string;
}

const EDGE = /^(.+?)\s*(?:->|\u2192)\s*(.+?)(?:\s*:\s*(.*))?$/;

/** Diagram lines -> edges; lines that are not an edge are skipped. */
export function parseEdges(lines: string[]): Edge[] {
  const out: Edge[] = [];
  for (const l of lines) {
    const m = EDGE.exec(l.trim());
    if (m && m[1] && m[2]) out.push({ from: m[1], to: m[2], label: (m[3] ?? "").trim() });
  }
  return out;
}

/** Node -> layer (column). Sources sit in layer 0, every node right of all its
 *  predecessors (longest path). Back edges of cycles (found by DFS in the order
 *  nodes first appear) are ignored, so "A -> B" plus "B -> A" keeps A left. */
export function layers(edges: Edge[]): Map<string, number> {
  const nodes: string[] = [];
  for (const e of edges) for (const n of [e.from, e.to]) if (!nodes.includes(n)) nodes.push(n);
  const out = new Map(nodes.map((n) => [n, [] as Edge[]]));
  for (const e of edges) out.get(e.from)!.push(e);
  const forward: Edge[] = [];
  const state = new Map<string, 1 | 2>(); // 1 on the DFS stack, 2 done
  const visit = (n: string): void => {
    state.set(n, 1);
    for (const e of out.get(n)!) {
      if (state.get(e.to) === 1 || e.to === n) continue; // back edge or self-loop
      forward.push(e);
      if (!state.has(e.to)) visit(e.to);
    }
    state.set(n, 2);
  };
  for (const n of nodes) if (!state.has(n)) visit(n);
  const layer = new Map(nodes.map((n) => [n, 0]));
  // Forward edges form a DAG: nodes.length rounds of relaxation reach the longest path.
  for (let i = 0; i < nodes.length; i++)
    for (const e of forward) layer.set(e.to, Math.max(layer.get(e.to)!, layer.get(e.from)! + 1));
  return layer;
}

const SVG = "http://www.w3.org/2000/svg";
// Sizes below are the user-approved maximum (11.8f): never draw larger, even when
// the diagram is lower than the window. See AGENTS.md.
const FONT = 11;
const LABEL_FONT = 10;
const CHAR = 6.2; // average glyph width at FONT, px
const LABEL_CHAR = 5.6; // the same at LABEL_FONT
const LABEL_LINE = 10; // label wraps after this many characters
const BOX_H = 18;
const PAD = 8; // text padding inside a box, both sides together
const STAIR_Y = 15; // vertical step between nodes of one column
const STAIR_X = 6; // horizontal gap of a stair step
const MAX_SCALE = 1; // natural size: text as big as the hint text, never blown up to the window height

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** Where the ray from a box center along (dx, dy) leaves the box. */
function clip(cx: number, cy: number, hw: number, hh: number, dx: number, dy: number): [number, number] {
  const t = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
  return [cx + dx * t, cy + dy * t];
}

/** Label -> lines of at most LABEL_LINE characters, split on spaces. */
export function wrapLabel(label: string): string[] {
  const lines: string[] = [];
  for (const w of label.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + 1 + w.length <= LABEL_LINE) lines[lines.length - 1] = `${last} ${w}`;
    else lines.push(w);
  }
  return lines;
}

/** Node -> center y. Column 0 stacks in order of appearance; every later node
 *  aims at the mean y of its callers in earlier columns, nodes of a column keep
 *  one stair step apart, and the column is shifted back so it centers on those
 *  aims. This keeps arrows short and mostly level. */
export function rowsY(edges: Edge[], layer: Map<string, number>): Map<string, number> {
  const cols: string[][] = [];
  for (const [n, l] of layer) (cols[l] ??= []).push(n);
  const y = new Map<string, number>();
  cols.forEach((c, i) => {
    const aim = (n: string): number => {
      const ys = edges.filter((e) => e.to === n && layer.get(e.from)! < i).map((e) => y.get(e.from)!);
      return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 0;
    };
    const want = c.map((n, j) => ({ n, y: i ? aim(n) : j * STAIR_Y }));
    want.sort((a, b) => a.y - b.y);
    const placed: number[] = [];
    want.forEach((w, j) => placed.push(j ? Math.max(w.y, placed[j - 1]! + STAIR_Y) : w.y));
    const shift = (want.reduce((a, w) => a + w.y, 0) - placed.reduce((a, b) => a + b, 0)) / want.length;
    want.forEach((w, j) => y.set(w.n, placed[j]! + shift));
  });
  return y;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** Paint the edges as a layered left-to-right SVG; height fills the window via CSS
 *  (at most MAX_SCALE), width from the aspect ratio. Nodes of one column that sit
 *  closer than a box height step sideways like stairs, so the picture stays low. */
export function renderDiagram(edges: Edge[]): SVGSVGElement {
  const layer = layers(edges);
  const cols: string[][] = [];
  for (const [n, l] of layer) (cols[l] ??= []).push(n);
  const boxW = (n: string): number => n.length * CHAR + PAD;
  const wrapped = edges.map((e) => wrapLabel(e.label));
  const maxLine = Math.max(0, ...wrapped.flat().map((l) => l.length));
  const gap = Math.min(90, Math.max(30, maxLine * LABEL_CHAR + 12));
  const ys = rowsY(edges, layer);
  const pos = new Map<string, { x: number; y: number; hw: number }>();
  let x = 4;
  cols.forEach((c) => {
    const sorted = [...c].sort((a, b) => ys.get(a)! - ys.get(b)!);
    let right = x;
    let prev: { x: number; y: number; hw: number } | undefined;
    for (const n of sorted) {
      const hw = boxW(n) / 2;
      const y = ys.get(n)!;
      // A stair: overlapping rows move right past the previous box.
      const left = prev && y - prev.y < BOX_H + 4 ? prev.x + prev.hw + STAIR_X : x;
      prev = { x: left + hw, y, hw };
      pos.set(n, prev);
      right = Math.max(right, left + hw * 2);
    }
    x = right + gap;
  });
  const width = x - gap + 4;
  const top = Math.min(...[...pos.values()].map((p) => p.y)) - BOX_H / 2 - 6;
  for (const p of pos.values()) p.y -= top;
  const height = Math.max(...[...pos.values()].map((p) => p.y)) + BOX_H / 2 + 6;
  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, class: "diagram", "font-size": FONT }) as SVGSVGElement;
  const defs = svgEl("defs", {});
  const marker = svgEl("marker", { id: "arrow", viewBox: "0 0 10 10", refX: 10, refY: 5, markerWidth: 6, markerHeight: 6, orient: "auto" });
  marker.append(svgEl("path", { d: "M0,0 L10,5 L0,10 z", fill: "#555" }));
  defs.append(marker);
  svg.append(defs);
  const boxes: Rect[] = [...pos.values()].map((p) => ({ x: p.x - p.hw - 2, y: p.y - BOX_H / 2 - 2, w: p.hw * 2 + 4, h: BOX_H + 4 }));
  const curves: { k: number; pts: [number, number][] }[] = [];
  edges.forEach((e, k) => {
    const a = pos.get(e.from)!;
    const b = pos.get(e.to)!;
    if (a === b) return;
    // A forward edge is almost straight; a back edge bows out so a request/response
    // pair does not overlap. An arrow that would cross another box bends around it.
    const [mx, my] = [(a.x + b.x) / 2, (a.y + b.y) / 2];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const base = layer.get(e.to)! > layer.get(e.from)! ? 4 : 22;
    const at = (t: number, p0: number, p1: number, p2: number): number => (1 - t) ** 2 * p0 + 2 * t * (1 - t) * p1 + t * t * p2;
    const others = boxes.filter((r) => !(r.x < a.x && a.x < r.x + r.w && r.y < a.y && a.y < r.y + r.h) && !(r.x < b.x && b.x < r.x + r.w && r.y < b.y && b.y < r.y + r.h));
    const hits = (pts: [number, number][]): boolean => pts.some(([px, py]) => others.some((r) => px > r.x && px < r.x + r.w && py > r.y && py < r.y + r.h));
    const tries = [base, base + 16, base - 16, base + 32, base - 32, base + 48, base - 48].map((bow) => {
      const [cx, cy] = [mx + ((b.y - a.y) / len) * bow, my - ((b.x - a.x) / len) * bow];
      const [x1, y1] = clip(a.x, a.y, a.hw, BOX_H / 2, cx - a.x, cy - a.y);
      const [x2, y2] = clip(b.x, b.y, b.hw, BOX_H / 2, cx - b.x, cy - b.y);
      const pts: [number, number][] = [];
      for (let i = 0; i <= 24; i++) pts.push([at(i / 24, x1, cx, x2), at(i / 24, y1, cy, y2)]);
      return { d: `M${x1},${y1} Q${cx},${cy} ${x2},${y2}`, pts };
    });
    // shortcut: when every bend is blocked the plain arrow crosses a box; fine for <= 8 nodes.
    const { d, pts } = tries.find((c) => !hits(c.pts)) ?? tries[0]!;
    svg.append(svgEl("path", { d, fill: "none", stroke: "#555", "stroke-width": 1, "marker-end": "url(#arrow)" }));
    curves.push({ k, pts });
  });
  for (const [n, p] of pos) {
    svg.append(svgEl("rect", { x: p.x - p.hw, y: p.y - BOX_H / 2, width: p.hw * 2, height: BOX_H, rx: 5, fill: "#e8f0fe", stroke: "#4a6fa5" }));
    const t = svgEl("text", { x: p.x, y: p.y + FONT / 3, "text-anchor": "middle" });
    t.textContent = n;
    svg.append(t);
  }
  // Each label tries spots along its own arrow (on it, above, below) and takes the
  // one that covers the fewest boxes, earlier labels and other arrows.
  const placed: (Rect & { lines: string[] })[] = [];
  for (const { k, pts } of curves) {
    const lines = wrapped[k]!;
    if (!lines.length) continue;
    const w = Math.max(...lines.map((l) => l.length)) * LABEL_CHAR + 4;
    const h = lines.length * 11;
    let best: Rect | undefined;
    let bestCost = Infinity;
    for (const i of [12, 9, 15, 6, 18, 4, 20]) {
      const [px, py] = pts[i]!;
      for (const dy of [-(h / 2 + 3), h / 2 + 3, 0]) {
        const r = { x: px - w / 2, y: py + dy - h / 2, w, h };
        let cost = Math.abs(dy) * 0.5 + Math.abs(i - 12);
        for (const b of boxes) cost += overlap(r, b) * 10;
        for (const l of placed) cost += overlap(r, l) * 10;
        for (const c of curves)
          for (const [qx, qy] of c.pts) if (qx > r.x && qx < r.x + w && qy > r.y && qy < r.y + h) cost += c.k === k ? 15 : 40;
        cost += (Math.max(0, -r.y) + Math.max(0, r.y + h - height)) * 3;
        if (cost < bestCost) [best, bestCost] = [r, cost];
      }
    }
    placed.push({ ...best!, lines });
  }
  // A label may leave the box area: grow the view to keep it whole.
  const y0 = Math.min(0, ...placed.map((l) => l.y - 2));
  const y1 = Math.max(height, ...placed.map((l) => l.y + l.h + 2));
  svg.setAttribute("viewBox", `0 ${y0} ${width} ${y1 - y0}`);
  svg.setAttribute("style", `max-height: ${Math.round((y1 - y0) * MAX_SCALE)}px`);
  for (const l of placed) {
    // On top of lines and boxes.
    const cx = l.x + l.w / 2;
    const t = svgEl("text", { x: cx, y: l.y + 8.5, "text-anchor": "middle", "font-size": LABEL_FONT, class: "edge-label" });
    l.lines.forEach((line, j) => {
      const span = svgEl("tspan", { x: cx, dy: j ? 11 : 0 });
      span.textContent = line;
      t.append(span);
    });
    svg.append(t);
  }
  return svg;
}
