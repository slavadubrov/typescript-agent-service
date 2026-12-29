# typescript-agent-service

An agent service in TypeScript for engineers who know Python: a streaming API, a worker and an MCP server. The comments
explain why the code looks the way it does and name the Python equivalent.

The agent answers one kind of question: how much GPU memory does the KV cache of a language model need? For llama-3.1-8b
with 32,768 tokens and batch size 16 it is 64 GiB. The repository belongs to the article
[TypeScript for Python ML Engineers](https://slavadubrov.com/blog/2026/08/15/typescript-for-python-ml-engineers/).

TypeScript removes the types before the code runs. The service therefore checks every value that comes from outside with
a [Zod](https://zod.dev) schema, which does the work of a Pydantic model:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/one-wrong-number.dark.svg">
  <img alt="Four senders send a batch size of 2.5: the model, another AI client over MCP, an HTTP client and a row in the runs table. The same schemas refuse all four. The model reads the error, sends 2 in the same run, and kvCacheGiB answers 0.5 GiB." src="docs/diagrams/one-wrong-number.svg" width="840">
</picture>

## Run it offline

You need Node 24.2 or newer and [pnpm](https://pnpm.io/installation). The packages take about 320 MB. The demo uses a
scripted model, so it needs no API key, no database and no Docker:

```bash
git clone https://github.com/slavadubrov/typescript-agent-service
cd typescript-agent-service
pnpm install
pnpm demo
```

It sends one chat to the real HTTP route and computes one sweep, the same estimate for several batch sizes. Some lines of
the output:

```text
event: tool_call
data: {"type":"tool_call","callId":"call_1","toolName":"estimate_kv_cache","args":{"model":"llama-3.1-8b","seqLen":32768,"batchSize":16}}

event: done
data: {"type":"done","stopReason":"stop","steps":2,"text":"Llama-3.1-8B at 32k context and batch 16 needs 64 GiB of KV cache."}

--- worker: capacity sweep ---
batch=  1  kv_cache=4.0 GiB
batch=  4  kv_cache=16.0 GiB
```

## Run it with a model and Postgres

You need Docker for Postgres. The model can be one from OpenAI, which costs money, or your own behind a server with the
same API, such as vLLM or Ollama.

```bash
cp .env.example .env    # set OPENAI_API_KEY; for your own server OPENAI_BASE_URL and AGENT_MODEL
pnpm db:up              # start Postgres
pnpm db:push            # create the table
pnpm dev:api            # http://localhost:8080
pnpm dev:worker         # in a second terminal
```

The chat works without Postgres too: remove `DATABASE_URL` from `.env` and start only the API. The API has no login and
listens on all network interfaces, so every computer in your network can use your key.

```bash
# Ask a question. The events arrive while the agent works.
curl -N -X POST localhost:8080/v1/chat -H 'content-type: application/json' \
  -d '{"message":"How much KV cache for llama-3.1-70b at 32k context, batch 8?"}'

# Queue a sweep for the worker, then ask for the result with the id from the answer.
curl -X POST localhost:8080/v1/sweeps -H 'content-type: application/json' \
  -d '{"model":"llama-3.1-70b","seqLen":32768,"batchSizes":[1,4,16]}'
curl localhost:8080/v1/runs/<id>
```

The MCP server offers the estimate to other AI clients and needs neither a model nor a database. For Claude Code:

```bash
claude mcp add kv-cache-planner -- pnpm --dir /path/to/typescript-agent-service -s mcp
```

`pnpm db:down` stops Postgres and deletes its data.

## How it works

A chat stays in the API process. The agent loop calls the model, checks and runs the tools that the reply asks for, and
gives the model the results. It repeats this until the model answers, at most six times (`maxSteps` in the request). A
sweep stands for a long job: the API stores it in the Postgres table `runs` and answers with an id, and the worker
computes it later.

`apps/` holds the three programs and `packages/` the code that they share. The comments look like this one from the
worker:

```ts
// `import.meta.main` is the `if __name__ == "__main__":` of Node (24.2 and
// newer): true when this file was started, false when a test imports it.
if (import.meta.main) {
```

Read the files in this order:

| File | What it shows |
| --- | --- |
| [`tsconfig.base.json`](tsconfig.base.json) | the compiler options and the reasons for them |
| [`env.ts`](packages/schemas/src/env.ts) | settings from the environment, like `pydantic-settings`; a wrong value stops the start |
| [`events.ts`](packages/schemas/src/events.ts) | the events of a run; the field `type` decides which other fields an event has |
| [`tools.ts`](packages/agent-core/src/tools.ts) | a tool: its name, its schema and the function behind it |
| [`loop.ts`](packages/agent-core/src/loop.ts) | the agent loop, written by hand |
| [`loop-ai-sdk.ts`](packages/agent-core/src/loop-ai-sdk.ts) | the same agent with the Vercel AI SDK |
| [`api/src/app.ts`](apps/api/src/app.ts) | HTTP routes with Hono, and an answer sent as server-sent events |
| [`storage.ts`](packages/agent-core/src/db/storage.ts) | a job queue in one Postgres table |
| [`worker/src/index.ts`](apps/worker/src/index.ts) | a worker that asks Postgres for jobs, in place of Celery |
| [`mcp/src/index.ts`](apps/mcp/src/index.ts) | one tool as an MCP server |
| [`loop.test.ts`](packages/agent-core/src/loop.test.ts) | tests of an agent without a network and without a key |
| [`Dockerfile`](Dockerfile) | pnpm in a container build, and why the image needs `tsx` |

## The same agent twice

The API uses `loop.ts`, which calls the model with the OpenAI client and no agent framework. `loop-ai-sdk.ts` is there to
compare.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/what-the-sdk-takes-over.dark.svg">
  <img alt="Every bar is one code line. The Vercel AI SDK does the work of 96 of the 163 lines of loop.ts, such as joining the pieces of a tool call and checking the values. The other 67 lines have a counterpart of 75 lines in loop-ai-sdk.ts. After broken JSON the model reads a sentence of the project in one version and an error text of the SDK in the other." src="docs/diagrams/what-the-sdk-takes-over.svg" width="840">
</picture>

Both give the model the same instructions and tools, and the same replies lead to the same events. Three things differ:

- **The text after a wrong tool call.** You write it in `loop.ts`; the SDK writes it in the other version.
- **Two tools in one reply.** `loop.ts` reports call, result, call, result. The SDK reports both calls first.
- **A failed model call.** `loop.ts` throws, and the API sends an `error` event with a fixed text. The SDK version sends
  the `error` event itself, with the text of the provider.

## Decisions

- **The Chat Completions API.** vLLM, SGLang, Ollama and most hosted providers offer it, so another model needs only
  other settings.
- **Postgres as the queue.** `FOR UPDATE SKIP LOCKED` gives each waiting row to one worker. After five minutes another
  worker may take the job again, so a job must allow a second run. For delayed jobs, schedules, priorities or rate limits
  use a queue such as [BullMQ](https://docs.bullmq.io).
- **A chat is stored after its last event.** One that failed, or that the client left, leaves a line in the log and no
  row.
- **No build step.** Node runs the TypeScript files and `tsc` only checks them. The container is an exception; the
  `Dockerfile` explains it.

## Use it for your own agent

Write the input schema of your tool in [`schemas/src/tools.ts`](packages/schemas/src/tools.ts) and add the tool to
`TOOLS` in [`agent-core/src/tools.ts`](packages/agent-core/src/tools.ts). The loop then offers it to the model and checks
its arguments. The instructions for the model are `DEFAULT_SYSTEM` in `loop.ts`. Put your own long job in the place of
[`sweep.ts`](packages/agent-core/src/sweep.ts).

## Development

`pnpm check` runs the type check, Biome and the tests. `make check` also looks for known security problems in the
packages, and `make` lists all commands. Four tests need Postgres and are skipped without `DATABASE_URL`; CI runs them.

The code is under the [MIT licence](LICENSE).
