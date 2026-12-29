/**
 * HTTP request and response shapes.
 *
 * These schemas are used twice: Hono validates incoming JSON against them at
 * the edge, and TypeScript derives the handler's parameter types from the same
 * declaration. That is the FastAPI + pydantic arrangement, assembled by hand
 * out of two libraries instead of arriving in one.
 */

import { z } from "zod";

/** POST /v1/chat -- streams an agent run back as Server-Sent Events. */
export const ChatRequestSchema = z.object({
    // `.max()` is not decoration. It is the boundary check that keeps a
    // 40 MB prompt from reaching the tokenizer.
    message: z.string().min(1).max(8_000),

    /** The most model calls in one run. At the limit the loop stops, it does not throw. */
    maxSteps: z.number().int().min(1).max(12).default(6),
});

export type ChatRequest = z.infer<typeof ChatRequestSchema>;

/** POST /v1/sweeps -- enqueues a long job for the worker to pick up. */
export const SweepRequestSchema = z.object({
    model: z.string().min(1),
    // `z.number()`, not `z.coerce.number()`: JSON has numbers, and coercion
    // would turn `true` into 1. The environment has only strings, so env.ts
    // does coerce.
    seqLen: z.number().int().min(1).max(1_000_000),
    /** Batch sizes to evaluate, at most 32 in one request. */
    batchSizes: z.array(z.number().int().min(1).max(4_096)).min(1).max(32),
});

export type SweepRequest = z.infer<typeof SweepRequestSchema>;

/** GET /v1/runs/:id */
export const RunParamsSchema = z.object({ id: z.uuid() });

/** What the worker writes back into `runs.output` for a sweep. */
export const SweepResultSchema = z.object({
    model: z.string(),
    seqLen: z.number(),
    rows: z.array(
        z.object({
            batchSize: z.number(),
            kvCacheGiB: z.number(),
        }),
    ),
});

export type SweepResult = z.infer<typeof SweepResultSchema>;
