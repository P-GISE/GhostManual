import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";

const args = process.argv.slice(2);
const value = (name: string) => args[args.indexOf(name) + 1];
const expectedHash = value("--sha256");
const database = value("--database");
const owner = value("--owner");
if (
  args.length !== 6 ||
  !["--sha256", "--database", "--owner"].every((name) => args.includes(name)) ||
  !expectedHash ||
  !/^[a-f0-9]{64}$/.test(expectedHash) ||
  !database ||
  !owner ||
  !/^[a-z_][a-z0-9_]{0,62}$/.test(owner) ||
  !(database === "ghostmanual" || /^gm_lead_[a-f0-9]{32}_test$/.test(database))
)
  throw new Error("Explicit migration SHA256, dedicated database and migration owner are required");
const connectionString = process.env["DATABASE_URL"];
if (!connectionString || new URL(connectionString).pathname !== "/" + database)
  throw new Error("Database target does not match");
const name = "015_followup_reservations.sql";
const sql = await readFile("db/migrations/" + name);
if (createHash("sha256").update(sql).digest("hex") !== expectedHash)
  throw new Error("Migration SHA256 mismatch");
const db = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
let connected = false;
try {
  await db.connect();
  connected = true;
  await db.query("BEGIN");
  await db.query("SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s'");
  await db.query("SELECT pg_advisory_xact_lock(782401)");
  const identity = await db.query<{ db: string; actor: string }>(
    "SELECT current_database() AS db,current_user AS actor",
  );
  if (identity.rows[0]?.db !== database || identity.rows[0]?.actor !== owner)
    throw new Error("Migration identity mismatch");
  const ownership = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE n.nspname='public' AND c.relname=ANY($1::text[]) AND pg_get_userbyid(c.relowner)=current_user`,
    [["sources", "source_revisions", "revision_questions", "schema_migrations"]],
  );
  if (ownership.rows[0]?.count !== 4)
    throw new Error("Migration tables must belong to the explicit owner");
  const before = (
    await db.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name")
  ).rows.map((row) => row.name);
  const baseline = [
    "001_initial.sql",
    "002_accounts.sql",
    "003_password_resets.sql",
    "004_terms_consent.sql",
    "005_file_versions.sql",
    "006_admin.sql",
    "007_document_formats.sql",
    "008_manual_templates.sql",
    "009_team_library.sql",
    "010_team_source_move.sql",
    "011_authenticated_source_move.sql",
    "012_author_followup.sql",
    "013_team_lead_expand.sql",
  ];
  if (before.join("\n") !== baseline.join("\n"))
    throw new Error("Only the exact 001 through 013 baseline is supported");
  await db.query(sql.toString("utf8"));
  await db.query("INSERT INTO schema_migrations(name) VALUES($1)", [name]);
  const after = (
    await db.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name")
  ).rows.map((row) => row.name);
  if (
    after.length !== 14 ||
    after.some((file) => file.startsWith("014_")) ||
    after.filter((file) => file !== name).join("\n") !== before.join("\n")
  )
    throw new Error("Unexpected migration state");
  await db.query("COMMIT");
  console.log(
    JSON.stringify({
      applied: name,
      sha256: expectedHash,
      migration014: false,
      baselinePreserved: true,
    }),
  );
} catch {
  if (connected) await db.query("ROLLBACK").catch(() => {});
  console.error(JSON.stringify({ applied: false, code: "followup_migration_failed" }));
  // Do not print connection strings or raw PostgreSQL diagnostics.
  process.exitCode = 1;
} finally {
  await db.end();
}
