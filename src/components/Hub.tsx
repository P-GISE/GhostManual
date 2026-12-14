"use client";
import { HTTPError } from "ky";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { http, message, read } from "../lib/client";
import { requestDiagnostic } from "../lib/request-diagnostic";
import { taskState } from "../lib/task-state";
import { HubTree } from "./HubTree";
import { RequestDiagnostics, useRequestDiagnostics } from "./RequestDiagnostics";
import { roleText, TeamCreate } from "./Teams";

const workSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  manualTitle: z.string().nullable(),
  kind: z.enum(["text", "file"]),
  fileType: z.string().nullable(),
  provenance: z.string().nullable(),
  revision: z.number(),
  createdByName: z.string().nullable(),
  openQuestions: z.number(),
  manualId: z.uuid().nullable(),
  publishedVersion: z.number().nullable(),
  needsReview: z.boolean(),
  unpublishedChanges: z.boolean(),
});
const pageFields = {
  workCount: z.number().int().nonnegative(),
  matchingCount: z.number().int().nonnegative(),
  nextWorkCursor: z.string().nullable(),
};
const overviewSchema = z.object({
  teams: z
    .array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        role: z.enum(["admin", "member"]),
        leadReady: z.boolean(),
        lead: z.boolean(),
        memberCount: z.number(),
        current: z.boolean(),
        ...pageFields,
        works: z.array(workSchema).max(10),
      }),
    )
    .max(20),
  personal: z
    .object({
      id: z.uuid(),
      current: z.boolean(),
      ...pageFields,
      works: z.array(workSchema).max(10),
    })
    .nullable(),
  counts: z.object({ all: z.number(), todo: z.number(), published: z.number() }),
  nextTeamCursor: z.string().nullable(),
});
type Overview = z.infer<typeof overviewSchema>;
type Group = Pick<
  Overview["teams"][number],
  "id" | "works" | "workCount" | "matchingCount" | "nextWorkCursor"
>;

