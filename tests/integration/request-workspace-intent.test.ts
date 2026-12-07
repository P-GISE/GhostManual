import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, afterEach, expect, it } from "vitest";
import { POST as revisionPost } from "../../src/app/api/sources/[id]/revisions/route.ts";
import { GET as sourceGet } from "../../src/app/api/sources/[id]/route.ts";
import { POST as sourcePost } from "../../src/app/api/sources/route.ts";
import { GET as similarGet } from "../../src/app/api/sources/similar/route.ts";
import { pool } from "../../src/lib/db.ts";
import { endpoint, json, requestSession } from "../../src/lib/http.ts";
import { publishManual, saveDraft } from "../../src/lib/manuals.ts";
import { requireSession } from "../../src/lib/session.ts";
import { exchangeShare, setSharing } from "../../src/lib/shares.ts";
import { createSource } from "../../src/lib/sources.ts";
import { createTeam, switchWorkspace } from "../../src/lib/teams.ts";
import { exampleDraft, exampleSource } from "../fixtures/manual-example.ts";
import { setupFileMail, signedInUser } from "./mail-helper.ts";

const mail = setupFileMail();
const origin = "http://localhost:3200";
const workbook = () => new Uint8Array(readFileSync("tests/fixtures/xlsx/정산_1029.xlsx"));
const testTeams: string[] = [];
afterEach(async () => {
  const ids = testTeams.splice(0);
  if (ids.length) await pool.query("DELETE FROM workspaces WHERE id=ANY($1::uuid[])", [ids]);
});
afterAll(() => pool.end());

function headers(token: string, intended?: string) {
  return {
    origin,
    cookie: `gm_owner=${token}`,
    ...(intended === undefined ? {} : { "x-ghost-workspace-id": intended }),
  };
}
function upload(token: string, intended: string | undefined, format: string) {
  if (format === "json")
    return new Request(`${origin}/api/sources`, {
      method: "POST",
      headers: { ...headers(token, intended), "content-type": "application/json" },
      body: JSON.stringify(exampleSource),
    });
  const body = new FormData();
  body.set("title", "합성 대상 확인 자료");
  body.set(
    "file",
    new File(
      [
        format === "xlsx"
          ? workbook()
          : format === "csv"
            ? "항목,설명\n합성,확인\n"
            : exampleSource.text,
      ],
      `intent.${format}`,
    ),
  );
  return new Request(`${origin}/api/sources`, {
    method: "POST",
    headers: headers(token, intended),
    body,
  });
}
async function teams() {
  const owner = await signedInUser(mail);
  const selected = await createTeam(owner.ctx, "표시된 팀");
  testTeams.push(selected.id);
  const other = await createTeam(owner.ctx, "현재 쿠키 팀");
  testTeams.push(other.id);
  const first = await switchWorkspace(owner.token, selected.id);
  const current = await switchWorkspace(first.token, other.id);
  return { selected, other, current };
}
async function counts(workspaces: string[]) {
  return (
    await pool.query(
      `SELECT
        (SELECT count(*)::int FROM sources WHERE workspace_id=ANY($1::uuid[])) AS sources,
        (SELECT count(*)::int FROM source_revisions WHERE workspace_id=ANY($1::uuid[])) AS revisions,
        (SELECT count(*)::int FROM source_files WHERE workspace_id=ANY($1::uuid[])) AS originals,
        (SELECT count(*)::int FROM document_jobs j JOIN source_revisions r ON r.id=j.revision_id
         WHERE r.workspace_id=ANY($1::uuid[])) AS jobs`,
      [workspaces],
    )
  ).rows[0];
}
async function rejected(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  const body = (await response.json()) as { error?: { code?: string } };
  expect(body.error?.code).toBe(code);
  expect(response.headers.get("cache-control")).toContain("private");
  expect(response.headers.get("cache-control")).toContain("no-store");
}

