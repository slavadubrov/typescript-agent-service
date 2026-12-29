/**
 * The wire contract between the agent loop and everything that watches it.
 *
 * The loop is an async generator that yields these events. The HTTP layer
 * turns them into Server-Sent Events, and the tests assert on them as plain
 * objects. One vocabulary, no translation layer in between.
 */

import { z } from "zod";

/**
 * A discriminated union: `z.discriminatedUnion` picks the branch by looking at
 * one literal field, exactly like a `match` on a tagged Python dataclass.
 *
 * Why a union rather than one loose `{type, data}` shape? Because TypeScript
 * narrows on the discriminant. Inside `if (event.type === "tool_call")` the
 * compiler knows `event.toolName` exists, and it knows `event.delta` does not.
 *
 * The compiler does not report a `switch` that forgets a variant, unless the
 * function returns a value in every case. To get that error everywhere, assign
 * the event to a variable of type `never` in the `default` branch.
 */
export const AgentEventSchema = z.discriminatedUnion("type", [
    /** One chunk of assistant text. Many of these per turn. */
    z.object({ type: z.literal("text"), delta: z.string() }),

    /** The model asked for a tool. `loop.ts` sends it together with the result,
     *  after the tool has run; `loop-ai-sdk.ts` sends it before. */
    z.object({
        type: z.literal("tool_call"),
        callId: z.string(),
        toolName: z.string(),
        args: z.unknown(),
    }),

    /** The tool finished. `ok: false` means the loop is feeding an error back
     *  to the model rather than crashing -- see agent-core/src/loop.ts. */
    z.object({
        type: z.literal("tool_result"),
        callId: z.string(),
        toolName: z.string(),
        ok: z.boolean(),
        result: z.unknown(),
        durationMs: z.number(),
    }),

    /** Terminal success. `stopReason` says why the loop ended. */
    z.object({
        type: z.literal("done"),
        stopReason: z.enum(["stop", "max_steps"]),
        steps: z.number().int(),
        text: z.string(),
    }),

    /** The run failed. The HTTP route sends it when `runAgent` throws, for
     *  example because the model call failed. */
    z.object({ type: z.literal("error"), message: z.string() }),
]);

export type AgentEvent = z.infer<typeof AgentEventSchema>;
