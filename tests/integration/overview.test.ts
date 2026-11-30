import { afterAll, afterEach, expect, it, vi } from "vitest";
import { GET } from "../../src/app/api/overview/route.ts";
import * as database from "../../src/lib/db.ts";
import { publishManual, saveDraft } from "../../src/lib/manuals.ts";
import { getOverview } from "../../src/lib/overview.ts";
import { createWorkspace, requireSession } from "../../src/lib/session.ts";
import { createSource } from "../../src/lib/sources.ts";
import {
  acceptInvite,
  createTeam,
  inviteMember,
  removeMember,
  switchWorkspace,
} from "../../src/lib/teams.ts";
import { exampleDraft, exampleSource } from "../fixtures/manual-example.ts";
import { mailsTo, setupFileMail, shareWithNewReader, signedInUser } from "./mail-helper.ts";

const pool = database.pool;
afterEach(() => vi.restoreAllMocks());
afterAll(() => pool.end());

const mail = setupFileMail();
async function person() {
  const { ctx, token } = await signedInUser(mail);
  const email = (await pool.query("SELECT email FROM users WHERE id=$1", [ctx.userId])).rows[0]
    .email as string;
  return { ctx, token, email, userId: ctx.userId as string };
}
const inTeam = async (token: string, teamId: string) =>
  requireSession((await switchWorkspace(token, teamId)).token);

it("lists every team the account belongs to with task status, and nothing else", async () => {
  const admin = await person();
  const member = await person();
  const stranger = await person();

  // 팀이 없고 개인 업무도 없으면 빈 결과다.
  expect(await getOverview(admin.ctx)).toMatchObject({ teams: [], personal: null });

  const personalWork = await createSource(admin.ctx, { ...exampleSource, title: "개인 업무" });
  const first = await createTeam(admin.ctx, "가 팀");
  const second = await createTeam(admin.ctx, "나 팀");
  const adminInFirst = await inTeam(admin.token, first.id);
  const plain = await createSource(adminInFirst, { ...exampleSource, title: "초안 없는 업무" });
  const published = await createSource(adminInFirst, exampleSource);
  const draft = await saveDraft(adminInFirst, published.revisionId, exampleDraft);
  await publishManual(adminInFirst, draft.id, 1, exampleDraft.unknowns);

  // 세션이 첫 팀에 묶여 있어도 두 팀과 개인 업무가 모두 나온다.
  const view = await getOverview(adminInFirst);
  view.teams.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "", "ko"));
  expect(view.teams.map((team) => [team.name, team.role, team.memberCount, team.current])).toEqual([
    ["가 팀", "admin", 1, true],
    ["나 팀", "admin", 1, false],
  ]);
  expect(view.teams[1]?.works).toEqual([]);
  expect(view.personal?.works.map((work) => [work.id, work.createdByName])).toEqual([
    [personalWork.id, null],
  ]);
  const works = view.teams[0]?.works ?? [];
  expect(works.find((work) => work.id === plain.id)).toMatchObject({
    title: "초안 없는 업무",
    manualId: null,
    publishedVersion: null,
    unpublishedChanges: false,
    createdByName: "사용자",
    openQuestions: 0,
    kind: "text",
  });
  expect(works.find((work) => work.id === published.id)).toMatchObject({
    manualId: draft.id,
    manualTitle: exampleDraft.title,
    publishedVersion: 1,
    needsReview: false,
    unpublishedChanges: false,
  });

  // 게시한 뒤 초안을 고치면 미게시 변경으로 나온다.
  await saveDraft(adminInFirst, published.revisionId, { ...exampleDraft, title: "고친 제목" }, 1);
  const edited = (await getOverview(adminInFirst)).teams
    .find((team) => team.id === first.id)
    ?.works.find((work) => work.id === published.id);
  expect(edited).toMatchObject({ publishedVersion: 1, unpublishedChanges: true });

  // 팀원이 아니면 그 팀이 보이지 않는다.
  expect(await getOverview(stranger.ctx)).toMatchObject({ teams: [], personal: null });

  // 초대를 수락하면 보이고, 내보내면 다시 사라진다.
  await inviteMember(adminInFirst, first.id, member.email);
  const token =
    mailsTo(mail, member.email)
      .at(-1)
      ?.match(/\/invite#([A-Za-z0-9_-]{43})/)?.[1] ?? "";
  await acceptInvite(member.ctx, token);
  const joined = await getOverview(member.ctx);
  expect(joined.teams.map((team) => [team.name, team.role, team.memberCount])).toEqual([
    ["가 팀", "member", 2],
  ]);
  expect(joined.teams[0]?.works).toHaveLength(2);
  expect(joined.personal).toBeNull();
  await removeMember(adminInFirst, first.id, member.userId);
  expect(await getOverview(member.ctx)).toMatchObject({ teams: [], personal: null });
  expect(second.id).not.toBe(first.id);
});