it.each(["json", "txt", "xlsx", "csv"])(
  "%s creation rejects a different intended team before storing rows and allows matching/legacy requests",
  async (format) => {
    const { selected, other, current } = await teams();
    const before = await counts([selected.id, other.id]);
    await rejected(
      await sourcePost(upload(current.token, selected.id, format)),
      409,
      "workspace_changed",
    );
    expect(await counts([selected.id, other.id])).toEqual(before);
    for (const intended of [other.id, undefined]) {
      expect((await sourcePost(upload(current.token, intended, format))).status).toBe(
        format === "csv" ? 202 : 201,
      );
    }
    expect(await counts([selected.id])).toEqual({
      sources: 0,
      revisions: 0,
      originals: 0,
      jobs: 0,
    });
    expect(await counts([other.id])).toEqual({
      sources: 2,
      revisions: 2,
      originals: ["xlsx", "csv"].includes(format) ? 2 : 0,
      jobs: format === "csv" ? 2 : 0,
    });
  },
);

it("similar GET and revision POST reject a mismatched team without returning candidates or changing rows", async () => {
  const { selected, other, current } = await teams();
  const created = await sourcePost(upload(current.token, other.id, "xlsx"));
  expect(created.status).toBe(201);
  const source = (await created.json()) as { id: string };
  const before = await counts([selected.id, other.id]);
  const query = new URLSearchParams({
    fileName: "intent.xlsx",
    title: "합성 대상 확인 자료",
    sha256: createHash("sha256").update(workbook()).digest("hex"),
  });
  const similar = (intended?: string) =>
    similarGet(
      new Request(`${origin}/api/sources/similar?${query}`, {
        headers: headers(current.token, intended),
      }),
    );
  await rejected(await similar(selected.id), 409, "workspace_changed");
  for (const intended of [other.id, undefined]) {
    const response = await similar(intended);
    expect(response.status).toBe(200);
    const candidates = (await response.json()) as { id: string }[];
    expect(candidates.map((candidate) => candidate.id)).toEqual([source.id]);
  }
  const revise = (intended: string) => {
    const body = new FormData();
    body.set("file", new File([workbook()], "intent.xlsx"));
    body.set("expectedRevision", "1");
    return revisionPost(
      new Request(`${origin}/api/sources/${source.id}/revisions`, {
        method: "POST",
        headers: headers(current.token, intended),
        body,
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
  };
  await rejected(await revise(selected.id), 409, "workspace_changed");
  expect(await counts([selected.id, other.id])).toEqual(before);
  expect((await revise(other.id)).status).toBe(201);
  const after = await counts([other.id]);
  expect(after).toEqual({ sources: 1, revisions: 2, originals: 2, jobs: 0 });
  expect((await revise(other.id)).status).toBe(409);
  expect(await counts([other.id])).toEqual(after);
});

it("valid owner authentication precedes malformed intent validation and terms options are preserved", async () => {
  const owner = await signedInUser(mail);
  const inspect = (token: string, intended?: string, allowPendingTerms = false) => {
    const request = new Request(`${origin}/api/session`, { headers: headers(token, intended) });
    return endpoint(request, async () => {
      const ctx = await requestSession(request, { allowPendingTerms });
      return json({ role: ctx.role, workspaceId: ctx.workspaceId });
    });
  };
  for (const token of ["", "invalid", "A".repeat(43)])
    await rejected(await inspect(token, "invalid"), 401, "unauthorized");
  for (const value of ["", "invalid"]) {
    await rejected(await inspect(owner.token, value), 422, "invalid_input");
    await rejected(await sourcePost(upload(owner.token, value, "json")), 422, "invalid_input");
  }
  expect(await counts([owner.ctx.workspaceId])).toEqual({
    sources: 0,
    revisions: 0,
    originals: 0,
    jobs: 0,
  });
  expect((await inspect(owner.token, owner.ctx.workspaceId)).status).toBe(200);
  expect((await inspect(owner.token)).status).toBe(200);
  await pool.query("UPDATE users SET terms_agreed_at=NULL WHERE id=$1", [owner.ctx.userId]);
  await rejected(await inspect(owner.token, "invalid"), 403, "terms_required");
  expect((await inspect(owner.token, owner.ctx.workspaceId, true)).status).toBe(200);
  expect((await inspect(owner.token, undefined, true)).status).toBe(200);
  await rejected(await inspect(owner.token, "invalid", true), 422, "invalid_input");
});

it("owner and reader selectors compare their own workspace without permitting reader writes", async () => {
  const owner = await signedInUser(mail);
  const source = await createSource(owner.ctx, exampleSource);
  const manual = await saveDraft(owner.ctx, source.revisionId, exampleDraft);
  await publishManual(owner.ctx, manual.id, 1, exampleDraft.unknowns);
  const shared = await setSharing(owner.ctx, manual.id, "link");
  if (shared.mode !== "link") throw new Error("expected synthetic share");
  const viewer = await signedInUser(mail);
  const reader = await exchangeShare(shared.url.split("#")[1] ?? "", viewer.ctx);
  const cookies = `gm_owner=${viewer.token}; gm_reader=${reader.token}`;
  for (const selector of ["header", "query"]) {
    for (const intended of [owner.ctx.workspaceId, undefined]) {
      const selectedHeaders = {
        ...headers(viewer.token, intended),
        cookie: cookies,
        ...(selector === "header" ? { "x-ghost-role": "reader" } : {}),
      };
      const path = `${origin}/api/sources/${source.id}${selector === "query" ? "?view=shared" : ""}`;
      const response = await sourceGet(new Request(path, { headers: selectedHeaders }), {
        params: Promise.resolve({ id: source.id }),
      });
      expect(response.status).toBe(200);
      expect(((await response.json()) as { id: string }).id).toBe(source.id);
    }
    const request = new Request(
      `${origin}/api/sources/${source.id}${selector === "query" ? "?view=shared" : ""}`,
      {
        headers: {
          ...headers(viewer.token, viewer.ctx.workspaceId),
          cookie: cookies,
          ...(selector === "header" ? { "x-ghost-role": "reader" } : {}),
        },
      },
    );
    await rejected(
      await sourceGet(request, { params: Promise.resolve({ id: source.id }) }),
      409,
      "workspace_changed",
    );
  }
  const ownerContext = await requestSession(
    new Request(`${origin}/api/session`, {
      headers: { ...headers(viewer.token, viewer.ctx.workspaceId), cookie: cookies },
    }),
  );
  expect(ownerContext.role).toBe("owner");
  expect(ownerContext.workspaceId).toBe(viewer.ctx.workspaceId);
  const before = await counts([owner.ctx.workspaceId, viewer.ctx.workspaceId]);
  const write = upload(viewer.token, owner.ctx.workspaceId, "json");
  write.headers.set("cookie", cookies);
  write.headers.set("x-ghost-role", "reader");
  await rejected(await sourcePost(write), 403, "forbidden");
  expect(await counts([owner.ctx.workspaceId, viewer.ctx.workspaceId])).toEqual(before);
  expect((await requireSession(reader.token)).role).toBe("reader");
});

it("matching intent does not bypass membership revocation before the write transaction", async () => {
  const owner = await signedInUser(mail);
  const team = await createTeam(owner.ctx, "권한 회수 검증 팀");
  testTeams.push(team.id);
  const member = await signedInUser(mail);
  await pool.query(
    "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
    [team.id, member.ctx.userId],
  );
  const session = await switchWorkspace(member.token, team.id);
  const ctx = await requestSession(
    new Request(`${origin}/api/sources`, {
      headers: headers(session.token, team.id),
    }),
  );
  await pool.query("DELETE FROM workspace_members WHERE workspace_id=$1 AND user_id=$2", [
    team.id,
    member.ctx.userId,
  ]);
  await expect(createSource(ctx, exampleSource)).rejects.toMatchObject({ httpStatus: 401 });
  expect(await counts([team.id])).toEqual({ sources: 0, revisions: 0, originals: 0, jobs: 0 });
});
