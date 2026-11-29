import { rmSync } from "node:fs";
import { pool, transaction } from "../../src/lib/db.ts";
import { removeWorkspace } from "../../src/lib/retention.ts";
import { exampleDraft } from "../fixtures/manual-example.ts";
import { setupFileMail, signedInUser } from "../integration/mail-helper.ts";

export async function overviewFixture() {
  const users: string[] = [];
  const homes: string[] = [];
  const teams: string[] = [];
  const mail = setupFileMail();
  async function cleanup() {
    try {
      await transaction(async (db) => {
        for (const id of [...teams, ...homes]) await removeWorkspace(db, id);
        await db.query("DELETE FROM users WHERE id=ANY($1::uuid[])", [users]);
      });
    } finally {
      rmSync(mail, { recursive: true, force: true });
    }
  }
  try {
    const actor = await signedInUser(mail);
    if (!actor.ctx.userId) throw new Error("Expected synthetic account");
    users.push(actor.ctx.userId);
    homes.push(actor.ctx.workspaceId);
    const stranger = await signedInUser(mail);
    if (!stranger.ctx.userId) throw new Error("Expected synthetic stranger");
    users.push(stranger.ctx.userId);
    homes.push(stranger.ctx.workspaceId);
    async function addTeams(count: number, joined: boolean, expired = false) {
      const ids = await transaction(async (db) => {
        const result = await db.query<{ id: string }>(
          `INSERT INTO workspaces(id,mode,team_name,expires_at)
          SELECT gen_random_uuid(),'blank','Synthetic overview team',
            CASE WHEN $2 THEN now()-interval '1 day' ELSE 'infinity'::timestamptz END
          FROM generate_series(1,$1::int) RETURNING id`,
          [count, expired],
        );
        const ids = result.rows.map((row) => row.id).sort();
        await db.query(
          `INSERT INTO workspace_members(workspace_id,user_id,role)
          SELECT unnest($1::uuid[]),$2,'admin'`,
          [ids, stranger.ctx.userId],
        );
        if (joined)
          await db.query(
            `INSERT INTO workspace_members(workspace_id,user_id,role)
          SELECT unnest($1::uuid[]),$2,'member'`,
            [ids, actor.ctx.userId],
          );
        return ids;
      });
      teams.push(...ids);
      return ids;
    }
    async function seed(ids: string[], count: number, lateTeam: string | null = null) {
      await transaction(async (db) => {
        await db.query(
          `INSERT INTO sources(id,workspace_id,revision,created_by,created_at)
          SELECT gen_random_uuid(),w.id,1,$2,'2026-01-01'::timestamptz+n*interval '1 second'
          FROM unnest($1::uuid[]) w(id) CROSS JOIN generate_series(0,$3::int-1) n`,
          [ids, actor.ctx.userId, count],
        );
        await db.query(
          `WITH numbered AS (
            SELECT s.*,row_number() OVER(PARTITION BY workspace_id ORDER BY created_at,id)-1 AS n
            FROM sources s WHERE workspace_id=ANY($1::uuid[])
          )
          INSERT INTO source_revisions(id,workspace_id,source_id,revision,title,text,uploaded_by_name)
          SELECT gen_random_uuid(),workspace_id,id,1,
            CASE WHEN n%6=0 THEN 'MATCH' ELSE 'OTHER' END ||
            CASE WHEN workspace_id=$2::uuid AND n=0 THEN ' LATE_ONLY' ELSE '' END,
            repeat('Synthetic overview text ',10),'Synthetic author' FROM numbered`,
          [ids, lateTeam],
        );
        await db.query(
          `WITH numbered AS (
            SELECT s.*,row_number() OVER(PARTITION BY workspace_id ORDER BY created_at,id)-1 AS n
            FROM sources s WHERE workspace_id=ANY($1::uuid[])
          )
          INSERT INTO manuals(id,workspace_id,source_id,source_revision_id,draft,published_version,needs_review,provenance)
          SELECT gen_random_uuid(),s.workspace_id,s.id,r.id,
            jsonb_set($2::jsonb,'{title}',to_jsonb(CASE WHEN s.n%6=3 THEN 'Changed' ELSE 'Published' END::text)),
            CASE WHEN s.n%6=4 THEN NULL ELSE 1 END,s.n%6=2,'human'
          FROM numbered s JOIN source_revisions r ON r.source_id=s.id WHERE s.n%6<>5`,
          [ids, JSON.stringify(exampleDraft)],
        );
        await db.query(
          `INSERT INTO manual_versions(id,workspace_id,manual_id,version,source_revision_id,content,provenance,acknowledged_unknowns)
          SELECT gen_random_uuid(),workspace_id,id,1,source_revision_id,
            jsonb_set(draft,'{title}','"Published"'::jsonb),'human','[]'::jsonb
          FROM manuals WHERE workspace_id=ANY($1::uuid[]) AND published_version=1`,
          [ids],
        );
        await db.query(
          `INSERT INTO revision_questions(id,workspace_id,revision_id,position,kind,question)
          SELECT gen_random_uuid(),r.workspace_id,r.id,0,'other','Synthetic open question'
          FROM source_revisions r JOIN sources s ON s.id=r.source_id
          WHERE s.workspace_id=ANY($1::uuid[])
            AND extract(epoch FROM (s.created_at-'2026-01-01'::timestamptz))::int%6=1`,
          [ids],
        );
      });
    }
    return { actor, stranger, homes, teams, mail, addTeams, seed, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export async function assertOverviewEmpty() {
  const result = await pool.query<{ n: number }>(
    `SELECT ((SELECT count(*) FROM users)+(SELECT count(*) FROM workspaces)+
    (SELECT count(*) FROM sessions)+(SELECT count(*) FROM sources)+
    (SELECT count(*) FROM source_revisions)+(SELECT count(*) FROM manuals)+
    (SELECT count(*) FROM manual_versions)+(SELECT count(*) FROM revision_questions))::int AS n`,
  );
  if (result.rows[0]?.n !== 0) throw new Error("Overview fixture residue detected");
}
