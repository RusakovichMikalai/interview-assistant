import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { anthropicAdapter, listModels, openaiCompatibleAdapter, parseModelIds } from "../src/main/llm/adapters/http";
import { AdapterError, LimitError, type LlmRequest } from "../src/shared/llm";

const REQ: LlmRequest = {
  system: "be brief",
  history: [{ user: "Interviewer: hi", reply: "NONE" }],
  question: "explain closures",
};

let server: Server | undefined;
afterEach(() => server?.close());

/** Start an HTTP server that replies with the given status/headers and SSE body. */
function serve(handler: (req: unknown) => { status?: number; headers?: Record<string, string>; sse?: string[] }) {
  return new Promise<string>((resolve) => {
    server = createServer((req, res) => {
      const out = handler(req);
      res.writeHead(out.status ?? 200, { "content-type": "text/event-stream", ...out.headers });
      for (const line of out.sse ?? []) res.write(line);
      res.end();
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server!.address();
      resolve(`http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}`);
    });
  });
}

async function collect(tokens: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const t of tokens) out.push(t);
  return out;
}

describe("anthropic adapter (6.2)", () => {
  it("streams content_block_delta text", async () => {
    const base = await serve(() => ({
      sse: [
        `data: ${JSON.stringify({ type: "message_start" })}\n\n`,
        `data: ${JSON.stringify({ type: "content_block_delta", delta: { text: "Hel" } })}\n\n`,
        `data: ${JSON.stringify({ type: "content_block_delta", delta: { text: "lo" } })}\n\n`,
        `data: ${JSON.stringify({ type: "message_stop" })}\n\n`,
      ],
    }));
    const a = anthropicAdapter({ profileId: "a", model: "m", apiKey: "k", baseUrl: base });
    expect(await collect(a.start(REQ).tokens)).toEqual(["Hel", "lo"]);
  });

  it("throws LimitError with resetAt from retry-after on 429", async () => {
    const base = await serve(() => ({ status: 429, headers: { "retry-after": "2" } }));
    const a = anthropicAdapter({ profileId: "a", model: "m", apiKey: "k", baseUrl: base });
    const before = Date.now();
    await expect(collect(a.start(REQ).tokens)).rejects.toSatisfy((e: unknown) => {
      return e instanceof LimitError && (e.resetAt ?? 0) >= before + 2000;
    });
  });
});

describe("openai-compatible adapter (6.2)", () => {
  it("streams choices[].delta.content and stops at [DONE]", async () => {
    const base = await serve(() => ({
      sse: [
        `data: ${JSON.stringify({ choices: [{ delta: { role: "assistant" } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: "foo" } }] })}\n\n`,
        `data: ${JSON.stringify({ choices: [{ delta: { content: "bar" } }] })}\n\n`,
        `data: [DONE]\n\n`,
      ],
    }));
    const a = openaiCompatibleAdapter({ profileId: "o", model: "m", apiKey: "k", baseUrl: base });
    expect(await collect(a.start(REQ).tokens)).toEqual(["foo", "bar"]);
  });

  it("appends /chat/completions to the base URL (regression: preset baseUrl is .../v1)", async () => {
    const seen: string[] = [];
    const base = await serve((req) => {
      seen.push((req as { url?: string }).url ?? "");
      return { sse: [`data: [DONE]\n\n`] };
    });
    for (const b of [base, `${base}/`, `${base}/chat/completions`]) {
      await collect(openaiCompatibleAdapter({ profileId: "o", model: "m", apiKey: "k", baseUrl: b }).start(REQ).tokens);
    }
    expect(seen).toEqual(["/chat/completions", "/chat/completions", "/chat/completions"]);
  });

  it("throws AdapterError on a 500", async () => {
    const base = await serve(() => ({ status: 500 }));
    const a = openaiCompatibleAdapter({ profileId: "o", model: "m", apiKey: "k", baseUrl: base });
    await expect(collect(a.start(REQ).tokens)).rejects.toBeInstanceOf(AdapterError);
  });

  it("abort() stops the stream", async () => {
    // Server that holds the connection open after one token.
    const base = await serve(() => ({
      sse: [`data: ${JSON.stringify({ choices: [{ delta: { content: "one" } }] })}\n\n`],
    }));
    const a = openaiCompatibleAdapter({ profileId: "o", model: "m", apiKey: "k", baseUrl: base });
    const s = a.start(REQ);
    const it = s.tokens[Symbol.asyncIterator]();
    expect((await it.next()).value).toBe("one");
    s.abort();
    // After abort the next pull settles (ends or throws AbortError); it must not hang.
    const settled = await Promise.race([
      it.next().then(() => "settled", () => "settled"),
      new Promise<string>((res) => setTimeout(() => res("hung"), 1000)),
    ]);
    expect(settled).toBe("settled");
  });
});

describe("model list (11.5d)", () => {
  it("reads ids from the OpenAI-compatible and the Anthropic shapes; anything else gives none", () => {
    expect(parseModelIds({ object: "list", data: [{ id: "deepseek-flash", owned_by: "deepseek" }, { id: "deepseek-v4-pro" }] })).toEqual([
      "deepseek-flash",
      "deepseek-v4-pro",
    ]);
    expect(parseModelIds({ data: [{ type: "model", id: "claude-haiku-5-5", display_name: "Haiku" }, { id: "claude-haiku-5-5" }], has_more: false })).toEqual([
      "claude-haiku-5-5",
    ]);
    expect([parseModelIds(null), parseModelIds({ models: [] }), parseModelIds({ data: [{ id: 3 }, null, {}] })]).toEqual([[], [], []]);
  });

  it("asks the right URL with the right auth and throws on a failed request", async () => {
    const seen: [string, Record<string, string>][] = [];
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      seen.push([String(url), init?.headers as Record<string, string>]);
      return String(url).includes("bad") ? new Response("no", { status: 401 }) : Response.json({ data: [{ id: "m1" }] });
    }) as typeof fetch;
    expect(await listModels("openai-compatible", { apiKey: "k", baseUrl: "https://api.deepseek.com/v1/", fetchImpl })).toEqual(["m1"]);
    expect(await listModels("anthropic", { apiKey: "k", fetchImpl })).toEqual(["m1"]);
    expect(seen).toEqual([
      ["https://api.deepseek.com/v1/models", { authorization: "Bearer k" }],
      ["https://api.anthropic.com/v1/models?limit=1000", { "x-api-key": "k", "anthropic-version": "2023-06-01" }],
    ]);
    await expect(listModels("openai-compatible", { apiKey: "k", baseUrl: "https://bad/v1", fetchImpl })).rejects.toThrow(/401/);
  });
});