it("keeps authorization and work metadata in one snapshot across a non-current team's membership revocation", async () => {
  const owner = await person(),
    actor = await person();
  const team = await createTeam(owner.ctx, "권한 회수 경합 팀");
  await pool.query(
    "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
    [team.id, actor.userId],
  );
  const ownerInTeam = await inTeam(owner.token, team.id);
  const before = await createSource(ownerInTeam, {
    ...exampleSource,
    title: "회수 전에 있던 업무",
  });
  const resume = Promise.withResolvers<void>();
  let paused = false;
  const original = database.transaction;
  const intercept: typeof database.transaction = async (work) =>
    original(async (client) =>
      work(
        new Proxy(client, {
          get(target, key) {
            if (key !== "query") return Reflect.get(target, key);
            return async (sql: string, values?: unknown[]) => {
              const result = await target.query(sql, values);
              if (!paused && sql.includes("/* overview-spaces */")) {
                paused = true;
                await resume.promise;
              }
              return result;
            };
          },
        }),
      ),
    );
  const spy = vi.spyOn(database, "transaction").mockImplementationOnce(intercept);
  const pending = getOverview(actor.ctx);
  try {
    // Pause after the real authorization query, before the real work query obtains its snapshot.
    await expect.poll(() => paused, { timeout: 2000, interval: 20 }).toBe(true);
    await removeMember(ownerInTeam, team.id, actor.userId);
    const late = await createSource(ownerInTeam, {
      ...exampleSource,
      title: "권한 회수 뒤 생긴 비공개 업무",
    });
    resume.resolve();
    const result = await pending;
    const works = result.teams.find((space) => space.id === team.id)?.works ?? [];
    expect(works.map((work) => work.id)).toEqual([before.id]);
    expect(works.some((work) => work.id === late.id)).toBe(false);
    spy.mockRestore();
    expect((await getOverview(actor.ctx)).teams).toEqual([]);
    await expect(requireSession(actor.token)).resolves.toMatchObject({
      workspaceId: actor.ctx.workspaceId,
    });
  } finally {
    resume.resolve();
    await pending;
    spy.mockRestore();
  }
});

const overviewRequest = (token?: string, reader = false) =>
  new Request("http://localhost:3200/api/overview", {
    headers: {
      ...(token ? { cookie: `${reader ? "gm_reader" : "gm_owner"}=${token}` } : {}),
      ...(reader ? { "x-ghost-role": "reader" } : {}),
    },
  });