// 서버에서 전체 검색 후 제한된 페이지를 받는다. 이전 검색 응답은 현재 화면을 덮지 않는다.
export function Hub() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [switching, setSwitching] = useState(false);
  const navigating = useRef(false);
  const mounted = useRef(true);
  const generation = useRef(0);
  const paging = useRef(false);
  const focusTarget = useRef<string | null>(null);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [createPending, setCreatePending] = useState(false);
  const creatingBusy = useRef(false);
  const [filter, setFilter] = useState<"all" | "todo" | "published">("all");
  // 고른 보기는 이 브라우저에 기억한다. 저장소를 못 쓰면 팀별 묶음으로 연다.
  const [view, setView] = useState<"group" | "tree">("group");
  useEffect(() => {
    try {
      if (localStorage.getItem("hub-view") === "tree") setView("tree");
    } catch {}
  }, []);
  const chooseView = (next: "group" | "tree") => {
    setView(next);
    try {
      localStorage.setItem("hub-view", next);
    } catch {}
  };
  const [teamCursor, setTeamCursor] = useState<string | null>(null);
  const [back, setBack] = useState<(string | null)[]>([]);
  const [workCursors, setWorkCursors] = useState<Record<string, string[]>>({});
  const [loading, setLoading] = useState(true);
  // 로그인 직후 첫 화면이라, 세션이 넘어오지 않았을 때의 진단을 여기서 남긴다.
  const { record } = useRequestDiagnostics();
  const [failed, setFailed] = useState(false);
  // 로그인이 풀린 채로 열었을 때는 다시 불러오기 대신 로그인으로 보낸다.
  const [signedOut, setSignedOut] = useState(false);
  const [loadedKey, setLoadedKey] = useState("");
  const [reload, setReload] = useState(0);
  const refreshNotice = useRef("");
  const [pendingGroup, setPendingGroup] = useState<string | null>(null);
  const [retryWork, setRetryWork] = useState<{ id: string; cursors: string[] } | null>(null);
  const key = JSON.stringify([query, filter, teamCursor, reload]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, []);
  useEffect(() => {
    let active = true;
    const version = ++generation.current;
    paging.current = true;
    setLoading(true);
    setFailed(false);
    setError(refreshNotice.current);
    refreshNotice.current = "";
    setPendingGroup(null);
    setRetryWork(null);
    const timer = setTimeout(
      () => {
        const params = new URLSearchParams({ query, filter });
        if (teamCursor) params.set("afterTeam", teamCursor);
        void read(`/api/overview?${params}`, overviewSchema)
          .then((value) => {
            if (!active || version !== generation.current) return;
            record(requestDiagnostic("overview", undefined, 200));
            setOverview(value);
            setSignedOut(false);
            if (
              !value.teams.length &&
              !value.personal &&
              !query.trim() &&
              filter === "all" &&
              !teamCursor
            )
              setCreating(true);
            setLoadedKey(key);
            setWorkCursors({});
            setLoading(false);
            paging.current = false;
          })
          .catch(async (e) => {
            const detail = await message(e);
            if (!active || version !== generation.current) return;
            const status = e instanceof HTTPError ? e.response.status : undefined;
            record(requestDiagnostic("overview", e, status));
            setError(detail);
            setFailed(true);
            setSignedOut(status === 401);
            setLoading(false);
            paging.current = false;
          });
      },
      query ? 300 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query, filter, teamCursor, key, record]);
  useEffect(() => {
    if (!loading && !pendingGroup && focusTarget.current) {
      const target =
        document.getElementById(focusTarget.current) ?? document.getElementById("overview-title");
      focusTarget.current = null;
      target?.focus();
    }
  }, [loading, pendingGroup]);
  const resetSearch = () => {
    focusTarget.current = null;
    generation.current++;
    paging.current = true;
    setLoading(true);
    setTeamCursor(null);
    setBack([]);
  };
  const changeTeam = (cursor: string | null, previous = false) => {
    if (paging.current || navigating.current) return;
    generation.current++;
    paging.current = true;
    setLoading(true);
    focusTarget.current = "overview-title";
    setBack(previous ? back.slice(0, -1) : [...back, teamCursor]);
    setTeamCursor(cursor);
  };
  const handleActionError = (cause: unknown, detail: string, workspaceId: string | null) => {
    if (
      cause instanceof HTTPError &&
      cause.response.status === 404 &&
      overview?.teams.some((team) => team.id === workspaceId) &&
      z.object({ error: z.object({ code: z.literal("not_found") }) }).safeParse(cause.data).success
    ) {
      // 다른 문서함의 세션은 유효할 수 있다. 사라진 팀의 페이지 대신 첫 목록만 다시 요청한다.
      resetSearch();
      setOverview(null);
      setWorkCursors({});
      setRetryWork(null);
      refreshNotice.current =
        "팀 문서함을 열 수 없습니다. 현재 이용 가능한 문서함을 확인해 주세요.";
      setReload((value) => value + 1);
      return true;
    }
    setError(detail);
    if (!(cause instanceof HTTPError) || cause.response.status !== 401) return false;
    setOverview(null);
    setRetryWork(null);
    setFailed(true);
    setSignedOut(true);
    return true;
  };
  const loadWork = async (id: string, cursors: string[]) => {
    if (paging.current || navigating.current) return;
    paging.current = true;
    const version = ++generation.current;
    focusTarget.current = overview?.personal?.id === id ? "personal-works" : `team-${id}`;
    setPendingGroup(id);
    setRetryWork(null);
    setError("");
    const params = new URLSearchParams({ query, filter, workspaceId: id });
    const cursor = cursors.at(-1);
    if (cursor) params.set("afterWork", cursor);
    try {
      const value = await read(`/api/overview?${params}`, overviewSchema);
      if (!mounted.current || version !== generation.current) return;
      setOverview(
        (current) =>
          current && {
            ...current,
            counts: value.counts,
            teams: current.teams.map((team) =>
              team.id === id ? (value.teams.find((item) => item.id === id) ?? team) : team,
            ),
            personal: current.personal?.id === id ? value.personal : current.personal,
          },
      );
      setWorkCursors((current) => ({ ...current, [id]: cursors }));
    } catch (e) {
      const detail = await message(e);
      if (!mounted.current || version !== generation.current) return;
      if (!handleActionError(e, detail, id)) setRetryWork({ id, cursors });
    } finally {
      if (mounted.current && version === generation.current) {
        paging.current = false;
        setPendingGroup(null);
      }
    }
  };
  // 예제는 지금 세션의 문서함에 들어가므로, 그 팀으로 맞춘 뒤 불러오고 목록을 다시 읽는다.
  const loadExample = async (workspaceId: string) => {
    if (navigating.current || creatingBusy.current || paging.current) return;
    navigating.current = true;
    setSwitching(true);
    setError("");
    let switchingTeam = true;
    try {
      await http.post("/api/session/workspace", { json: { workspaceId } });
      switchingTeam = false;
      await http.post("/api/workspace/example", { json: { workspaceId } });
      if (mounted.current) setReload((value) => value + 1);
    } catch (e) {
      const detail = await message(e);
      if (mounted.current) handleActionError(e, detail, switchingTeam ? workspaceId : null);
    } finally {
      navigating.current = false;
      if (mounted.current) setSwitching(false);
    }
  };
  const busy = switching || createPending || loading || pendingGroup !== null;
  // 다른 탭이 쿠키를 바꿀 수 있으므로 캐시된 current 대신 선택한 문서함을 맞춘다.
  const enter = (workspaceId: string | null, href: string) => (event: React.MouseEvent) => {
    event.preventDefault();
    if (navigating.current || creatingBusy.current || paging.current || failed || loadedKey !== key)
      return;
    navigating.current = true;
    setSwitching(true);
    setError("");
    void http
      .post("/api/session/workspace", { json: { workspaceId } })
      .then(() => {
        if (mounted.current) window.location.assign(href);
      })
      .catch(async (e) => {
        const detail = await message(e);
        if (!mounted.current) return;
        navigating.current = false;
        setSwitching(false);
        handleActionError(e, detail, workspaceId);
      });
  };
  const pager = (group: Group) => {
    const cursors = workCursors[group.id] ?? [];
    if (group.matchingCount <= 10 && !cursors.length) return null;
    return (
      <div className="actions">
        <span className="help">
          업무 {group.matchingCount}개 · 현재 {group.works.length}개 표시
        </span>
        <button
          type="button"
          className="secondary"
          disabled={busy || !cursors.length}
          onClick={() => void loadWork(group.id, [])}
        >
          처음 업무
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy || !cursors.length}
          onClick={() => void loadWork(group.id, cursors.slice(0, -1))}
        >
          이전 업무
        </button>
        <button
          type="button"
          className="secondary"
          disabled={busy || !group.nextWorkCursor}
          onClick={() => {
            if (group.nextWorkCursor) void loadWork(group.id, [...cursors, group.nextWorkCursor]);
          }}
        >
          다음 업무
        </button>
      </div>
    );
  };
  const rows = (group: Group, personal = false) => {
    const visible = group.works.map((work) => ({ work, state: taskState(work) }));
    return (
      <>
        {!group.works.length && (
          <p className="muted">
            {group.workCount ? "조건에 맞는 업무가 없습니다." : "아직 올린 업무가 없습니다."}
          </p>
        )}
        {!group.workCount && !personal && (
          <div className="actions">
            <button
              type="button"
              className="secondary"
              disabled={busy}
              onClick={() => void loadExample(group.id)}
            >
              예제 불러오기
            </button>
            <span className="help">미리 써 둔 합성 예제 업무로 흐름을 먼저 볼 수 있습니다.</span>
          </div>
        )}
        <ul className="task-list">
          {visible.map(({ work, state }) => {
            // 줄을 누르면 지금 할 일 화면으로 간다. 답할 질문이 남았으면 그것이 상태다.
            const home = state.action.href;
            const status =
              work.openQuestions > 0
                ? { label: `답할 질문 ${work.openQuestions}개`, tone: "review" }
                : state.status;
            return (
              <li key={work.id} className="task-card hub-row">
                <span className={`task-icon ${work.kind}`} aria-hidden="true">
                  {work.kind === "file" ? (work.fileType ?? "xlsx").toUpperCase() : "TXT"}
                </span>
                <div className="task-main">
                  <h3>
                    <Link
                      className="task-link"
                      href={home}
                      aria-disabled={busy}
                      onClick={enter(personal ? null : group.id, home)}
                    >
                      {work.manualTitle ?? work.title}
                    </Link>
                  </h3>
                  <p className="task-meta">
                    {work.createdByName && <span>올린 사람 {work.createdByName}</span>}
                    <span>버전 {work.revision}개</span>
                    {work.provenance === "example" && <span>합성 예제</span>}
                  </p>
                </div>
                <span className={`task-status ${status.tone}`}>{status.label}</span>
              </li>
            );
          })}
        </ul>
        {pager(group)}
      </>
    );
  };
  const roleOf = (team: Overview["teams"][number]) =>
    team.leadReady
      ? team.lead
        ? "관리자"
        : team.role === "admin"
          ? "부관리자"
          : "팀원"
      : roleText[team.role];
  const chips = [
    { id: "all", label: "전체", count: overview?.counts.all ?? 0 },
    { id: "todo", label: "내가 할 일", count: overview?.counts.todo ?? 0 },
    { id: "published", label: "게시됨", count: overview?.counts.published ?? 0 },
  ] as const;
  const empty =
    overview &&
    !overview.teams.length &&
    !overview.personal &&
    !query.trim() &&
    filter === "all" &&
    !teamCursor;
  return (
    <>
      <span className="eyebrow">한눈에 보기</span>
      <h1 id="overview-title" tabIndex={-1}>
        내 문서함
      </h1>
      <p className="muted">
        내가 속한 팀의 업무와 매뉴얼을 한곳에서 봅니다. 팀 이름을 누르면 팀 관리(팀원 초대, 진행
        현황, 양식, 설정)가 열립니다.
      </p>
      {!empty && (
        <>
          <div className="task-toolbar">
            <div className="task-search">
              <input
                type="search"
                maxLength={100}
                disabled={switching}
                aria-label="업무 검색"
                placeholder="업무·매뉴얼 이름으로 찾기"
                value={query}
                onChange={(event) => {
                  resetSearch();
                  setQuery(event.target.value);
                }}
              />
            </div>
            <fieldset className="task-chips" aria-label="상태로 거르기">
              {chips.map((chip) => (
                <button
                  key={chip.id}
                  type="button"
                  aria-pressed={filter === chip.id}
                  disabled={switching}
                  onClick={() => {
                    if (filter !== chip.id) {
                      resetSearch();
                      setFilter(chip.id);
                    }
                  }}
                >
                  {chip.label} {chip.count}
                </button>
              ))}
            </fieldset>
          </div>
          <fieldset className="task-chips hub-view" aria-label="보기 방식">
            {(
              [
                ["group", "팀별 묶음"],
                ["tree", "트리"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={view === id}
                onClick={() => chooseView(id)}
              >
                {label}
              </button>
            ))}
          </fieldset>
        </>
      )}
      {loading && (
        <p className="loading" role="status">
          내 문서함을 불러오고 있습니다.
        </p>
      )}
      {pendingGroup && <p role="status">업무 페이지를 불러오고 있습니다.</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {switching && <p role="status">문서함을 전환하고 있습니다.</p>}
      {failed && <RequestDiagnostics />}
      {signedOut && (
        <>
          <p className="help">
            이 브라우저에서 로그인 상태를 확인할 수 없습니다. 로그인이 만료되었거나 팀 접근 권한이
            변경되었을 수 있습니다. 앱 안에서 연 경우 메뉴에서 Safari 또는 Chrome으로 이 주소를 열고
            다시 로그인해 주세요.
          </p>
          <p>
            <Link href="/login">로그인 화면으로</Link>
          </p>
        </>
      )}
      {!signedOut && (failed || retryWork) && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={() => {
            if (retryWork) {
              void loadWork(retryWork.id, retryWork.cursors);
            } else {
              setLoading(true);
              setReload((value) => value + 1);
            }
          }}
        >
          다시 불러오기
        </button>
      )}
      {!loading && !failed && loadedKey === key && overview && !empty && (
        <>
          {!overview.teams.length && !overview.personal && (
            <p className="muted">조건에 맞는 업무가 없습니다.</p>
          )}
          {view === "tree" && (
            <HubTree
              groups={[
                ...overview.teams.map((team) => ({
                  ...team,
                  role: roleOf(team),
                  admin: team.role === "admin",
                })),
                ...(overview.personal
                  ? [
                      {
                        ...overview.personal,
                        name: null,
                        role: null,
                        admin: false,
                        memberCount: null,
                      },
                    ]
                  : []),
              ]}
              busy={busy}
              enter={enter}
              pager={(id) => {
                const group =
                  overview.teams.find((team) => team.id === id) ??
                  (overview.personal?.id === id ? overview.personal : null);
                return group ? pager(group) : null;
              }}
            />
          )}
          {view === "group" &&
            overview.teams.map((team) => {
              const role = roleOf(team);
              return (
                <section key={team.id} className="hub-team" aria-labelledby={`team-${team.id}`}>
                  <div className="hub-team-head">
                    <h2 id={`team-${team.id}`} tabIndex={-1}>
                      <Link
                        href={`/teams/${team.id}`}
                        aria-disabled={busy}
                        onClick={enter(team.id, `/teams/${team.id}`)}
                      >
                        {team.name}
                      </Link>
                    </h2>
                    <span className="badge">{role}</span>
                    <span className="help">
                      팀원 {team.memberCount}명 · 업무 {team.workCount}개
                    </span>
                    <span className="actions">
                      <Link
                        className="button"
                        href="/sources/new"
                        aria-label={`${team.name}에 새 업무 등록`}
                        aria-disabled={busy}
                        onClick={enter(team.id, "/sources/new")}
                      >
                        새 업무 등록
                      </Link>
                    </span>
                  </div>
                  {rows(team)}
                </section>
              );
            })}
          {view === "group" && overview.personal && (
            <section className="hub-team" aria-labelledby="personal-works">
              <div className="hub-team-head">
                <h2 id="personal-works" tabIndex={-1}>
                  개인 업무
                </h2>
                <span className="help">업무 {overview.personal.workCount}개</span>
              </div>
              <p className="help">
                개인 문서함에 보관한 업무입니다. 그대로 이용하거나, 필요하면 업무를 열어 팀
                문서함으로 옮길 수 있습니다.
              </p>
              {rows(overview.personal, true)}
            </section>
          )}
          {(back.length > 0 || overview.nextTeamCursor) && (
            <nav className="actions" aria-label="문서함 페이지">
              <button
                type="button"
                className="secondary"
                disabled={busy || !back.length}
                onClick={() => changeTeam(back.at(-1) ?? null, true)}
              >
                이전 문서함
              </button>
              <button
                type="button"
                className="secondary"
                disabled={busy || !overview.nextTeamCursor}
                onClick={() => changeTeam(overview.nextTeamCursor)}
              >
                다음 문서함
              </button>
            </nav>
          )}
        </>
      )}
      {overview && (
        <div className="actions hub-legacy">
          <Link
            href="/templates"
            aria-disabled={busy || failed || loadedKey !== key}
            onClick={enter(null, "/templates")}
          >
            기존 개인 양식
          </Link>
        </div>
      )}
      {creating ? (
        <TeamCreate
          heading={empty ? "팀 문서함을 만들어 시작하세요" : "팀 문서함 만들기"}
          disabled={switching || loading || pendingGroup !== null || failed || loadedKey !== key}
          onBusyChange={(nextBusy) => {
            if (
              nextBusy &&
              (navigating.current ||
                creatingBusy.current ||
                paging.current ||
                failed ||
                loadedKey !== key)
            )
              return false;
            creatingBusy.current = nextBusy;
            setCreatePending(nextBusy);
            return true;
          }}
        />
      ) : !busy && !failed && loadedKey === key && overview ? (
        <div className="actions">
          <button type="button" className="secondary" onClick={() => setCreating(true)}>
            팀 만들기
          </button>
        </div>
      ) : null}
    </>
  );
}
