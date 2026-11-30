import { afterAll, expect, it } from "vitest";
import { POST } from "../../src/app/api/workspace/example/route.ts";
import { pool } from "../../src/lib/db.ts";
import { createTeam, switchWorkspace } from "../../src/lib/teams.ts";
import { setupFileMail, signedInUser } from "./mail-helper.ts";

const mail = setupFileMail();
afterAll(() => pool.end());

function request(token: string, body?: unknown) {
  return new Request("http://localhost:3200/api/workspace/example", {
    method: "POST",
    headers: {
      origin: process.env["APP_ORIGIN"] ?? "",
      cookie: "gm_owner=" + token,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

it("rejects an example when another tab changed the selected workspace without writing either team", async () => {
  const owner = await signedInUser(mail);
  const selected = await createTeam(owner.ctx, "선택한 예제 팀");
  const other = await createTeam(owner.ctx, "다른 탭의 팀");
  const selectedSession = await switchWorkspace(owner.token, selected.id);
  const current = await switchWorkspace(selectedSession.token, other.id);

  const response = await POST(request(current.token, { workspaceId: selected.id }));

  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: "workspace_changed" } });
  expect(
    (
      await pool.query("SELECT id FROM sources WHERE workspace_id=ANY($1::uuid[])", [
        [selected.id, other.id],
      ])
    ).rows,
  ).toEqual([]);
});

it("creates the example only in the explicitly selected current team", async () => {
  const owner = await signedInUser(mail);
  const selected = await createTeam(owner.ctx, "예제 대상 팀");
  const current = await switchWorkspace(owner.token, selected.id);

  const response = await POST(request(current.token, { workspaceId: selected.id }));

  expect(response.status).toBe(201);
  expect(
    (await pool.query("SELECT workspace_id FROM sources WHERE workspace_id=$1", [selected.id]))
      .rows,
  ).toEqual([{ workspace_id: selected.id }]);
});

it("rejects malformed example workspace input before creating a source", async () => {
  const owner = await signedInUser(mail);
  const selected = await createTeam(owner.ctx, "입력 검증 팀");
  const current = await switchWorkspace(owner.token, selected.id);

  const response = await POST(request(current.token, { workspaceId: "not-a-workspace" }));

  expect(response.status).toBe(422);
  expect(
    (await pool.query("SELECT id FROM sources WHERE workspace_id=$1", [selected.id])).rows,
  ).toEqual([]);
});

it("keeps a bodyless legacy example request scoped to its authenticated workspace", async () => {
  const owner = await signedInUser(mail);

  const response = await POST(request(owner.token));

  expect(response.status).toBe(201);
  expect(
    (
      await pool.query("SELECT workspace_id FROM sources WHERE workspace_id=$1", [
        owner.ctx.workspaceId,
      ])
    ).rows,
  ).toEqual([{ workspace_id: owner.ctx.workspaceId }]);
});