it("enforces overview HTTP login, Reader, temporary-owner, expiry and pending-terms boundaries", async () => {
  const owner = await person();
  expect((await GET(overviewRequest())).status).toBe(401);
  expect((await GET(overviewRequest(owner.token))).status).toBe(200);
  const temporary = await createWorkspace();
  expect((await GET(overviewRequest(temporary.token))).status).toBe(404);
  const source = await createSource(owner.ctx, exampleSource);
  const manual = await saveDraft(owner.ctx, source.revisionId, exampleDraft);
  await publishManual(owner.ctx, manual.id, 1, exampleDraft.unknowns);
  const reader = await shareWithNewReader(owner.ctx, manual.id);
  expect((await GET(overviewRequest(reader.token, true))).status).toBe(404);
  await pool.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE id=$1", [
    owner.ctx.sessionId,
  ]);
  expect((await GET(overviewRequest(owner.token))).status).toBe(401);
  const expired = await person();
  await pool.query("UPDATE workspaces SET expires_at=now()-interval '1 second' WHERE id=$1", [
    expired.ctx.workspaceId,
  ]);
  expect((await GET(overviewRequest(expired.token))).status).toBe(401);
  const pending = await person();
  await pool.query("UPDATE users SET terms_agreed_at=NULL WHERE id=$1", [pending.userId]);
  const response = await GET(overviewRequest(pending.token));
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ error: { code: "terms_required" } });
});

it("reports actual 014 leader, deputy and member flags without returning another user's personal work", async () => {
  const lead = await person(),
    deputy = await person(),
    member = await person();
  const team = await createTeam(lead.ctx, "014 개요 역할");
  await pool.query(
    "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'admin'),($1,$3,'member')",
    [team.id, deputy.userId, member.userId],
  );
  const privateSource = await createSource(lead.ctx, { ...exampleSource, title: "대표 개인 업무" });
  for (const [actor, role, isLead] of [
    [lead, "admin", true],
    [deputy, "admin", false],
    [member, "member", false],
  ] as const) {
    const response = await GET(overviewRequest(actor.token));
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.teams).toEqual([
      expect.objectContaining({ id: team.id, role, leadReady: true, lead: isLead, memberCount: 3 }),
    ]);
    if (isLead)
      expect(result.personal.works.map((work: { id: string }) => work.id)).toEqual([
        privateSource.id,
      ]);
    else expect(result.personal).toBeNull();
  }
});

async function overviewPage(token: string, params: Record<string, string> = {}) {
  return GET(
    new Request(`http://localhost:3200/api/overview?${new URLSearchParams(params)}`, {
      headers: { cookie: `gm_owner=${token}` },
    }),
  );
}

it("rejects malformed, duplicate and unsupported overview query parameters", async () => {
  const actor = await person();
  for (const query of [
    "limit=999999",
    "filter=bad",
    "filter=all&filter=todo",
    "afterTeam=bad",
    "workspaceId=bad",
    "afterWork=bad",
    `query=${"x".repeat(101)}`,
    `workspaceId=${actor.ctx.workspaceId}&afterTeam=${actor.ctx.workspaceId}`,
    `workspaceId=${actor.ctx.workspaceId}&afterWork=bad`,
  ]) {
    const response = await GET(
      new Request(`http://localhost:3200/api/overview?${query}`, {
        headers: { cookie: `gm_owner=${actor.token}` },
      }),
    );
    expect(response.status, query).toBe(422);
  }
});

