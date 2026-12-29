/** Talks to the real MCP server over standard input and output. */

import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const call = (id: number, args: object) => ({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "estimate_kv_cache", arguments: args },
});

it("answers a call, refuses 2.5 as a batch size, and names the models it knows", async () => {
    const server = spawn(process.execPath, [resolve(import.meta.dirname, "index.ts")]);
    const client = { name: "test", version: "1" };
    const messages = [
        {
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: client },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        call(2, { model: "llama-3.1-70b", seqLen: 8192, batchSize: 4 }),
        call(3, { model: "qwen3-32b", seqLen: 1024, batchSize: 2.5 }),
        call(4, { model: "gpt-9", seqLen: 1024, batchSize: 2 }),
    ];
    let out = "";
    server.stdout.on("data", (chunk) => {
        out += chunk;
    });
    server.stdin.end(messages.map((message) => `${JSON.stringify(message)}\n`).join(""));
    await new Promise((done) => server.on("close", done));

    const answers = out
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    const text = (id: number) => answers.find((answer) => answer.id === id)?.result;
    expect(text(2).content[0].text).toContain("needs 10.00 GiB");
    expect(text(3)).toMatchObject({ isError: true });
    expect(text(3).content[0].text).toContain("expected int, received number");
    expect(text(4)).toMatchObject({ isError: true });
    expect(text(4).content[0].text).toContain("Known: llama-3.1-8b");
});
