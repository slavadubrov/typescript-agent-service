/**
 * API entry point.
 *
 * `startTracing` runs before the first request, so every span of `withSpan`
 * is exported. It does not patch `http` or `pg`: spans for HTTP requests and
 * SQL statements need the instrumentation packages, and those have to be
 * loaded before the modules they patch (`node --import`).
 */

import { createClient, createStorage, runAgent } from "@agent/core";
import { createLogger, startTracing, stopTracing } from "@agent/observability";
import { loadEnv } from "@agent/schemas";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";

function main(): void {
    // Fails loudly, once, before a single request arrives.
    const env = loadEnv();

    startTracing({
        serviceName: "agent-api",
        endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
    });

    const logger = createLogger({
        level: env.LOG_LEVEL,
        pretty: env.NODE_ENV === "development",
    });
    const storage = createStorage(env.DATABASE_URL);
    const client = createClient(env.OPENAI_BASE_URL, env.OPENAI_API_KEY);

    const app = createApp({
        logger,
        storage,
        runAgent: ({ message, maxSteps, signal }) =>
            runAgent({ message, maxSteps, signal, model: env.AGENT_MODEL, client }),
    });

    const server = serve({ fetch: app.fetch, port: env.PORT }, (info) => {
        logger.info({ port: info.port, model: env.AGENT_MODEL }, "api listening");
    });

    // Cloud Run, Kubernetes, and ECS all send SIGTERM, wait, and then send
    // SIGKILL. `server.close` refuses new connections at once; its callback
    // runs when the last connection has closed, so an open answer reaches its
    // end. Only then is it safe to close the pool and to export the last spans.
    const shutdown = async (signal: string) => {
        logger.info({ signal }, "draining");
        await new Promise<void>((resolve) => server.close(() => resolve()));
        await storage.close();
        await stopTracing();
        process.exit(0);
    };

    process.once("SIGTERM", () => void shutdown("SIGTERM"));
    process.once("SIGINT", () => void shutdown("SIGINT"));
}

main();