it("pages team metadata and searches beyond the first team page without exposing private work", async () => {
  const actor = await person();
  // Bulk fixture is isolated to the CI database; app's five-admin-team creation rule is not changed.
  const teams = await database.transaction(async (db) => {
    const rows = (
      await db.query<{ id: string }>(
        `INSERT INTO workspaces(id,mode,team_name,expires_at,lead_user_id)
       SELECT gen_random_uuid(),'blank','페이지 팀 '||n,'infinity',$1 FROM generate_series(1,21) n RETURNING id`,
        [actor.userId],
      )
    ).rows;
    await db.query(
      `INSERT INTO workspace_members(workspace_id,user_id,role)
      SELECT unnest($1::uuid[]),$2,'admin'`,
      [rows.map((row) => row.id), actor.userId],
    );
    return rows.map((row) => row.id).sort();
  });
  const first = await (await overviewPage(actor.token)).json();
  expect(first.teams).toHaveLength(20);
  expect(first.teams.map((team: { id: string }) => team.id)).toEqual(teams.slice(0, 20));
  expect(first.nextTeamCursor).toBe(teams[19]);
  const next = await (await overviewPage(actor.token, { afterTeam: first.nextTeamCursor })).json();
  expect(next.teams.map((team: { id: string }) => team.id)).toEqual(teams.slice(20));
  expect(next.nextTeamCursor).toBeNull();
  actor.token = (await switchWorkspace(actor.token, teams[20] as string)).token;
  const lastCtx = await requireSession(actor.token);
  const hidden = await createSource(lastCtx, { ...exampleSource, title: "ＦＯＯ %_ 뒤쪽 업무" });
  const found = await (await overviewPage(actor.token, { query: "foo %_" })).json();
  expect(found.teams).toHaveLength(1);
  expect(found.teams[0].id).toBe(teams[20]);
  expect(found.teams[0].works.map((work: { id: string }) => work.id)).toEqual([hidden.id]);
  expect(found.counts).toEqual({ all: 1, todo: 1, published: 0 });
  const empty = await (await overviewPage(actor.token, { query: "없는 업무" })).json();
  expect(empty.teams).toHaveLength(0);
  expect(empty.counts).toEqual(found.counts);
  const stranger = await person();
  expect((await overviewPage(stranger.token, { workspaceId: teams[20] as string })).status).toBe(
    404,
  );
  expect((await overviewPage(stranger.token, { workspaceId: actor.ctx.workspaceId })).status).toBe(
    404,
  );
});

it("pages equal-microsecond work timestamps without duplicates and rechecks target membership", async () => {
  const owner = await person(),
    member = await person();
  const team = await createTeam(owner.ctx, "업무 페이지 팀");
  await pool.query(
    "INSERT INTO workspace_members(workspace_id,user_id,role) VALUES($1,$2,'member')",
    [team.id, member.userId],
  );
  const ids = (
    await pool.query<{ id: string }>(
      `INSERT INTO sources(id,workspace_id,revision,created_by,created_at)
    SELECT gen_random_uuid(),$1,1,$2,'2026-11-24T00:00:00.123456Z'::timestamptz
    FROM generate_series(1,23) RETURNING id`,
      [team.id, owner.userId],
    )
  ).rows
    .map((row) => row.id)
    .sort()
    .reverse();
  await pool.query(
    `INSERT INTO source_revisions(id,workspace_id,source_id,revision,title,text)
    SELECT gen_random_uuid(),workspace_id,id,1,'페이지 업무 '||id,repeat('합성 업무 내용 ',20) FROM sources WHERE workspace_id=$1`,
    [team.id],
  );
  const first = await (await overviewPage(member.token)).json();
  const group = first.teams[0];
  expect(group.workCount).toBe(23);
  expect(group.matchingCount).toBe(23);
  expect(group.works).toHaveLength(10);
  expect(group.works.map((work: { id: string }) => work.id)).toEqual(ids.slice(0, 10));
  const second = await (
    await overviewPage(member.token, { workspaceId: team.id, afterWork: group.nextWorkCursor })
  ).json();
  expect(second.teams[0].works.map((work: { id: string }) => work.id)).toEqual(ids.slice(10, 20));
  const third = await (
    await overviewPage(member.token, {
      workspaceId: team.id,
      afterWork: second.teams[0].nextWorkCursor,
    })
  ).json();
  expect(third.teams[0].works.map((work: { id: string }) => work.id)).toEqual(ids.slice(20));
  expect(third.teams[0].nextWorkCursor).toBeNull();
  await removeMember(await inTeam(owner.token, team.id), team.id, member.userId);
  expect(
    (await overviewPage(member.token, { workspaceId: team.id, afterWork: group.nextWorkCursor }))
      .status,
  ).toBe(404);
  const privateSource = await createSource(member.ctx, exampleSource);
  const personal = await (
    await overviewPage(member.token, { workspaceId: member.ctx.workspaceId })
  ).json();
  expect(personal.personal.works.map((work: { id: string }) => work.id)).toEqual([
    privateSource.id,
  ]);
  expect(personal.personal.works[0].createdByName).toBeNull();
});

