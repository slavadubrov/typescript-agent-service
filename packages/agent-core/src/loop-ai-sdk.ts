/**
 * The same agent, written with the Vercel AI SDK.
 *
 * This file exists so you can compare it with `loop.ts`. For the same model
 * replies both files give the same events; `loop-parity.test.ts` checks this.
 * Three things differ: the error text the model reads after a wrong call,
 * the order of events when one reply asks for two tools, and a failed model
 * call, which is an `error` event here and an exception in `loop.ts`. There is
 * no `signal` option here; `streamText` takes one as `abortSignal`.
 *
 * What disappears compared with the hand-written loop:
 *
 *   - accumulating streamed tool-call fragments by index;
 *   - JSON.parse of the arguments, and the error path when that fails;
 *   - Zod validation of the parsed arguments;
 *   - appending assistant and tool messages in the provider's exact format;
 *   - the `for` loop and the step counter.
 *
 * What you give up: the ability to see any of it. When a model emits arguments
 * that fail validation, `loop.ts` lets you decide what the model is told.
 * Here that behaviour lives behind `repairToolCall` and you configure it
 * rather than write it.
 *
 * Switching providers is the other half of the trade. `createOpenAICompatible`
 * points at vLLM the same way the raw client does. For Anthropic or Gemini you
 * replace the provider here (and add its package); in `loop.ts` you rewrite
 * the request and the stream handling.
 */

import type { AgentEvent } from "@agent/schemas";
import { EstimateKvCacheInput, LookupModelInput } from "@agent/schemas";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { ToolSet } from "ai";
import { stepCountIs, streamText, tool } from "ai";
import { DEFAULT_SYSTEM } from "./loop.ts";
import { kvCacheGiB, lookupModel } from "./tools.ts";

export interface AiSdkRunOptions {
    message: string;
    model: string;
    baseURL: string;
    apiKey: string;
    maxSteps?: number;
    system?: string;
    /** Injected by the test, which answers without a network. */
    fetch?: typeof fetch;
}

/**
 * The AI SDK's tool format. `inputSchema` takes the Zod schema directly -- no
 * JSON Schema conversion step, because the SDK does it internally.
 *
 * A `ToolSet` is a plain object keyed by tool name, so the key is the name.
 * That is tidier than the array-with-a-name-field in `tools.ts`, and it is
 * also why the two files cannot share a registry. The names, descriptions and
 * schemas are the same, so both loops offer the model the same tools.
 */
const aiSdkTools = {
    lookup_model: tool({
        description:
            "Look up the architecture constants (layers, KV heads, head dim, KV dtype) for a served model.",
        inputSchema: LookupModelInput,
        // Passed on to the provider, as in loop.ts.
        strict: true,
        execute: async ({ name }) => lookupModel(name),
    }),
    estimate_kv_cache: tool({
        description: "Estimate KV-cache VRAM in GiB for a model at a given sequence length and batch size.",
        inputSchema: EstimateKvCacheInput,
        strict: true,
        execute: async ({ model, seqLen, batchSize }) => {
            const spec = lookupModel(model);
            return {
                model: spec.name,
                seqLen,
                batchSize,
                kvCacheGiB: Number(kvCacheGiB(spec, seqLen, batchSize).toFixed(3)),
            };
        },
    }),
} satisfies ToolSet;

export async function* runAgentWithAiSdk(options: AiSdkRunOptions): AsyncGenerator<AgentEvent> {
    const provider = createOpenAICompatible({
        name: "openai-compatible",
        baseURL: options.baseURL,
        apiKey: options.apiKey,
        fetch: options.fetch,
    });

    const result = streamText({
        model: provider.chatModel(options.model),
        system: options.system ?? DEFAULT_SYSTEM,
        prompt: options.message,
        tools: aiSdkTools,
        // The same setting as `reasoning_effort: "none"` in loop.ts.
        providerOptions: { openaiCompatible: { reasoningEffort: "none" } },
        // `stopWhen` replaces the `for (let step = 0; ...)` in loop.ts. It
        // takes a condition, so "stop after N steps" is one of several
        // policies rather than the only one the loop structure allows.
        stopWhen: stepCountIs(options.maxSteps ?? 6),
    });

    let text = "";
    let steps = 0;
    const startedAt = new Map<string, number>();
    const durationMs = (callId: string) =>
        Math.round(performance.now() - (startedAt.get(callId) ?? performance.now()));

    // `fullStream` yields every part, not just text. `result.textStream` gives
    // you only the deltas, which is what you want for a plain chat UI.
    for await (const part of result.fullStream) {
        switch (part.type) {
            case "text-delta":
                text += part.text;
                yield { type: "text", delta: part.text };
                break;

            case "tool-call":
                startedAt.set(part.toolCallId, performance.now());
                yield {
                    type: "tool_call",
                    callId: part.toolCallId,
                    toolName: part.toolName,
                    args: part.input,
                };
                break;

            case "tool-result":
                yield {
                    type: "tool_result",
                    callId: part.toolCallId,
                    toolName: part.toolName,
                    ok: true,
                    result: part.output,
                    durationMs: durationMs(part.toolCallId),
                };
                break;

            case "tool-error":
                // The SDK catches a throwing tool and turns it into a part.
                // In loop.ts the equivalent branch is code you wrote, which is
                // the whole difference in one line.
                yield {
                    type: "tool_result",
                    callId: part.toolCallId,
                    toolName: part.toolName,
                    ok: false,
                    result: { error: String(part.error) },
                    durationMs: durationMs(part.toolCallId),
                };
                break;

            case "start-step":
                // One step is one model call, however many tools it asks for.
                // `done` reports the text of the last one.
                steps += 1;
                text = "";
                break;

            case "error":
                yield { type: "error", message: String(part.error) };
                return;

            case "finish":
                yield {
                    type: "done",
                    stopReason: part.finishReason === "tool-calls" ? "max_steps" : "stop",
                    steps,
                    text,
                };
                return;

            default:
                // Twenty-odd part types exist and more arrive with each minor
                // release. Ignoring the rest is correct; enumerating them all
                // would break on the next upgrade.
                break;
        }
    }
}
