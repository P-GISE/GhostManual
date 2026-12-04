import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { expect, it } from "vitest";
import { isolatedDatabase } from "../isolated-database.ts";

function run(
  script: string,
  cwd: string,
  connectionString: string,
  database: string,
  owner: string,
  hash: string,
) {
  return new Promise<{ code: number | null; stdout: string }>((done, reject) => {
    const child = spawn(
      process.execPath,
      [script, "--database", database, "--owner", owner, "--sha256", hash],
      {
        cwd,
        env: { ...process.env, DATABASE_URL: connectionString },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    let stdout = "";
    const timer = setTimeout(() => child.kill(), 15000);
    child.stdout.on("data", (bytes: Buffer) => {
      stdout += bytes.toString();
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      done({ code, stdout });
    });
  });
}
async function restrictedRuntime(connectionString: string) {
  return new Promise<{ code: number | null; stdout: string }>((done, reject) => {
    const child = spawn(
      process.execPath,
      [resolve("tests/integration/fixtures/followup-runtime-process.ts")],
      {
        env: {
          ...process.env,
          DATABASE_URL: connectionString,
          NODE_ENV: "test",
          AI_ENABLED: "true",
          AI_FOLLOWUP_RESERVATIONS: "true",
          AI_DAILY_LIMIT: "100000",
        },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    let stdout = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 15000);
    child.stdout.on("data", (bytes: Buffer) => {
      stdout += bytes.toString();
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      done({ code, stdout });
    });
  });
}
it("applies only reviewed 015 to 013 and rolls back failed SQL without applying 014", async () => {
  const isolated = await isolatedDatabase(13);
  const db = new pg.Pool({ connectionString: isolated.connectionString });
  const dir = await mkdtemp(join(tmpdir(), "gm-followup-migration-"));
  const script = resolve("scripts/apply-followup-migration.ts");
  const source = await readFile("db/migrations/015_followup_reservations.sql", "utf8");
  const original014 = createHash("sha256")
    .update(await readFile("db/migrations/014_team_lead_enforce.sql"))
    .digest("hex");
  const hash = (text: string) => createHash("sha256").update(text).digest("hex");
  const file = join(dir, "db/migrations/015_followup_reservations.sql");
  const database = new URL(isolated.connectionString).pathname.slice(1);
  let passed = false;
  const role = "gm_reservation_" + randomUUID().replaceAll("-", "");
  let roleCreated = false;
  const password = randomBytes(32).toString("hex");
  let runtime: unknown = null;
  try {
    await mkdir(join(dir, "db/migrations"), { recursive: true });
    const owner = (await db.query<{ actor: string }>("SELECT current_user AS actor")).rows[0]
      ?.actor;
    if (!owner) throw new Error("Missing database owner");
    await writeFile(file, source);
    expect(
      (await run(script, dir, isolated.connectionString, database, owner, "0".repeat(64))).code,
    ).not.toBe(0);
    expect(
      (await run(script, dir, isolated.connectionString, database, "not_the_owner", hash(source)))
        .code,
    ).not.toBe(0);
    const broken = source + "\nDO $$ BEGIN RAISE EXCEPTION 'synthetic rollback'; END $$;\n";
    await writeFile(file, broken);
    expect(
      (await run(script, dir, isolated.connectionString, database, owner, hash(broken))).code,
    ).not.toBe(0);
    expect(
      (await db.query("SELECT to_regclass('public.followup_reservations') AS object")).rows[0]
        .object,
    ).toBeNull();
    expect(
      (
        await db.query(
          "SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema='public' AND table_name='revision_questions' AND column_name='answer_generation'",
        )
      ).rows[0].n,
    ).toBe(0);
    expect((await db.query("SELECT count(*)::int AS n FROM schema_migrations")).rows[0].n).toBe(13);
    await writeFile(file, source);
    const success = await run(
      script,
      dir,
      isolated.connectionString,
      database,
      owner,
      hash(source),
    );
    expect(success.code).toBe(0);
    expect(JSON.parse(success.stdout)).toMatchObject({
      applied: "015_followup_reservations.sql",
      migration014: false,
      baselinePreserved: true,
    });
    const applied = (
      await db.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name")
    ).rows.map((row) => row.name);
    expect(applied).toHaveLength(14);
    expect(applied.some((name) => name.startsWith("014_"))).toBe(false);
    expect(
      (await db.query("SELECT count(*)::int AS n FROM workspaces WHERE lead_user_id IS NOT NULL"))
        .rows[0].n,
    ).toBe(0);
    expect(
      (await run(script, dir, isolated.connectionString, database, owner, hash(source))).code,
    ).not.toBe(0);
    expect(
      createHash("sha256")
        .update(await readFile("db/migrations/014_team_lead_enforce.sql"))
        .digest("hex"),
    ).toBe(original014);
    await db.query(
      `CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`,
    );
    roleCreated = true;
    await db.query(`GRANT CONNECT ON DATABASE ${database} TO ${role}`);
    await db.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    await db.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ${role}`);
    await db.query(`REVOKE INSERT,UPDATE,DELETE ON schema_migrations FROM ${role}`);
    await db.query(`GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
    await db.query(
      `GRANT EXECUTE ON FUNCTION public.move_personal_source_for_session(text,uuid,uuid) TO ${role}`,
    );
    const runtimeUrl = new URL(isolated.connectionString);
    runtimeUrl.username = role;
    runtimeUrl.password = password;
    runtimeUrl.searchParams.delete("options");
    const executed = await restrictedRuntime(runtimeUrl.toString());
    expect(executed.code).toBe(0);
    runtime = JSON.parse(executed.stdout);
    expect(runtime).toMatchObject({
      passed: true,
      restrictedRole: true,
      separateLogin: true,
      deniedPrivileges: ["schema_migrations", "DDL", "CREATEROLE"],
      movedStates: ["cancelled", "outcome_unknown"],
      preserved: ["original", "authorAnswer", "manualHistory", "shareHash"],
      migration014: false,
      leadCount: 0,
      completed: true,
      quota: 1,
      actualAiCalls: 0,
    });
    passed = true;
  } finally {
    if (roleCreated) {
      await db.query(`DROP OWNED BY ${role}`);
      await db.query(`DROP ROLE ${role}`);
    }
    await db.end();
    await isolated.close();
    await rm(dir, { recursive: true, force: true });
    await writeFile(
      "followup-migration-evidence.json",
      JSON.stringify({
        passed,
        runtime,
        cases: [
          "hash-refusal",
          "owner-refusal",
          "sql-rollback",
          "013-plus-015-no-014",
          "no-repeat-apply",
        ],
        migration014Unchanged: passed,
        temporaryDatabaseDropped: true,
      }),
    );
  }
}, 90000);
