// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { layers, parseEdges, renderDiagram, rowsY, wrapLabel } from "../src/renderer/diagram";
import { renderBullets } from "../src/renderer/overlay";
import { systemPrompt } from "../src/main/hints/prompt";
import { looksLikeQuestion } from "../src/main/hints/trigger";

describe("hint diagram (11.8f)", () => {
  it("parses edges with and without a label and skips other lines", () => {
    expect(parseEdges(["Web -> API: REST", "API -> DB", "just text", "API ->"])).toEqual([
      { from: "Web", to: "API", label: "REST" },
      { from: "API", to: "DB", label: "" },
    ]);
  });

  it("lays nodes out left to right by longest path", () => {
    const l = layers(parseEdges(["Web -> API", "API -> DB", "Web -> DB", "API -> Kafka", "Kafka -> Billing"]));
    expect(Object.fromEntries(l)).toEqual({ Web: 0, API: 1, DB: 2, Kafka: 2, Billing: 3 });
  });

  it("keeps the first caller left in a request/response cycle", () => {
    const l = layers(parseEdges(["Client -> API: request", "API -> Client: response", "API -> API: retry"]));
    expect(Object.fromEntries(l)).toEqual({ Client: 0, API: 1 });
  });

  it("draws one box per node and one arrow per edge", () => {
    const svg = renderDiagram(parseEdges(["Web -> API: REST", "API -> DB: SQL", "DB -> API"]));
    expect(svg.querySelectorAll("rect")).toHaveLength(3);
    expect(svg.querySelectorAll("path[marker-end]")).toHaveLength(3);
    expect([...svg.querySelectorAll(".edge-label")].map((t) => t.textContent)).toEqual(["REST", "SQL"]);
    expect(svg.getAttribute("viewBox")).toMatch(/^0 -?[\d.]+ \d/);
  });

  it("renders the fenced block of a hint as one diagram item, also while streaming", () => {
    const ul = document.createElement("ul");
    renderBullets(ul, ["Point one", "```diagram", "Web -> API: REST", "API -> DB", "```", "Point two"]);
    expect([...ul.children].map((li) => li.className || li.textContent)).toEqual(["Point one", "diagram", "Point two"]);

    renderBullets(ul, ["Point one", "```diagram", "Web -> API: REST", "API -"]);
    expect(ul.querySelectorAll("li.diagram rect")).toHaveLength(2);
  });

  it("asks the model for the fenced edge list only on a drawing request", () => {
    expect(systemPrompt("en")).toContain("```diagram");
    expect(systemPrompt("en")).toContain("at most 8 components");
  });

  it("treats a drawing request without a question mark as a question", () => {
    expect(looksLikeQuestion("а теперь нарисуй схему интеграции заказов и оплаты")).toBe(true);
    expect(looksLikeQuestion("покажите архитектуру вашего сервиса")).toBe(true);
    expect(looksLikeQuestion("please draw the components")).toBe(true);
    expect(looksLikeQuestion("хорошо спасибо")).toBe(false);
  });

  it("wraps long labels and keeps a single child level with its caller", () => {
    expect(wrapLabel("событие OrderCreated в топик")).toEqual(["событие", "OrderCreated", "в топик"]);
    const edges = parseEdges(["A -> B", "A -> C", "B -> D"]);
    const y = rowsY(edges, layers(edges));
    expect(y.get("D")).toBe(y.get("B"));
    expect((y.get("B")! + y.get("C")!) / 2).toBe(y.get("A"));
  });

  it("steps a fan-out sideways like stairs: boxes never overlap and the picture stays low", () => {
    const svg = renderDiagram(parseEdges(["BFF -> Auth: token", "BFF -> Orders: orders", "BFF -> Catalog: goods", "BFF -> Cart: cart"]));
    const r = [...svg.querySelectorAll("rect")].map((e) => ["x", "y", "width", "height"].map((k) => +e.getAttribute(k)!));
    for (const [i, a] of r.entries())
      for (const b of r.slice(i + 1)) expect(a[0]! < b[0]! + b[2]! && b[0]! < a[0]! + a[2]! && a[1]! < b[1]! + b[3]! && b[1]! < a[1]! + a[3]!).toBe(false);
    expect(+svg.getAttribute("viewBox")!.split(" ")[3]!).toBeLessThan(110);
  });
});
