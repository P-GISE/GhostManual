"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { http, message, read } from "../lib/client";
import { LoginAgain } from "./LoginAgain";
import { TeamProgress } from "./TeamProgress";
import { roleText, workspacesSchema } from "./Teams";
import { TemplateList } from "./TemplateList";
import { usePageTitle } from "./usePageTitle";

const teamSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: z.enum(["admin", "member"]),
  members: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      department: z.string().nullable(),
      role: z.enum(["admin", "member"]),
      email: z.string().optional(),
      lead: z.boolean().optional(),
    }),
  ),
  // 대표 관리자가 정해진 팀인지(migration 014 적용 뒤). 거짓이면 예전처럼 admin 누구나 관리한다.
  leadReady: z.boolean().optional(),
  invites: z.array(z.object({ id: z.uuid(), email: z.string(), expired: z.boolean() })),
});
type Team = z.infer<typeof teamSchema>;

const tabs = [
  { id: "members", label: "팀원·초대" },
  { id: "progress", label: "진행 현황" },
  { id: "forms", label: "양식" },
  { id: "settings", label: "팀 설정" },
] as const;
type TabId = (typeof tabs)[number]["id"];

// 팀 관리 화면. 팀원·진행 현황·양식·설정을 탭으로 묶는다. 업무 목록은 내 문서함에 있다. 주소의 ?tab= 으로 탭을, ?created=1 로 만든 직후 안내를 연다.
export function TeamPage({ id }: { readonly id: string }) {
  const [team, setTeam] = useState<Team | null>(null);
  usePageTitle(team?.name);
  const [tab, setTab] = useState<TabId | null>(null);
  const [created, setCreated] = useState(false);
  // 세션 정렬을 마친 현재 팀에서만 목록을 표시하고 변경 작업을 허용한다.
  const [aligned, setAligned] = useState(false);
  const [me, setMe] = useState("");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [confirmName, setConfirmName] = useState("");
  // 관리자를 넘기려고 고른 팀원. 한 번 더 확인받는다.
  const [transfer, setTransfer] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const acting = useRef(false);
  const recheckRequired = useRef(false);
  const alive = useRef(true);
  const currentId = useRef(id);
  currentId.current = id;
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const sessionAligned = aligned && team?.id === id;
  const load = useCallback(
    (keepInputs = false) =>
      read(`/api/workspaces/${id}/members`, teamSchema).then((current) => {
        if (alive.current && currentId.current === id) {
          setTeam(current);
          if (!keepInputs) setName(current.name);
        }
        return current;
      }),
    [id],
  );
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    const query = new URLSearchParams(window.location.search);
    setTab(tabs.find((entry) => entry.id === query.get("tab"))?.id ?? "members");
    setCreated(query.get("created") === "1");
    setTeam(null);
    setAligned(false);
    setMe("");
    setTransfer("");
    recheckRequired.current = false;
    setUncertain(false);
    setError("");
    setSaved("");
    void load()
      .then(() => (active ? read("/api/workspaces", workspacesSchema) : null))
      .then((list) => {
        if (!active || !list) return;
        if (list.find((workspace) => workspace.current)?.id === id) setAligned(true);
        else {
          const destination = window.location.pathname + window.location.search;
          return http.post("/api/session/workspace", { json: { workspaceId: id } }).then(() => {
            if (active) window.location.assign(destination);
          });
        }
      })
      .catch(async (e) => {
        const detail = await message(e);
        if (active) setError(detail);
      });
    void read("/api/me", z.object({ id: z.uuid().optional(), name: z.string() }))
      .then((user) => {
        if (active) setMe(user.id ?? "");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [load, id]);
  useEffect(() => {
    if (busy) return;
    if (uncertain) document.getElementById("team-permission-refresh")?.focus();
    else if (transfer) document.getElementById(`transfer-confirm-${transfer}`)?.focus();
  }, [transfer, busy, uncertain]);
  async function act(work: () => Promise<unknown>, done: string, after?: () => void) {
    if (!sessionAligned || acting.current || recheckRequired.current || currentId.current !== id)
      return false;
    acting.current = true;
    setBusy(true);
    setError("");
    setSaved("");
    let applied = false;
    try {
      await work();
      applied = true;
      if (!alive.current || currentId.current !== id) return true;
      if (after) after();
      else {
        await load();
        if (!alive.current || currentId.current !== id) return true;
        setSaved(done);
      }
      return true;
    } catch (e) {
      const detail = await message(e);
      if (!alive.current || currentId.current !== id) return applied;
      let unconfirmed = applied;
      if (!applied) {
        try {
          await load(true);
        } catch {
          unconfirmed = true;
        }
      }
      if (!alive.current || currentId.current !== id) return applied;
      if (unconfirmed) {
        recheckRequired.current = true;
        setUncertain(true);
      }
      setError(detail + (unconfirmed ? " 변경 결과와 권한을 다시 확인한 뒤 진행하세요." : ""));
      return applied;
    } finally {
      acting.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function refreshPermissions() {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    try {
      await load(true);
      if (!alive.current || currentId.current !== id) return;
      recheckRequired.current = false;
      setUncertain(false);
      setError("");
    } catch (e) {
      const detail = await message(e);
      if (alive.current && currentId.current === id) setError(detail);
    } finally {
      acting.current = false;
      if (alive.current) setBusy(false);
    }
  }
  const blocked = !sessionAligned || busy || uncertain;
  function choose(next: TabId) {
    setTab(next);
    setCreated(false);
    setSaved("");
    window.history.replaceState(null, "", `?tab=${next}`);
  }
  // 진행 현황은 관리자와 부관리자에게만 보이는 탭이다.
  const shown = tabs.filter((entry) => entry.id !== "progress" || team?.role === "admin");
  const active = shown.some((entry) => entry.id === tab) ? tab : "members";
  // 화살표 키로 탭을 옮긴다(WAI-ARIA 탭 패턴).
  function onKey(event: React.KeyboardEvent, index: number) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const next =
      shown[(index + (event.key === "ArrowRight" ? 1 : shown.length - 1)) % shown.length];
    if (!next) return;
    choose(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  }
  if (!team || !tab)
    return error ? (
      <>
        <p className="error" role="alert">
          {error}
        </p>
        <p>
          <LoginAgain error={error}>
            <Link href="/library">내 문서함으로</Link>
          </LoginAgain>
        </p>
      </>
    ) : (
      <p className="loading" role="status">
        팀 문서함을 불러오고 있습니다.
      </p>
    );
  const admin = team.role === "admin";
  const ready = team.leadReady === true;
  // 관리자(대표)만 역할 변경·넘기기·팀 삭제를 한다. 준비 전 팀에서는 admin이 모두 한다.
  const lead = ready ? team.members.some((member) => member.id === me && member.lead) : admin;
  const roleName = (member: { role: "admin" | "member"; lead?: boolean | undefined }) =>
    ready
      ? member.lead
        ? "관리자"
        : member.role === "admin"
          ? "부관리자"
          : "팀원"
      : roleText[member.role];
  const promote = ready ? "부관리자로 지정" : "팀 관리자로 지정";
  const home = () => window.location.assign("/library");
  const waiting = (
    <p className="loading" role="status">
      이 팀 문서함으로 전환하고 있습니다.
    </p>
  );
  const invite = (
    <section className="panel" aria-labelledby="invite">
      <h2 id="invite">팀원 초대</h2>
      <label htmlFor="invite-email">초대할 사람의 이메일</label>
      <input
        id="invite-email"
        type="email"
        value={email}
        disabled={blocked}
        maxLength={254}
        onChange={(event) => setEmail(event.target.value)}
        aria-describedby="invite-help"
      />
      <p id="invite-help" className="help">
        그 이메일 주소의 계정으로 로그인한 사람만 수락할 수 있습니다. 링크는 7일 동안 유효합니다.
        후임자도 이렇게 초대합니다.
      </p>
      <div className="actions">
        <button
          type="button"
          disabled={blocked || !email.trim()}
          onClick={() => {
            if (!z.email().safeParse(email.trim()).success) {
              setSaved("");
              setError("이메일 주소 형식을 확인하세요. 예: name@example.com");
              return;
            }
            void act(
              () => http.post(`/api/workspaces/${id}/invites`, { json: { email } }),
              "초대 메일을 보냈습니다.",
            ).then((success) => {
              if (success && alive.current && currentId.current === id) setEmail("");
            });
          }}
        >
          초대 메일 보내기
        </button>
        {!email.trim() && <span className="help">이메일을 입력해야 보낼 수 있습니다.</span>}
      </div>
      {team.invites.length > 0 && (
        <>
          <h3 className="spaced">수락을 기다리는 초대</h3>
          <ul className="template-rows">
            {team.invites.map((pending) => (
              <li key={pending.id}>
                {pending.email} {pending.expired && <span className="badge">만료됨</span>}
                <span className="actions">
                  <button
                    type="button"
                    className="secondary"
                    disabled={blocked}
                    aria-label={`${pending.email} 초대 취소`}
                    onClick={() =>
                      act(
                        () => http.delete(`/api/workspaces/${id}/invites/${pending.id}`),
                        "초대를 취소했습니다.",
                      )
                    }
                  >
                    초대 취소
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
  return (
    <>
      <p className="team-crumb">
        <Link href="/library">내 문서함</Link> › 팀 관리
      </p>
      <h1 id="team-heading" tabIndex={-1}>
        {team.name}
      </h1>
      <p>
        <span className="badge">
          {roleName(team.members.find((member) => member.id === me) ?? { role: team.role })}
        </span>{" "}
        <span className="help">팀원 {team.members.length}명</span>
      </p>
      {/* 업무 목록은 내 문서함에 있다. 이 팀에 올리는 지름길만 둔다. */}
      {sessionAligned && !(created && admin) && (
        <p className="actions">
          <Link className="button" href="/sources/new">
            새 업무 등록
          </Link>
        </p>
      )}
      {!sessionAligned && !error && (active === "members" || active === "settings") && waiting}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {uncertain && (
        <button
          id="team-permission-refresh"
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            void refreshPermissions();
          }}
        >
          권한 다시 확인
        </button>
      )}
      {saved && (
        <p className="notice" role="status">
          {saved}
        </p>
      )}
      {created && admin ? (
        <>
          {/* 초대 등 다른 일을 마치면 그 결과 안내만 남긴다. */}
          <p className="notice" hidden={!!saved}>
            <strong>{team.name} 문서함을 만들었습니다.</strong> 함께 쓸 사람을 초대하거나 첫 업무를
            올리세요. 혼자 써도 됩니다.
          </p>
          {invite}
          <section className="panel" aria-labelledby="first-work">
            <h2 id="first-work">첫 업무 올리기</h2>
            <p className="muted">
              평소 쓰던 업무 파일을 올리면 매뉴얼 초안을 만들 수 있습니다. 초대는 나중에 "팀원·초대"
              탭에서 언제든 더 할 수 있습니다.
            </p>
            {sessionAligned ? (
              <div className="actions">
                <Link className="button" href="/sources/new">
                  새 업무 등록
                </Link>
                <button type="button" className="secondary" onClick={() => choose("forms")}>
                  양식 먼저 등록
                </button>
                <button type="button" className="secondary" onClick={() => choose("members")}>
                  팀 관리 보기
                </button>
              </div>
            ) : (
              waiting
            )}
          </section>
        </>
      ) : (
        <>
          <div role="tablist" aria-label={`${team.name} 메뉴`} className="tabs">
            {shown.map((entry, index) => (
              <button
                key={entry.id}
                id={`tab-${entry.id}`}
                type="button"
                role="tab"
                aria-selected={active === entry.id}
                aria-controls={`panel-${entry.id}`}
                tabIndex={active === entry.id ? 0 : -1}
                onClick={() => choose(entry.id)}
                onKeyDown={(event) => onKey(event, index)}
              >
                {entry.label}
              </button>
            ))}
          </div>
          <div id={`panel-${active}`} role="tabpanel" aria-labelledby={`tab-${active}`}>
            {active === "forms" && (sessionAligned ? <TemplateList /> : waiting)}
            {active === "progress" && <TeamProgress id={id} sessionAligned={sessionAligned} />}
            {active === "members" && (
              <>
                {admin && invite}
                <section className="panel" aria-labelledby="members">
                  <h2 id="members">팀원 {team.members.length}명</h2>
                  <ul className="template-rows">
                    {team.members.map((member) => (
                      <li key={member.id}>
                        <strong>{member.name}</strong>
                        {member.id === me && <span className="help"> (나)</span>}{" "}
                        <span className="badge">{roleName(member)}</span>{" "}
                        <span className="help">
                          {[member.department, member.email].filter(Boolean).join(" · ")}
                        </span>
                        {transfer === member.id && ready && lead && member.id !== me ? (
                          <span className="actions">
                            <span role="status">
                              {member.name} 님에게 관리자를 넘깁니다. 나는 부관리자가 됩니다.
                            </span>
                            <button
                              type="button"
                              id={`transfer-confirm-${member.id}`}
                              disabled={blocked}
                              onClick={() =>
                                act(
                                  () =>
                                    http.post(`/api/workspaces/${id}/lead`, {
                                      json: { userId: member.id },
                                    }),
                                  `${member.name} 님에게 관리자를 넘겼습니다.`,
                                ).then((success) => {
                                  if (success && alive.current && currentId.current === id) {
                                    setTransfer("");
                                    document.getElementById("team-heading")?.focus();
                                  }
                                })
                              }
                            >
                              넘기기 확인
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              disabled={blocked}
                              onClick={() => {
                                setTransfer("");
                                requestAnimationFrame(() => {
                                  if (alive.current && currentId.current === id)
                                    document.getElementById(`transfer-start-${member.id}`)?.focus();
                                });
                              }}
                            >
                              취소
                            </button>
                          </span>
                        ) : (
                          admin && (
                            <span className="actions">
                              {/* 관리자 자신의 역할은 넘기기로만 바꾼다. */}
                              {lead && !member.lead && (
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={blocked}
                                  aria-label={`${member.name} ${member.role === "admin" ? "팀원으로 변경" : promote}`}
                                  onClick={() =>
                                    act(
                                      () =>
                                        http.patch(`/api/workspaces/${id}/members/${member.id}`, {
                                          json: {
                                            role: member.role === "admin" ? "member" : "admin",
                                          },
                                        }),
                                      "역할을 바꿨습니다.",
                                    )
                                  }
                                >
                                  {member.role === "admin" ? "팀원으로 변경" : promote}
                                </button>
                              )}
                              {ready && lead && member.id !== me && (
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={blocked}
                                  id={`transfer-start-${member.id}`}
                                  aria-label={`${member.name}에게 관리자 넘기기`}
                                  onClick={() => setTransfer(member.id)}
                                >
                                  관리자 넘기기
                                </button>
                              )}
                              {/* 부관리자는 팀원만 내보낸다. */}
                              {member.id !== me && (lead || member.role === "member") && (
                                <button
                                  type="button"
                                  className="secondary"
                                  disabled={blocked}
                                  aria-label={`${member.name} 내보내기`}
                                  onClick={() =>
                                    act(
                                      () =>
                                        http.delete(`/api/workspaces/${id}/members/${member.id}`),
                                      `${member.name} 님을 내보냈습니다. 올린 자료는 팀에 남습니다.`,
                                    )
                                  }
                                >
                                  내보내기
                                </button>
                              )}
                            </span>
                          )
                        )}
                      </li>
                    ))}
                  </ul>
                  <p className="help">
                    나가거나 내보내도 그 사람이 올린 업무와 매뉴얼은 팀에 남습니다.
                    {ready &&
                      " 관리자는 팀에 한 명이고, 부관리자 지정과 관리자 넘기기, 팀 삭제는 관리자만 합니다."}
                  </p>
                </section>
              </>
            )}
            {active === "settings" && (
              <>
                {admin && (
                  <section className="panel" aria-labelledby="rename">
                    <h2 id="rename">팀 이름</h2>
                    <label htmlFor="rename-team">팀 이름 바꾸기</label>
                    <input
                      id="rename-team"
                      value={name}
                      disabled={blocked}
                      maxLength={40}
                      onChange={(event) => setName(event.target.value)}
                    />
                    <div className="actions">
                      <button
                        type="button"
                        className="secondary"
                        disabled={blocked || !name.trim() || name.trim() === team.name}
                        onClick={() =>
                          act(
                            () => http.patch(`/api/workspaces/${id}`, { json: { name } }),
                            "팀 이름을 바꿨습니다.",
                          )
                        }
                      >
                        이름 저장
                      </button>
                      {(!name.trim() || name.trim() === team.name) && (
                        <span className="help">이름을 바꿔야 저장할 수 있습니다.</span>
                      )}
                    </div>
                  </section>
                )}
                <section className="panel" aria-labelledby="leave">
                  <h2 id="leave">팀 나가기</h2>
                  <p className="help">
                    나가도 내가 올린 업무와 매뉴얼은 팀에 남습니다.{" "}
                    {ready
                      ? lead &&
                        "관리자는 팀원·초대 탭에서 다른 사람에게 관리자를 넘긴 뒤에 나갈 수 있습니다."
                      : "팀 관리자가 한 명뿐이면 다른 관리자를 지정한 뒤에 나갈 수 있습니다."}
                  </p>
                  <div className="actions">
                    <button
                      type="button"
                      className="secondary"
                      disabled={blocked || !me || (ready && lead)}
                      onClick={() =>
                        act(() => http.delete(`/api/workspaces/${id}/members/${me}`), "", home)
                      }
                    >
                      팀 나가기
                    </button>
                  </div>
                </section>
                {lead && (
                  <section className="panel" aria-labelledby="delete">
                    <h2 id="delete">팀 문서함 삭제</h2>
                    <p className="help">
                      팀의 모든 업무·버전 기록·매뉴얼·공유 링크·양식이 영구 삭제되며 되돌릴 수
                      없습니다. 확인을 위해 팀 이름 "{team.name}"을 그대로 입력하세요.
                    </p>
                    <label htmlFor="delete-team">삭제할 팀 이름</label>
                    <input
                      id="delete-team"
                      value={confirmName}
                      disabled={blocked}
                      onChange={(event) => setConfirmName(event.target.value)}
                    />
                    <div className="actions">
                      <button
                        type="button"
                        className="secondary"
                        disabled={blocked || confirmName !== team.name}
                        onClick={() =>
                          act(
                            () =>
                              http.delete(`/api/workspaces/${id}`, { json: { name: confirmName } }),
                            "",
                            home,
                          )
                        }
                      >
                        이 팀 문서함 삭제
                      </button>
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        </>
      )}
    </>
  );
}