it("keeps global overlapping status counts and paged personal work while searching manual titles", async () => {
  const actor = await person();
  await pool.query(
    `INSERT INTO sources(id,workspace_id,revision,created_by)
    SELECT gen_random_uuid(),$1,1,$2 FROM generate_series(1,11)`,
    [actor.ctx.workspaceId, actor.userId],
  );
  await pool.query(
    `INSERT INTO source_revisions(id,workspace_id,source_id,revision,title,text,uploaded_by_name)
    SELECT gen_random_uuid(),workspace_id,id,1,'개인 페이지 업무',repeat('합성 개인 내용 ',20),'개인 작성자'
    FROM sources WHERE workspace_id=$1`,
    [actor.ctx.workspaceId],
  );
  const team = await createTeam(actor.ctx, "집계 팀");
  actor.token = (await switchWorkspace(actor.token, team.id)).token;
  const ctx = await requireSession(actor.token);
  const source = await createSource(ctx, exampleSource);
  await createSource(ctx, { ...exampleSource, title: "게시되지 않은 업무" });
  const manual = await saveDraft(ctx, source.revisionId, {
    ...exampleDraft,
    title: "ＭＡＮＵＡＬ %_",
  });
  await publishManual(ctx, manual.id, 1, exampleDraft.unknowns);
  await pool.query(
    `INSERT INTO revision_questions(id,workspace_id,revision_id,position,kind,question)
    VALUES(gen_random_uuid(),$1,$2,9,'other','추가 확인할 내용')`,
    [team.id, source.revisionId],
  );
  const all = await (await overviewPage(actor.token)).json();
  expect(all.counts).toEqual({ all: 13, todo: 13, published: 1 });
  expect(all.personal.workCount).toBe(11);
  expect(all.personal.works).toHaveLength(10);
  const next = await (
    await overviewPage(actor.token, {
      workspaceId: actor.ctx.workspaceId,
      afterWork: all.personal.nextWorkCursor,
    })
  ).json();
  expect(next.personal.works).toHaveLength(1);
  expect(next.personal.nextWorkCursor).toBeNull();
  const combined = [...all.personal.works, ...next.personal.works];
  expect(new Set(combined.map((work: { id: string }) => work.id)).size).toBe(11);
  expect(
    combined.every((work: { createdByName: string | null }) => work.createdByName === null),
  ).toBe(true);
  for (const filter of ["published", "todo"]) {
    const found = await (await overviewPage(actor.token, { query: "manual %_", filter })).json();
    expect(found.counts).toEqual(all.counts);
    expect(found.teams).toHaveLength(1);
    expect(found.teams[0].works.map((work: { id: string }) => work.id)).toEqual([source.id]);
    expect(found.teams[0].matchingCount).toBe(1);
    expect(found.teams[0].works[0].openQuestions).toBe(1);
    expect(found.personal.works).toHaveLength(0);
  }
  expect(
    (await (await overviewPage(actor.token, { query: "manual _%" })).json()).teams,
  ).toHaveLength(0);
});

