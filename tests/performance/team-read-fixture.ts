import { createHash } from "node:crypto";
import type { APIRequest, APIRequestContext } from "@playwright/test";
import { pool, transaction } from "../../src/lib/db.ts";
import { extractDocument } from "../../src/lib/document-extractor.ts";
import { claimDocumentJob, completeDocumentJob } from "../../src/lib/document-jobs.ts";
import { removeWorkspace } from "../../src/lib/retention.ts";
import { requireSession } from "../../src/lib/session.ts";
import { acceptInvite, createTeam, inviteMember, switchWorkspace } from "../../src/lib/teams.ts";
import { docx, pack, wp } from "../fixtures/documents/native/build.ts";
import { mailsTo, setupFileMail, signedInUser } from "../integration/mail-helper.ts";

export async function teamFixture(request: APIRequest) {
  const users: string[] = [],
    homes: string[] = [],
    clients: APIRequestContext[] = [];
  let teamId: string | undefined;
  let browserToken = "";
  const browserTokens: string[] = [];
  async function cleanup() {
    const closed = await Promise.allSettled(clients.map((client) => client.dispose()));
    await transaction(async (db) => {
      for (const id of [...(teamId ? [teamId] : []), ...homes]) await removeWorkspace(db, id);
      await db.query("DELETE FROM users WHERE id=ANY($1::uuid[])", [users]);
      const left = await db.query<{ n: number }>(
        "SELECT ((SELECT count(*) FROM users WHERE id=ANY($1::uuid[]))+(SELECT count(*) FROM workspaces WHERE id=ANY($2::uuid[]))+(SELECT count(*) FROM sessions WHERE user_id=ANY($1::uuid[]))+(SELECT count(*) FROM sources WHERE workspace_id=ANY($2::uuid[]))+(SELECT count(*) FROM document_jobs WHERE workspace_id=ANY($2::uuid[])))::int AS n",
        [users, [...homes, ...(teamId ? [teamId] : [])]],
      );
      if (left.rows[0]?.n !== 0) throw new Error("Synthetic team cleanup incomplete");
    });
    if (closed.some((result) => result.status === "rejected"))
      throw new Error("HTTP client cleanup failed");
  }
  try {
    const mail = setupFileMail();
    const people = [];
    for (let i = 0; i < 3; i++) {
      const person = await signedInUser(mail);
      if (!person.ctx.userId) throw new Error("Expected account");
      users.push(person.ctx.userId);
      homes.push(person.ctx.workspaceId);
      const row = await pool.query<{ email: string }>("SELECT email FROM users WHERE id=$1", [
        person.ctx.userId,
      ]);
      const email = row.rows[0]?.email;
      if (!email) throw new Error("Expected verified synthetic account");
      people.push({ ...person, email });
    }
    const admin = people[0];
    if (!admin) throw new Error("Expected admin");
    const team = await createTeam(admin.ctx, "합성 동시 조회 팀");
    teamId = team.id;
    for (const member of people.slice(1)) {
      await inviteMember(admin.ctx, team.id, member.email);
      const token = mailsTo(mail, member.email)
        .at(-1)
        ?.match(/\/invite#([A-Za-z0-9_-]{43})/)?.[1];
      if (!token) throw new Error("Expected file invitation");
      await acceptInvite(member.ctx, token);
    }
    const contexts = [];
    for (const person of people) {
      const switched = await switchWorkspace(person.token, team.id);
      if (!browserToken) browserToken = switched.token;
      browserTokens.push(switched.token);
      contexts.push(await requireSession(switched.token));
      clients.push(
        await request.newContext({
          baseURL: "http://localhost:3200",
          extraHTTPHeaders: {
            cookie: "gm_owner=" + switched.token,
            Origin: "http://localhost:3200",
          },
          timeout: 15000,
        }),
      );
    }
    return { clients, contexts, teamId, users, cleanup, browserToken, browserTokens };
  } catch {
    await cleanup();
    throw new Error("Synthetic team setup failed");
  }
}
export async function documentFixture(client: APIRequestContext, label: string, blocks: number) {
  const texts = Array.from(
    { length: blocks },
    (_, i) =>
      "SYNTHETIC_" +
      label +
      "_" +
      i +
      "_" +
      createHash("sha256")
        .update(label + "/" + i)
        .digest("hex"),
  );
  const parts = docx(texts.map(wp).join(""));
  const xmlBytes = Buffer.byteLength(Object.values(parts).join(""));
  const characters = texts.reduce((sum, text) => sum + text.length, 0);
  const bytes = Buffer.from(pack(parts));
  if (
    bytes.length > 5 * 1024 * 1024 ||
    xmlBytes > 1024 * 1024 ||
    characters > 200000 ||
    blocks > 5000
  )
    throw new Error("Fixture exceeded existing native limits");
  const response = await client.post("/api/sources", {
    multipart: {
      title: "합성 " + label,
      file: { name: label + ".docx", mimeType: "application/octet-stream", buffer: bytes },
    },
  });
  if (response.status() !== 202) throw new Error("Synthetic registration failed");
  const saved = (await response.json()) as { id: string; revisionId: string };
  await response.dispose();
  const pending = await client.get("/api/sources/" + saved.id + "/revisions/1/file");
  if (pending.status() !== 409) throw new Error("Pending download must be blocked");
  await pending.dispose();
  const job = await claimDocumentJob();
  if (!job || job.revisionId !== saved.revisionId) throw new Error("Expected exact synthetic job");
  const parsed = await extractDocument(job.format, job.bytes);
  if (
    parsed.status !== "ready" ||
    !parsed.snapshot ||
    parsed.snapshot.blocks.length !== blocks ||
    !parsed.snapshot.blocks.every((block, i) => block.text === texts[i])
  )
    throw new Error("Unexpected synthetic extraction");
  if (!(await completeDocumentJob(job, parsed))) throw new Error("Synthetic completion failed");
  return { label, id: saved.id, texts, blocks, bytes: bytes.length, xmlBytes, characters };
}
