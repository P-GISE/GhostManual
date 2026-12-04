import { fork } from "node:child_process";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { afterAll, expect, it, vi } from "vitest";
import { pool } from "../../src/lib/db.ts";
import { answerQuestion, createFileSource, getFileRevision } from "../../src/lib/file-sources.ts";
import { setupFileMail, signedInUser } from "./mail-helper.ts";

afterAll(() => pool.end());
async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Fixture deadline: " + label)), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
it("does not retry a dispatched call after the first Node process is killed", async () => {
  vi.stubEnv("AI_ENABLED", "true");
  vi.stubEnv("AI_FOLLOWUP_RESERVATIONS", "true");
  vi.stubEnv("ANTHROPIC_API_KEY", "fixture-key");
  vi.stubEnv("AI_DAILY_LIMIT", "100000");
  const { ctx, token } = await signedInUser(setupFileMail());
  const source = await createFileSource(ctx, {
    title: "합성 다중 앱 판단",
    fileName: "정산_1029.xlsx",
    bytes: new Uint8Array(readFileSync("tests/fixtures/xlsx/정산_1029.xlsx")),
  });
  const question = source.questions[0];
  if (!question) throw new Error("Missing synthetic question");
  await answerQuestion(ctx, source.id, 1, question.id, { answer: "요청을 받아 변경함" });
  const before = await pool.query<{ scope: string; attempts: number }>(
    "SELECT scope,attempts FROM usage_counters WHERE day=(now() AT TIME ZONE 'UTC')::date AND ((scope='global' AND kind='all') OR (scope=$1 AND kind='followup'))",
    [ctx.workspaceId],
  );
  let calls = 0;
  const arrived = Promise.withResolvers<void>();
  const secondArrival = Promise.withResolvers<string>();
  const reply = Promise.withResolvers<void>();
  const server = createServer(async (request, response) => {
    for await (const _chunk of request) {
      /* Drain the synthetic request. */
    }
    calls++;
    arrived.resolve();
    if (calls > 1) secondArrival.resolve("duplicate");
    await reply.promise;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(
      JSON.stringify({
        id: "msg_fixture",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5-5",
        content: [{ type: "text", text: JSON.stringify({ needed: false, question: null }) }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  const port = address.port;
  const children: ReturnType<typeof fork>[] = [];
  let outcome = "failed";
  let delta: number[] = [];
  let primary: unknown;
  const cleanup: unknown[] = [];
  function start() {
    const child = fork("tests/integration/fixtures/followup-process.ts", [], {
      execArgv: [],
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      env: {
        ...process.env,
        NODE_ENV: "test",
        FOLLOWUP_TEST_ENDPOINT: `http://127.0.0.1:${port}/v1`,
      },
    });
    children.push(child);
    const ready = Promise.withResolvers<void>();
    const done = Promise.withResolvers<string>();
    child.on("exit", () => {
      ready.reject(new Error("Child exited before ready"));
      done.resolve("failed");
    });
    child.on("message", (message: { kind: string }) => {
      if (message.kind === "ready") ready.resolve();
      else done.resolve(message.kind);
    });
    child.on("error", () => {
      ready.reject(new Error("Child failed"));
      done.resolve("failed");
    });
    return { child, ready: ready.promise, done: done.promise };
  }
  try {
    const first = start();
    const second = start();
    await bounded(Promise.all([first.ready, second.ready]), "children ready");
    expect(first.child.pid).not.toBe(second.child.pid);
    first.child.send({ token, source: source.id, question: question.id });
    await bounded(arrived.promise, "first provider call");
    const exited = new Promise<void>((resolve) => first.child.once("exit", () => resolve()));
    first.child.kill("SIGKILL");
    await bounded(exited, "killed process exit");
    expect(
      (
        await pool.query("SELECT status FROM followup_reservations WHERE question_id=$1", [
          question.id,
        ])
      ).rows[0].status,
    ).toBe("dispatched");
    await pool.query(
      "UPDATE followup_reservations SET lease_until=now()-interval '1 second' WHERE question_id=$1",
      [question.id],
    );
    second.child.send({ token, source: source.id, question: question.id });
    expect(
      await bounded(Promise.race([second.done, secondArrival.promise]), "recovery process"),
    ).toBe("done");
    expect(calls).toBe(1);
    expect((await getFileRevision(ctx, source.id, 1)).questions[0]?.followupChecked).toBe(false);
    expect(
      (
        await pool.query("SELECT status FROM followup_reservations WHERE question_id=$1", [
          question.id,
        ])
      ).rows[0].status,
    ).toBe("outcome_unknown");
    const after = await pool.query<{ scope: string; attempts: number }>(
      "SELECT scope,attempts FROM usage_counters WHERE day=(now() AT TIME ZONE 'UTC')::date AND ((scope='global' AND kind='all') OR (scope=$1 AND kind='followup'))",
      [ctx.workspaceId],
    );
    delta = after.rows.map(
      (row) => row.attempts - (before.rows.find((old) => old.scope === row.scope)?.attempts ?? 0),
    );
    expect(delta).toEqual([1, 1]);
    outcome = "passed";
  } catch (error) {
    primary = error;
    throw error;
  } finally {
    reply.resolve();

    for (const child of children) {
      if (child.exitCode !== null || child.signalCode !== null) continue;
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.kill();
      try {
        await bounded(exited, "child exit");
      } catch (error) {
        cleanup.push(error);
      }
    }
    server.closeAllConnections();
    try {
      await bounded(new Promise<void>((resolve) => server.close(() => resolve())), "server close");
      await pool.query("DELETE FROM workspaces WHERE id=$1", [ctx.workspaceId]);
      await pool.query("DELETE FROM users WHERE id=$1", [ctx.userId]);
    } catch (error) {
      cleanup.push(error);
    }
    try {
      await writeFile(
        "followup-reservation-crash-evidence.json",
        JSON.stringify({
          outcome,
          calls,
          distinctProcesses: new Set(children.map((child) => child.pid)).size,
          quotaDelta: delta,
          cleanupErrors: cleanup.length,
        }),
      );
    } catch (error) {
      cleanup.push(error);
    }
    vi.unstubAllEnvs();
  }
  if (cleanup.length && !primary) throw new Error("Fixture cleanup failed");
}, 45000);
