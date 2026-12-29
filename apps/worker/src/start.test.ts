/** Starts the real worker process, without a database. */

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

it("starts from a path with a space and through a link, and stops on SIGTERM", async () => {
    const folder = mkdtempSync(join(tmpdir(), "worker-"));
    const link = join(folder, "my projects");
    symlinkSync(resolve(import.meta.dirname, "../../.."), link);

    const worker = spawn(process.execPath, [join(link, "apps/worker/src/index.ts")], {
        env: { PATH: process.env.PATH, NODE_ENV: "production" },
    });
    let log = "";
    worker.stdout.on("data", (chunk) => {
        log += chunk;
        if (`${chunk}`.includes("worker started")) worker.kill("SIGTERM");
    });
    const code = await new Promise((done) => worker.on("close", done));
    rmSync(folder, { recursive: true });

    expect(log).toContain("worker started");
    expect(log).toContain("worker stopped");
    expect(code).toBe(0);
});
