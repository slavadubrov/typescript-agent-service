/** Starts the real API process against a model server on this computer. */

import { spawn } from "node:child_process";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it } from "vitest";

const listen = async (server: Server): Promise<number> => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return (server.address() as AddressInfo).port;
};

it("finishes an open answer after SIGTERM", async () => {
    const chunk = (delta: object, finish_reason: string | null) =>
        `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    const model = createServer(async (_req, res) => {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(chunk({ content: "first " }, null));
        await sleep(300);
        res.end(`${chunk({ content: "last" }, "stop")}data: [DONE]\n\n`);
    });
    const modelPort = await listen(model);
    const probe = createServer();
    const port = await listen(probe);
    await new Promise((done) => probe.close(done));

    const api = spawn(process.execPath, [resolve(import.meta.dirname, "index.ts")], {
        env: {
            PATH: process.env.PATH,
            NODE_ENV: "production",
            PORT: String(port),
            OPENAI_BASE_URL: `http://127.0.0.1:${modelPort}/v1`,
        },
    });
    const ended = new Promise((done) => api.on("close", done));
    await new Promise<void>((done) => api.stdout.once("data", () => done()));

    const answer = await new Promise<string>((done, fail) => {
        const headers = { "content-type": "application/json" };
        const req = request({ port, path: "/v1/chat", method: "POST", agent: false, headers }, (res) => {
            let body = "";
            res.on("data", (part) => {
                if (!body) api.kill("SIGTERM");
                body += part;
            });
            res.on("end", () => done(body));
            res.on("error", fail);
        });
        req.on("error", fail);
        req.end(JSON.stringify({ message: "hi" }));
    });
    model.close();

    expect(answer).toContain('"text":"first last"');
    expect(await ended).toBe(0);
});