it("ranks each team's latest matching work while retaining historical questions and first uploader", async () => {
  const actor = await person();
  const teams = [];
  for (let i = 0; i < 5; i++) teams.push(await createTeam(actor.ctx, "순위 팀 " + i));
  await createSource(actor.ctx, exampleSource);
  const ids = teams.map((team) => team.id);
  await database.transaction(async (db) => {
    await db.query(
      `INSERT INTO sources(id,workspace_id,revision,created_by,created_at)
      SELECT gen_random_uuid(),w.id,2,$2,'2026-01-01'::timestamptz+(n/3)*interval '1 microsecond'
      FROM unnest($1::uuid[]) w(id) CROSS JOIN generate_series(1,23) n`,
      [ids, actor.userId],
    );
    await db.query(
      `WITH numbered AS (
        SELECT s.*,row_number() OVER(PARTITION BY workspace_id ORDER BY created_at,id) AS n
        FROM sources s WHERE workspace_id=ANY($1::uuid[])
      )
      INSERT INTO source_revisions(id,workspace_id,source_id,revision,title,text,created_at,uploaded_by_name)
      SELECT gen_random_uuid(),s.workspace_id,s.id,v,
        CASE WHEN v=1 THEN 'HISTORY_ONLY' WHEN n<=13 THEN 'MATCH' ELSE 'OTHER' END,
        repeat('합성 이력 내용 ',20),
        CASE WHEN v=1 THEN '2026-01-01'::timestamptz ELSE '2026-02-01'::timestamptz-n*interval '1 second' END,
        CASE WHEN v=1 THEN '최초 합성 작성자' ELSE '최근 합성 작성자' END
      FROM numbered s CROSS JOIN generate_series(1,2) v`,
      [ids],
    );
    await db.query(
      `INSERT INTO revision_questions(id,workspace_id,revision_id,position,kind,question,answer,skipped,answered_at)
      SELECT gen_random_uuid(),r.workspace_id,r.id,p,'other','합성 과거 질문',
        CASE WHEN p=1 THEN '답변 완료' ELSE NULL END,p=2,
        CASE WHEN p>0 THEN now() ELSE NULL END
      FROM source_revisions r CROSS JOIN generate_series(0,2) p
      WHERE r.workspace_id=ANY($1::uuid[]) AND r.revision=1`,
      [ids],
    );
  });
  const first = await getOverview(actor.ctx);
  expect(first.counts).toEqual({ all: 116, todo: 116, published: 0 });
  expect(first.teams).toHaveLength(5);
  expect(
    first.teams.every((team) => team.works.length === 10 && team.nextWorkCursor !== null),
  ).toBe(true);
  for (const team of teams) {
    for (const query of ["", "MATCH"]) {
      const expected = (
        await pool.query<{ id: string }>(
          `SELECT s.id FROM sources s JOIN source_revisions r ON r.source_id=s.id AND r.revision=2
        WHERE s.workspace_id=$1 AND ($2='' OR r.title=$2)
        ORDER BY s.created_at DESC,s.id DESC`,
          [team.id, query],
        )
      ).rows.map((row) => row.id);
      expect(expected).toHaveLength(query ? 13 : 23);
      const rankedView = query
        ? await getOverview(actor.ctx, new URLSearchParams({ query, filter: "todo" }))
        : first;
      const rankedGroup = rankedView.teams.find((entry) => entry.id === team.id);
      if (!rankedGroup) throw new Error("Expected six-group ranked page");
      expect(rankedGroup.matchingCount).toBe(expected.length);
      expect(rankedGroup.works.map((work) => work.id)).toEqual(expected.slice(0, 10));
      for (const work of rankedGroup.works) {
        expect(work).toMatchObject({
          revision: 2,
          createdByName: "최초 합성 작성자",
          openQuestions: 1,
        });
        expect(work.title).not.toBe("HISTORY_ONLY");
      }
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const params = new URLSearchParams({ workspaceId: team.id, query, filter: "todo" });
        if (cursor) params.set("afterWork", cursor);
        const result = await getOverview(actor.ctx, params);
        expect(result.counts).toEqual(first.counts);
        const group = result.teams[0];
        if (!group) throw new Error("Expected independent team page");
        expect(group.matchingCount).toBe(expected.length);
        expect(group.works.map((work) => work.id)).toEqual(
          expected.slice(seen.length, seen.length + 10),
        );
        for (const work of group.works) {
          expect(work).toMatchObject({
            revision: 2,
            createdByName: "최초 합성 작성자",
            openQuestions: 1,
          });
          expect(work.title).not.toBe("HISTORY_ONLY");
        }
        seen.push(...group.works.map((work) => work.id));
        cursor = group.nextWorkCursor;
      } while (cursor);
      expect(seen).toEqual(expected);
      expect(new Set(seen).size).toBe(expected.length);
    }
  }
  const oldOnly = await getOverview(actor.ctx, new URLSearchParams({ query: "HISTORY_ONLY" }));
  expect(oldOnly.teams).toEqual([]);
  expect(oldOnly.counts).toEqual(first.counts);
});
