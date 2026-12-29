/** Runs both loops on the same scripted model replies, without a network. */

import type { AgentEvent } from "@agent/schemas";
import OpenAI from "openai";
import { describe, expect, it } from "vitest";
import { runAgent } from "./loop.ts";
import { runAgentWithAiSdk } from "./loop-ai-sdk.ts";

type Delta = Record<string, unknown>;
interface ModelRequest {
    messages: { role: string; content: string }[];
    tools: { function: { parameters: Record<string, unknown> } }[];
    reasoning_effort?: string;
}

/** Answers each model call with the next reply, in the provider's stream format. */
function scriptedFetch(replies: Delta[][], requests: ModelRequest[]): typeof fetch {
    return async (_url, init) => {
        const reply = replies[Math.min(requests.length, replies.length - 1)] ?? [];
        requests.push(JSON.parse(String(init?.body)));
        const chunk = (delta: Delta, finish_reason: string | null) =>
            `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
        const reason = reply.some((delta) => delta.tool_calls) ? "tool_calls" : "stop";
        const body = [...reply.map((delta) => chunk(delta, null)), chunk({}, reason), "data: [DONE]\n\n"];
        return new Response(body.join(""), { headers: { "content-type": "text/event-stream" } });
    };
}

const tool = (id: string, name: string, args: string): Delta => ({
    tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: args } }],
});

const replies: Record<string, Delta[][]> = {
    "text only": [[{ content: "Hi " }, { content: "there." }]],
    "one tool call": [
        [tool("a", "estimate_kv_cache", '{"model":"llama-3.1-8b","seqLen":4096,"batchSize":1}')],
        [{ content: "0.5 GiB." }],
    ],
    "wrong value, then corrected": [
        [tool("a", "estimate_kv_cache", '{"model":"qwen3-32b","seqLen":1024,"batchSize":2.5}')],
        [tool("b", "estimate_kv_cache", '{"model":"qwen3-32b","seqLen":1024,"batchSize":2}')],
        [{ content: "0.5 GiB." }],
    ],
    "text before a tool call": [
        [{ content: "Let me check. " }, tool("a", "lookup_model", '{"name":"mistral-7b"}')],
        [{ content: "It has 32 layers." }],
    ],
    "text before the step limit": [
        [{ content: "Again. " }, tool("a", "lookup_model", '{"name":"mistral-7b"}')],
    ],
    "unknown tool": [[tool("a", "rm_rf", "{}")], [{ content: "No such tool." }]],
    "broken JSON": [[tool("a", "lookup_model", "{not json")], [{ content: "Sorry." }]],
    "step limit": [[tool("a", "lookup_model", '{"name":"mistral-7b"}')]],
};

async function runBoth(name: string) {
    const script = replies[name] ?? [];
    const common = { message: "x", model: "m", maxSteps: 3 };
    const server = { baseURL: "http://model.test/v1", apiKey: "local" };
    const byHand: ModelRequest[] = [];
    const bySdk: ModelRequest[] = [];
    const client = new OpenAI({ ...server, fetch: scriptedFetch(script, byHand) });
    const events = {
        byHand: await outline(runAgent({ ...common, client })),
        bySdk: await outline(
            runAgentWithAiSdk({ ...common, ...server, fetch: scriptedFetch(script, bySdk) }),
        ),
    };
    return { events, requests: { byHand, bySdk } };
}

/** The events without the two fields that differ on purpose: error text and duration. */
async function outline(events: AsyncGenerator<AgentEvent>): Promise<unknown[]> {
    const seen: unknown[] = [];
    for await (const event of events) {
        if (event.type === "tool_result") {
            seen.push({ type: event.type, ok: event.ok, result: event.ok ? event.result : "error text" });
        } else if (event.type === "tool_call") {
            seen.push({ type: event.type, toolName: event.toolName });
        } else {
            seen.push(event);
        }
    }
    return seen;
}

describe("loop.ts and loop-ai-sdk.ts", () => {
    it.each(Object.keys(replies))("give the same events: %s", async (name) => {
        const { events, requests } = await runBoth(name);
        expect(events.bySdk).toEqual(events.byHand);
        expect(requests.bySdk).toHaveLength(requests.byHand.length);
    });

    it("send the model the same messages, tools and reasoning effort", async () => {
        const { requests } = await runBoth("text only");
        const [byHand, bySdk] = [requests.byHand[0], requests.bySdk[0]].map((request) => ({
            messages: request?.messages,
            reasoning_effort: request?.reasoning_effort,
            // `$schema` names the version of JSON Schema. The two differ there.
            tools: request?.tools.map((tool) => ({
                ...tool.function,
                parameters: { ...tool.function.parameters, $schema: undefined },
            })),
        }));
        expect(bySdk).toEqual(byHand);
    });

    it("tell the model about broken JSON in different words", async () => {
        const { requests } = await runBoth("broken JSON");
        expect(requests.byHand[1]?.messages.at(-1)?.content).toContain(
            "Arguments were not valid JSON. Re-emit them as a JSON object.",
        );
        expect(requests.bySdk[1]?.messages.at(-1)?.content).toMatch(
            /^AI_InvalidToolInputError: Invalid input for tool lookup_model: AI_JSONParseError/,
        );
    });
});
