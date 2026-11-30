import { createContext, useCallback, useContext, useEffect, useMemo, useState, useTransition } from "react";
import { Activity, AlertTriangle, ArrowLeft, BookOpen, Boxes, Copy, Database, Gauge, Layers3, Network, RefreshCw, X } from "lucide-react";
import { request, loadContextKeys, loadDashboard, loadErrors, loadEventRollup, loadUsageBreakdown, loadMeta, loadOccurrence, loadOccurrences, loadOperationTrend, loadTrace } from "./api";
import type { ServiceOption, DependencyHost, ErrorGroup, EventRollupRow, Health, Meta, OccurrencePage, OccurrenceRow, OperationTrend, Ranking, Summary, Trend, Usage, UsageBreakdown, UsageTrend } from "./api";
import { Chart, type Series } from "./chart";
import { rankingLink, restartIndexes, formatDuration, pageRows } from "./layout";

type DashboardData = Awaited<ReturnType<typeof loadDashboard>>;
type Tab = "Overview" | "Operations" | "Errors" | "Database" | "Dependencies" | "Usage" | "Health";
const tabs = [
  { label: "Overview" as const, icon: Layers3 },
  { label: "Operations" as const, icon: Activity },
  { label: "Errors" as const, icon: AlertTriangle },
  { label: "Database" as const, icon: Database },
  { label: "Dependencies" as const, icon: Network },
  { label: "Usage" as const, icon: Boxes },
  { label: "Health" as const, icon: Gauge },
];
const FIVE_MINUTES = 5 / 60;
const validHours = new Set([FIVE_MINUTES, 1, 24, 168, 720]);
const serviceParam = (search: URLSearchParams) => { const value = search.get("service") ?? ""; return value === "__all" ? "" : value; };
const readStored = (key: string) => { try { return window.localStorage.getItem(key); } catch { return null; } };
const writeStored = (key: string, value: string) => { try { window.localStorage.setItem(key, value); } catch { /* storage unavailable */ } };
const docsUrl = "https://sightglass-docs.trugraph.io/docs";

type Route =
  | { page: "dashboard" }
  | { page: "occurrence"; id: string }
  | { page: "trace"; traceId: string }
  | { page: "operation"; operation: string };

function parseRoute(pathname: string): Route {
  const parts = pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  if (parts[0] === "occurrence" && parts[1]) return { page: "occurrence", id: parts[1] };
  if (parts[0] === "trace" && parts[1]) return { page: "trace", traceId: parts[1] };
  if (parts[0] === "operation" && parts[1]) return { page: "operation", operation: parts[1] };
  return { page: "dashboard" };
}

type DashboardInfo = { meta?: Meta | undefined; lastSeen?: string | undefined; widen(): void };
const DashboardContext = createContext<DashboardInfo>({ widen: () => undefined });

function useLocation(): [{ route: Route; search: URLSearchParams }, (path: string, mode?: "push" | "replace", search?: string) => void] {
  const read = () => ({ route: parseRoute(window.location.pathname), search: new URLSearchParams(window.location.search) });
  const [location, setLocation] = useState(read);
  useEffect(() => {
    const restore = () => setLocation(read());
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  const navigate = useCallback((path: string, mode: "push" | "replace" = "push", search?: string) => {
    const next = `${path}${search ?? window.location.search}`;
    if (mode === "push") window.history.pushState(null, "", next);
    else window.history.replaceState(null, "", next);
    setLocation(read());
  }, []);
  return [location, navigate];
}

export function App() {
  const [{ route, search }, navigate] = useLocation();
  const [meta, setMeta] = useState<Meta>();
  useEffect(() => { void loadMeta().then(setMeta).catch(() => undefined); }, []);

  if (route.page === "occurrence") return <Shell route={route} navigate={navigate} search={search}><OccurrencePage id={route.id} navigate={navigate} /></Shell>;
  if (route.page === "trace") return <Shell route={route} navigate={navigate} search={search}><TracePage traceId={route.traceId} navigate={navigate} /></Shell>;
  if (route.page === "operation") return <Shell route={route} navigate={navigate} search={search}><OperationPage operation={route.operation} search={search} navigate={navigate} /></Shell>;
  return <Shell route={route} navigate={navigate} search={search}><Dashboard search={search} navigate={navigate} meta={meta} /></Shell>;
}

function Shell({ route, navigate, search, children }: { route: Route; navigate(path: string, mode?: "push" | "replace", search?: string): void; search: URLSearchParams; children: React.ReactNode }) {
  const activeTab = search.get("view") ?? "overview";
  return <div className="shell">
    <aside>
      <div className="brand"><Logo /><div><strong>Sightglass</strong><span>Application observability</span></div></div>
      <nav aria-label="Dashboard views">{tabs.map(({ label, icon: Icon }) => {
        const view = label.toLowerCase();
        const href = `/?${view === "overview" ? "" : `view=${view}`}`;
        return <a className={label.toLowerCase() === activeTab && route.page === "dashboard" ? "active" : ""} key={label} href={href} aria-current={label.toLowerCase() === activeTab && route.page === "dashboard" ? "page" : undefined} onClick={(event) => { event.preventDefault(); const next = new URLSearchParams(window.location.search); if (view === "overview") next.delete("view"); else next.set("view", view); navigate("/", "push", `?${next}`); }}><Icon aria-hidden="true" />{label}</a>;
      })}</nav>
      <a className="docs-link" href={docsUrl} target="_blank" rel="noreferrer"><BookOpen aria-hidden="true" />Documentation<span>↗</span></a>
      <div className="aside-note"><i /> Live · explicit operations only</div>
    </aside>
    <main>{children}</main>
  </div>;
}

function Dashboard({ search, navigate, meta }: { search: URLSearchParams; navigate(path: string, mode?: "push" | "replace", search?: string): void; meta?: Meta | undefined }) {
  const requestedTab = search.get("view");
  const tab = tabs.find(({ label }) => label.toLowerCase() === requestedTab)?.label ?? "Overview";
  const hoursRaw = search.get("hours");
  const serviceRaw = search.get("service");
  const hoursParam = Number(hoursRaw);
  const hours = validHours.has(hoursParam) ? hoursParam : FIVE_MINUTES;
  const service = serviceParam(search);
  const environment = search.get("environment") ?? "";
  const ready = hoursRaw !== null && serviceRaw !== null;
  const setParams = useCallback((updates: Record<string, string | null>, mode: "push" | "replace" = "replace") => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(updates)) { if (value === null || value === "") next.delete(key); else next.set(key, value); }
    navigate("/", mode, `?${next}`);
  }, [navigate]);

  // Home opens on the last 5 minutes of the first service (or the user's last choice) so the first load stays small.
  useEffect(() => {
    if (ready) return;
    const storedHours = Number(readStored("sg.hours"));
    const hoursValue = hoursRaw ?? String(validHours.has(storedHours) ? storedHours : FIVE_MINUTES);
    const storedService = readStored("sg.service");
    const apply = (first: string) => setParams({ hours: hoursValue, service: serviceRaw ?? storedService ?? (first || "__all") });
    if (serviceRaw !== null || storedService !== null) apply("");
    else void request<ServiceOption[]>("/api/v1/services").then((list) => apply(list[0]?.service ?? "")).catch(() => apply(""));
  }, [ready, hoursRaw, serviceRaw, setParams]);

  const [data, setData] = useState<DashboardData>();
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const refresh = useCallback(() => {
    if (!ready) return;
    setError(undefined);
    startTransition(() => { void loadDashboard(hours, { service, environment }, tab).then(setData).catch((reason: Error) => setError(reason.message)); });
  }, [environment, hours, service, tab, ready]);
  useEffect(refresh, [refresh]);

  const lastSeen = useMemo(() => data?.services.map((item) => item.lastSeen).sort().at(-1), [data]);
  const info = useMemo<DashboardInfo>(() => ({ meta, lastSeen, widen: () => setParams({ hours: "720" }) }), [meta, lastSeen, setParams]);

  return <DashboardContext.Provider value={info}>
    <header><div><p className="eyebrow">Application observability</p><h1>{tab}</h1><p className="page-description">Focused telemetry from operations your application deliberately marks.</p></div><div className="controls"><label><span>Service</span><select aria-label="Service" value={service === "" ? "__all" : service} onChange={(event) => { writeStored("sg.service", event.target.value); setParams({ service: event.target.value, environment: null }); }}><option value="__all">All services</option>{[...new Set(data?.services.map((item) => item.service) ?? [])].map((item) => <option value={item} key={item}>{item}</option>)}</select></label><label><span>Environment</span><select aria-label="Environment" value={environment} onChange={(event) => setParams({ environment: event.target.value })}><option value="">All environments</option>{[...new Set((data?.services ?? []).filter((item) => !service || item.service === service).map((item) => item.environment))].map((item) => <option value={item} key={item}>{item}</option>)}</select></label><label><span>Range</span><select aria-label="Time range" value={hours} onChange={(event) => { writeStored("sg.hours", event.target.value); setParams({ hours: event.target.value }); }}><option value={String(FIVE_MINUTES)}>Last 5 minutes</option><option value={1}>Last hour</option><option value={24}>Last 24 hours</option><option value={168}>Last 7 days</option><option value={720}>Last 30 days</option></select></label><button className="refresh" onClick={refresh} disabled={pending}><RefreshCw aria-hidden="true" />{pending ? "Refreshing…" : "Refresh"}</button></div></header>
    {error ? <div className="error" role="alert"><strong>Could not load telemetry.</strong> {error} Check the server and try refreshing.</div> : null}
    {!data || data.tab !== tab ? <Loading /> : <Content tab={tab} data={data} search={search} navigate={navigate} hours={hours} />}
  </DashboardContext.Provider>;
}

function Content({ tab, data, search, navigate, hours }: { tab: Tab; data: DashboardData; search: URLSearchParams; navigate(path: string, mode?: "push" | "replace", search?: string): void; hours: number }) {
  if (tab === "Overview") return <Overview data={data} navigate={navigate} />;
  if (tab === "Operations") return <Operations data={data} search={search} navigate={navigate} hours={hours} />;
  if (tab === "Errors") return <Errors search={search} navigate={navigate} hours={hours} />;
  if (tab === "Database") return <RankingTable title="Database work" subtitle="Normalized Prisma operations ranked by aggregate time." rows={data.database} columns={["sourceOperation", "operation", "calls", "totalMs", "averageMs", "slowestMs"]} navigate={navigate} />;
  if (tab === "Dependencies") return <DependenciesView rows={data.dependencies} hosts={data.dependencyHosts} navigate={navigate} />;
  if (tab === "Usage") return <UsageView rows={data.usage} trend={data.usageTrend} exportQuery={data.query} hours={hours} navigate={navigate} />;
  return <HealthView rows={data.health} />;
}

function Overview({ data, navigate }: { data: DashboardData; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const totals = useMemo(() => data.summary.reduce((state, row) => ({ calls: state.calls + Number(row.calls), errors: state.errors + Number(row.errors), duration: state.duration + Number(row.averageMs) * Number(row.calls) }), { calls: 0, errors: 0, duration: 0 }), [data.summary]);
  const p95 = Math.max(0, ...data.summary.map((row) => Number(row.p95)));
  return <>
    <section className="metric-grid">
      <Metric label="Observed operations" value={format(totals.calls)} detail={`${data.summary.length} named operations`} />
      <Metric label="Error rate" value={`${totals.calls ? ((totals.errors / totals.calls) * 100).toFixed(1) : "0.0"}%`} detail={`${totals.errors} failed occurrences`} tone={totals.errors ? "bad" : "good"} />
      <Metric label="Average latency" value={formatDuration(totals.calls ? Math.round(totals.duration / totals.calls) : 0)} rawMs={totals.calls ? totals.duration / totals.calls : 0} detail="Across explicit operations" />
      <Metric label="Highest p95" value={formatDuration(Math.round(p95))} rawMs={p95} detail="Slowest operation tail" />
    </section>
    <TrendPanel rows={data.trend} />
    <section className="panel"><PanelHeading title="Operation pulse" subtitle="Volume, reliability, latency, and database contribution." /><SummaryTable rows={data.summary} navigate={navigate} /></section>
    <section className="panel"><PanelHeading title="Recent occurrences" subtitle="The latest information-dense executions." /><OccurrenceTable rows={data.occurrences.slice(0, 8)} navigate={navigate} /></section>
  </>;
}

function Operations({ data, search, navigate, hours }: { data: DashboardData; search: URLSearchParams; navigate(path: string, mode?: "push" | "replace", search?: string): void; hours: number }) {
  const operation = search.get("operation") ?? "";
  const status = search.get("status") ?? "";
  const q = search.get("q") ?? "";
  const ctx = useMemo(() => search.getAll("ctx"), [search]);
  const service = serviceParam(search);
  const environment = search.get("environment") ?? "";

  const setParams = useCallback((updates: Record<string, string | null>, mode: "push" | "replace" = "replace") => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(updates)) { if (value === null || value === "") next.delete(key); else next.set(key, value); }
    navigate("/", mode, `?${next}`);
  }, [navigate]);

  const [qInput, setQInput] = useState(q);
  useEffect(() => setQInput(q), [q]);
  useEffect(() => { const timer = setTimeout(() => { if (qInput !== q) setParams({ q: qInput }); }, 350); return () => clearTimeout(timer); }, [qInput, q, setParams]);

  const [page, setPage] = useState<OccurrencePage>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string>();
  const filters = useMemo(() => ({ service, environment, operation, status, q, ctx }), [service, environment, operation, status, q, ctx]);
  useEffect(() => {
    setError(undefined);
    void loadOccurrences(hours, filters).then(setPage).catch((reason: Error) => setError(reason.message));
  }, [hours, filters]);
  const loadMore = () => {
    if (!page) return;
    setLoadingMore(true);
    void loadOccurrences(hours, filters, 50, page.rows.length)
      .then((more) => setPage({ rows: [...page.rows, ...more.rows], total: more.total }))
      .catch((reason: Error) => setError(reason.message))
      .finally(() => setLoadingMore(false));
  };

  const [contextKeys, setContextKeys] = useState<string[]>([]);
  useEffect(() => { void loadContextKeys(hours, { service, environment }).then(setContextKeys).catch(() => undefined); }, [hours, service, environment]);
  const [ctxKey, setCtxKey] = useState("");
  const [ctxValue, setCtxValue] = useState("");
  const addContext = () => {
    if (!ctxKey || !ctxValue) return;
    const next = new URLSearchParams(window.location.search);
    next.append("ctx", `${ctxKey}:${ctxValue}`);
    navigate("/", "replace", `?${next}`);
    setCtxKey(""); setCtxValue("");
  };
  const removeContext = (pair: string) => {
    const next = new URLSearchParams(window.location.search);
    next.delete("ctx", pair);
    navigate("/", "replace", `?${next}`);
  };

  const operations = useMemo(() => [...new Set(data.summary.map((row) => row.operation))].sort(), [data.summary]);

  return <section className="panel">
    <PanelHeading title="Observed operations" subtitle="Only executions your application deliberately selected." />
    <div className="filter-bar">
      <input list="operation-names" placeholder="Operation" aria-label="Filter by operation" value={operation} onChange={(event) => setParams({ operation: event.target.value })} />
      <datalist id="operation-names">{operations.map((item) => <option value={item} key={item} />)}</datalist>
      <select aria-label="Filter by status" value={status} onChange={(event) => setParams({ status: event.target.value })}><option value="">All statuses</option><option value="success">Success</option><option value="error">Error</option></select>
      <input className="search" type="search" placeholder="Search operation, error, context…" aria-label="Search occurrences" value={qInput} onChange={(event) => setQInput(event.target.value)} />
      <span className="ctx-add">
        <input list="context-key-names" placeholder="Context key" aria-label="Context key" value={ctxKey} onChange={(event) => setCtxKey(event.target.value)} />
        <datalist id="context-key-names">{contextKeys.map((item) => <option value={item} key={item} />)}</datalist>
        <input placeholder="Value" aria-label="Context value" value={ctxValue} onChange={(event) => setCtxValue(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") addContext(); }} />
        <button className="small-button" onClick={addContext} disabled={!ctxKey || !ctxValue}>Add filter</button>
      </span>
    </div>
    {ctx.length ? <div className="chips filter-chips">{ctx.map((pair) => <span key={pair}>{pair.split(":")[0]}<b>{pair.slice(pair.indexOf(":") + 1)}</b><button aria-label={`Remove filter ${pair}`} onClick={() => removeContext(pair)}><X aria-hidden="true" /></button></span>)}</div> : null}
    {error ? <div className="error" role="alert">{error}</div> : null}
    {!page ? <Loading /> : <>
      <OccurrenceTable rows={page.rows} navigate={navigate} />
      {page.rows.length < page.total ? <div className="load-more"><button className="small-button" onClick={loadMore} disabled={loadingMore}>{loadingMore ? "Loading…" : `Load more (${page.rows.length} of ${format(page.total)})`}</button></div> : page.total > 0 ? <div className="load-more done">{format(page.total)} occurrences</div> : null}
    </>}
  </section>;
}

function Errors({ search, navigate, hours }: { search: URLSearchParams; navigate(path: string, mode?: "push" | "replace", search?: string): void; hours: number }) {
  const service = serviceParam(search);
  const environment = search.get("environment") ?? "";
  const [groups, setGroups] = useState<ErrorGroup[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    setError(undefined);
    void loadErrors(hours, { service, environment }).then(setGroups).catch((reason: Error) => setError(reason.message));
  }, [hours, service, environment]);

  const sort = useSortableRows(groups ?? []);
  return <section className="panel errors-panel">
    <PanelHeading title="Error groups" subtitle="Up to 200 failure groups by operation, error type and first message line. Open the latest occurrence or view all matching failures." />
    {error ? <div className="error" role="alert">{error}</div> : null}
    {!groups ? <Loading /> : <><TableTools sort={sort} label="error groups" />{sort.pageRows.length ? <div className="error-list">{sort.pageRows.map(group => <article className="error-group" key={`${group.operation}:${group.type}:${group.message}`}>
      <div><a className="small-button" href={`/occurrence/${encodeURIComponent(group.sampleId)}`} onClick={event => { event.preventDefault(); navigate(`/occurrence/${encodeURIComponent(group.sampleId)}`); }}>Open latest</a><strong title={group.operation}>{group.operation}</strong></div>
      <p className="error-message">{group.type}: {group.message}</p>
      <div className="error-group-meta"><Status bad>{format(group.count)} failures</Status><span>First {relative(group.firstSeen)}</span><span>Last {relative(group.lastSeen)}</span><a href={`/?view=operations&operation=${encodeURIComponent(group.operation)}&status=error`} onClick={event => { event.preventDefault(); const next = new URLSearchParams(window.location.search); next.set("view", "operations"); next.set("operation", group.operation); next.set("status", "error"); next.delete("q"); navigate("/", "push", `?${next}`); }}>View operation failures</a></div>
    </article>)}</div> : <p className="table-no-match">No matching error groups.</p>}</>}
  </section>;
}

type SortDirection = "asc" | "desc";
type SortState<T> = { rows: T[]; pageRows: T[]; query: string; setQuery(value: string): void; page: number; setPage(value: number): void; total: number; pages: number; key: string; direction: SortDirection; request(column: string): void };
function compareCells(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}
function useSortableRows<T extends Record<string, any>>(rows: T[]): SortState<T> {
  const [key, setKey] = useState("");
  const [direction, setDirection] = useState<SortDirection>("asc");
  const sorted = useMemo(() => {
    if (!key) return rows;
    return [...rows].sort((a, b) => {
      const result = compareCells(a[key], b[key]);
      return direction === "asc" ? result : -result;
    });
  }, [rows, key, direction]);
  const request = (column: string) => {
    if (column === key) { setDirection(direction === "asc" ? "desc" : "asc"); return; }
    const sample = rows.find((row) => row[column] != null)?.[column];
    setKey(column);
    setDirection(typeof sample === "number" ? "desc" : "asc");
  };
  const [query, setQueryValue] = useState("");
  const [page, setPage] = useState(0);
  const result = pageRows(sorted, query, page, 25);
  const setQuery = (value: string) => { setQueryValue(value); setPage(0); };
  return { rows: sorted, pageRows: result.rows, query, setQuery, page: result.page, setPage, total: result.total, pages: result.pages, key, direction, request: (column: string) => { setPage(0); request(column); } };
}
function TableTools({ sort, label }: { sort: SortState<any>; label: string }) {
  return <div className="table-tools"><input type="search" aria-label={`Search ${label}`} placeholder={`Search ${label}…`} value={sort.query} onChange={event => sort.setQuery(event.target.value)} /><span>{sort.total ? `${sort.page * 25 + 1}-${Math.min((sort.page + 1) * 25, sort.total)}` : "0"} of {format(sort.total)} {label}</span><button className="small-button" disabled={sort.page === 0} onClick={() => sort.setPage(sort.page - 1)}>Previous</button><button className="small-button" disabled={sort.page + 1 >= sort.pages} onClick={() => sort.setPage(sort.page + 1)}>Next</button></div>;
}

function SortableTh({ label, column, sort }: { label: string; column: string; sort: SortState<any> }) {
  const active = sort.key === column;
  return <th title={column === "dbShare" ? "Summed database time / wall time. Concurrent queries can exceed 100%." : undefined} className={active ? "sortable active" : "sortable"} aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : "none"}><button type="button" className="th-sort" onClick={() => sort.request(column)}>{label}{active ? <span className="sort-indicator" aria-hidden="true">{sort.direction === "asc" ? "\u25B2" : "\u25BC"}</span> : null}</button></th>;
}

function SummaryTable({ rows, navigate }: { rows: Summary[]; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const sort = useSortableRows(rows);
  return sort.rows.length ? <><TableTools sort={sort} label="operations" /><div className="table-wrap"><table><thead><tr><SortableTh label="Operation" column="operation" sort={sort} /><SortableTh label="Service" column="service" sort={sort} /><SortableTh label="Calls" column="calls" sort={sort} /><SortableTh label="Errors" column="errorRate" sort={sort} /><SortableTh label="p50" column="p50" sort={sort} /><SortableTh label="p95" column="p95" sort={sort} /><SortableTh label="p99" column="p99" sort={sort} /><SortableTh label="DB / wall (%)" column="dbShare" sort={sort} /></tr></thead><tbody>{sort.pageRows.map((row) => <tr key={`${row.service}:${row.operation}`}><td className="primary"><a href={`/operation/${encodeURIComponent(row.operation)}`} onClick={(event) => { event.preventDefault(); navigate(`/operation/${encodeURIComponent(row.operation)}`); }}>{row.operation}</a></td><td>{row.service}</td><td>{row.calls}</td><td><Status bad={row.errors > 0}>{row.errorRate}%</Status></td><td><Duration value={row.p50} /></td><td><Duration value={row.p95} /></td><td><Duration value={row.p99} /></td><td>{row.dbShare}%</td></tr>)}</tbody></table></div></> : <Empty />; }

function OccurrenceTable({ rows, navigate }: { rows: OccurrenceRow[]; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const openOperation = (event: React.MouseEvent, operation: string) => {
    event.preventDefault(); event.stopPropagation();
    const next = new URLSearchParams(window.location.search);
    next.set("view", "operations"); next.set("operation", operation);
    navigate("/", "push", `?${next}`);
  };
  const sort = useSortableRows(rows);
  return sort.rows.length ? <div className="table-wrap"><table><thead><tr><SortableTh label="When" column="startedAt" sort={sort} /><SortableTh label="Operation" column="operation" sort={sort} /><SortableTh label="Service" column="service" sort={sort} /><SortableTh label="Status" column="status" sort={sort} /><SortableTh label="Duration" column="durationMs" sort={sort} /><th>Context</th></tr></thead><tbody>{sort.rows.map((row) => <tr key={row.id}><td>{relative(row.startedAt)}</td><td className="primary"><a title="Open this occurrence" href={`/occurrence/${encodeURIComponent(row.id)}`} onClick={event => { event.preventDefault(); navigate(`/occurrence/${encodeURIComponent(row.id)}`); }}>{row.operation}</a><a className="operation-filter" href={`/?view=operations&operation=${encodeURIComponent(row.operation)}`} onClick={(event) => openOperation(event, row.operation)}>Filter operation</a></td><td>{row.service}</td><td><Status bad={row.status === "error"}>{row.status}</Status></td><td><Duration value={row.durationMs} /></td><td className="context">{Object.entries(row.context).slice(0, 2).map(([key, value]) => `${key}: ${value}`).join(" · ") || "—"}</td></tr>)}</tbody></table></div> : <Empty />; }

function DependenciesView({ rows, hosts, navigate }: { rows: Ranking[]; hosts: DependencyHost[]; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const [host, setHost] = useState("");
  const hostSort = useSortableRows(hosts);
  const filtered = host ? rows.filter((row) => row.host === host) : rows;
  return <>
    <section className="panel"><PanelHeading title="Dependency hosts" subtitle="Every outbound destination, ranked by volume. Click a host to isolate it below." />{hostSort.rows.length ? <div className="table-wrap"><table><thead><tr><SortableTh label="Host" column="host" sort={hostSort} /><SortableTh label="Calls" column="calls" sort={hostSort} /><SortableTh label="Errors" column="errors" sort={hostSort} /><SortableTh label="Average" column="averageMs" sort={hostSort} /><SortableTh label="Slowest" column="slowestMs" sort={hostSort} /><SortableTh label="Operations" column="operations" sort={hostSort} /><SortableTh label="Paths" column="paths" sort={hostSort} /></tr></thead><tbody>{hostSort.rows.map((row) => <tr className="clickable" key={row.host} tabIndex={0} onClick={() => setHost(row.host === host ? "" : row.host)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setHost(row.host === host ? "" : row.host); } }}><td className="primary">{row.host}{row.host === host ? " (selected)" : ""}</td><td>{format(row.calls)}</td><td><Status bad={row.errors > 0}>{format(row.errors)}</Status></td><td><Duration value={row.averageMs} /></td><td><Duration value={row.slowestMs} /></td><td>{row.operations}</td><td>{row.paths}</td></tr>)}</tbody></table></div> : <Empty />}</section>
    <RankingTable title={host ? `Calls to ${host}` : "Outbound dependencies"} subtitle={host ? `Only calls targeting ${host}. Click the host again to clear.` : "Safe destinations and normalized paths captured inside observed operations."} rows={filtered} columns={["sourceOperation", "host", "method", "path", "calls", "errors", "averageMs", "slowestMs"]} navigate={navigate} />
  </>;
}

function RankingTable({ title, subtitle, rows, columns, navigate }: { title: string; subtitle: string; rows: Ranking[]; columns: string[]; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const sort = useSortableRows(rows);
  const cell = (row: Ranking, column: string, first: boolean) => {
    const target = rankingLink(row);
    if (first && target) return <a href={target} onClick={(event) => { event.preventDefault(); navigate(target); }}>{formatCell(row[column], column)}</a>;
    return formatCell(row[column], column);
  };
  return <section className="panel"><PanelHeading title={title} subtitle={subtitle} />{sort.rows.length ? <><TableTools sort={sort} label="rankings" /><div className="table-wrap"><table><thead><tr>{columns.map((column) => <SortableTh key={column} label={humanize(column)} column={column} sort={sort} />)}</tr></thead><tbody>{sort.pageRows.map((row, index) => <tr key={index}>{columns.map((column, cellIndex) => <td className={cellIndex === 0 ? "primary" : ""} key={column}>{cell(row, column, cellIndex === 0)}</td>)}</tr>)}</tbody></table></div></> : <Empty />}</section>;
}

function UsageView({ rows, trend, exportQuery, hours, navigate }: { rows: Usage[]; trend: UsageTrend[]; exportQuery: string; hours: number; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const meters = [...new Set(trend.map((row) => row.meter))];
  const [selectedMeter, setSelectedMeter] = useState("");
  const meter = meters.includes(selectedMeter) ? selectedMeter : (meters[0] ?? "");
  const series = trend.filter((row) => row.meter === meter);
  const totalEvents = rows.reduce((sum, row) => sum + Number(row.events), 0);
  const sort = useSortableRows(rows);
  return <><section className="metric-grid two"><Metric label="Ledger events" value={format(totalEvents)} detail="Idempotent durable records" /><Metric label="Active meters" value={String(new Set(rows.map((row) => row.meter)).size)} detail="Exact usage, never estimated" /></section><section className="panel"><div className="chart-heading"><PanelHeading title="Usage over time" subtitle="Exact quantities from the durable hourly meter ledger." />{meters.length > 1 ? <select aria-label="Usage meter" value={meter} onChange={(event) => setSelectedMeter(event.target.value)}>{meters.map((item) => <option value={item} key={item}>{item}</option>)}</select> : null}</div>{series.length ? <div className="single-chart"><Chart hours={series.map((row) => row.hour)} series={[{ label: `${meter} (${series[0]?.unit ?? "units"})`, values: series.map((row) => Number(row.quantity)) }]} /></div> : <Empty />}</section><section className="panel"><div className="panel-heading with-action"><PanelHeading title="Usage ledger" subtitle="Grouped by meter, customer, and service." /><div><a className="export" href={`/api/v1/usage/export?${exportQuery}`}>Export CSV</a><a className="export" href={`/api/v1/usage/export?${exportQuery}&format=json`}>JSON</a></div></div>{sort.rows.length ? <><TableTools sort={sort} label="meters" /><div className="table-wrap"><table><thead><tr><SortableTh label="Meter" column="meter" sort={sort} /><SortableTh label="Tenant" column="tenantId" sort={sort} /><SortableTh label="Service" column="service" sort={sort} /><SortableTh label="Quantity" column="quantity" sort={sort} /><SortableTh label="Unit" column="unit" sort={sort} /><SortableTh label="Events" column="events" sort={sort} /><SortableTh label="Failed" column="failures" sort={sort} /><SortableTh label="Cost (USD)" column="costUsd" sort={sort} /></tr></thead><tbody>{sort.pageRows.map((row, index) => <tr key={`${row.meter}:${row.tenantId}:${index}`}><td className="primary">{row.meter}</td><td>{row.tenantId ?? "Unassigned"}</td><td>{row.service}</td><td>{format(row.quantity)}</td><td>{row.unit ?? "units"}</td><td>{row.events}</td><td>{row.failures}</td><td>{row.costUsd ? row.costUsd.toFixed(4) : "-"}</td></tr>)}</tbody></table></div></> : <Empty />}</section><UsageBreakdownPanel hours={hours} navigate={navigate} /><EventRollupPanel hours={hours} navigate={navigate} /></>;
}

function UsageBreakdownPanel({ hours, navigate }: { hours: number; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const [by, setBy] = useState("jobId");
  const [byInput, setByInput] = useState("jobId");
  const [rows, setRows] = useState<UsageBreakdown[]>();
  const [error, setError] = useState<string>();
  useEffect(() => { const timer = window.setTimeout(() => setBy(byInput.trim() || "jobId"), 300); return () => window.clearTimeout(timer); }, [byInput]);
  useEffect(() => { setError(undefined); void loadUsageBreakdown(hours, {}, by).then(setRows).catch((reason: Error) => setError(reason.message)); }, [hours, by]);
  const sort = useSortableRows(rows ?? []);
  const openJob = (jobId: string) => { const next = new URLSearchParams(); next.set("view", "operations"); next.append("ctx", `jobId:${jobId}`); navigate("/", "push", `?${next}`); };
  return <section className="panel">
    <div className="panel-heading with-action"><PanelHeading title="Usage by context" subtitle="Meters grouped by a context or meter attribute (default jobId), with failures, cost and time. A job opens its per-video view." /><input className="search" type="search" placeholder="Group by key (jobId)" aria-label="Group usage by key" value={byInput} onChange={(event) => setByInput(event.target.value)} /></div>
    {error ? <div className="error-stack">{error}</div> : !rows ? <Loading /> : sort.rows.length ? <><TableTools sort={sort} label="context usage" /><div className="table-wrap"><table><thead><tr><SortableTh label={by} column="group" sort={sort} /><SortableTh label="Meter" column="meter" sort={sort} /><SortableTh label="Service" column="service" sort={sort} /><SortableTh label="Quantity" column="quantity" sort={sort} /><SortableTh label="Unit" column="unit" sort={sort} /><SortableTh label="Events" column="events" sort={sort} /><SortableTh label="Failed" column="failures" sort={sort} /><SortableTh label="Cost (USD)" column="costUsd" sort={sort} /><SortableTh label="Total time" column="totalMs" sort={sort} /><SortableTh label="Last seen" column="lastSeen" sort={sort} /></tr></thead><tbody>{sort.pageRows.map((row, index) => <tr key={`${row.group}:${row.meter}:${row.service}:${index}`}><td className="primary">{by === "jobId" ? <a href={`/?view=operations&ctx=${encodeURIComponent(`jobId:${row.group}`)}`} onClick={(event) => { event.preventDefault(); openJob(row.group); }}>{row.group}</a> : row.group}</td><td>{row.meter}</td><td>{row.service}</td><td>{format(row.quantity)}</td><td>{row.unit ?? "units"}</td><td>{row.events}</td><td>{row.failures}</td><td>{row.costUsd ? row.costUsd.toFixed(4) : "-"}</td><td>{row.totalMs == null ? "—" : <Duration value={row.totalMs} />}</td><td>{relative(row.lastSeen)}</td></tr>)}</tbody></table></div></> : <Empty />}
  </section>;
}

function EventRollupPanel({ hours, navigate }: { hours: number; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const [rows, setRows] = useState<EventRollupRow[]>();
  const [error, setError] = useState<string>();
  const [nameInput, setNameInput] = useState("");
  const [name, setName] = useState("");
  useEffect(() => { const timer = setTimeout(() => setName(nameInput), 350); return () => clearTimeout(timer); }, [nameInput]);
  useEffect(() => { setError(undefined); void loadEventRollup(hours, {}, name).then(setRows).catch((reason: Error) => setError(reason.message)); }, [hours, name]);
  const sort = useSortableRows(rows ?? []);
  const openJob = (jobId: string | number) => {
    const next = new URLSearchParams();
    next.set("view", "operations");
    next.append("ctx", `jobId:${jobId}`);
    navigate("/", "push", `?${next}`);
  };
  return <section className="panel">
    <div className="panel-heading with-action"><PanelHeading title="Event usage rollup" subtitle="Numeric event metrics (ms, chars, tokens) grouped by day, model and job. A job opens its per-video view." /><input className="search" type="search" placeholder="Filter event name…" aria-label="Filter by event name" value={nameInput} onChange={(event) => setNameInput(event.target.value)} /></div>
    {error ? <div className="error" role="alert">{error}</div> : null}
    {!rows ? <Loading /> : sort.rows.length ? <><TableTools sort={sort} label="event rollups" /><div className="table-wrap"><table><thead><tr><SortableTh label="Day" column="day" sort={sort} /><SortableTh label="Event" column="name" sort={sort} /><SortableTh label="Provider" column="provider" sort={sort} /><SortableTh label="Model" column="model" sort={sort} /><SortableTh label="Job" column="jobId" sort={sort} /><SortableTh label="Episode" column="episodeId" sort={sort} /><SortableTh label="Calls" column="calls" sort={sort} /><SortableTh label="Errors" column="errors" sort={sort} /><SortableTh label="Total time" column="totalMs" sort={sort} /><SortableTh label="Chars" column="chars" sort={sort} /><SortableTh label="Tokens" column="tokens" sort={sort} /></tr></thead><tbody>{sort.pageRows.map((row, index) => <tr key={`${row.day}:${row.name}:${row.model}:${row.jobId}:${index}`}><td className="primary">{row.day}</td><td>{row.name}</td><td>{row.provider ?? "—"}</td><td>{row.model ?? "—"}</td><td>{row.jobId === null ? "—" : <a href={`/?view=operations&ctx=${encodeURIComponent(`jobId:${row.jobId}`)}`} onClick={(event) => { event.preventDefault(); openJob(row.jobId!); }}>{row.jobId}</a>}</td><td>{row.episodeId ?? "—"}</td><td>{format(row.calls)}</td><td><Status bad={row.errors > 0}>{format(row.errors)}</Status></td><td>{row.totalMs === null ? "—" : <Duration value={row.totalMs} />}</td><td>{row.chars === null ? "—" : format(row.chars)}</td><td>{row.tokens === null ? "—" : format(row.tokens)}</td></tr>)}</tbody></table></div></> : <Empty />}
  </section>;
}

function HealthView({ rows }: { rows: Health[] }) {
  const [showRestarts, setShowRestarts] = useState(false);
  const grouped = new Map<string, Health[]>();
  for (const row of rows) { const key = `${row.service}:${row.environment}`; const group = grouped.get(key) ?? []; group.push(row); grouped.set(key, group); }
  return <section className="panel"><PanelHeading title="Service health" subtitle="Process and host trends. Restart markers are optional so frequent restarts do not hide the trend." /><label className="restart-toggle"><input type="checkbox" checked={showRestarts} onChange={event => setShowRestarts(event.target.checked)} /> Show restart markers</label>{grouped.size ? <div className="health-grid">{[...grouped.entries()].map(([key, samples]) => { const row = samples.at(-1)!; const hours = samples.map(item => item.timestamp); const restarts = restartIndexes(samples); const markers = showRestarts ? restarts : []; return <article className={`health-card ${row.restartCount ? "restarted" : ""}`} key={key}><div className="health-identity"><i /><strong>{row.service}</strong><span>{row.environment} · PID {row.pid}</span></div><div className="health-trends">{[
    { label: "CPU", unit: "%", values: samples.map(item => item.cpuPercent) },
    { label: "Memory", unit: "MB", values: samples.map(item => item.memoryRssBytes / 1024 / 1024) },
    { label: "Event loop lag", unit: "ms", values: samples.map(item => item.eventLoopLagMs) }
  ].map(metric => <div key={metric.label}><h3>{metric.label} ({metric.unit})</h3><Chart height={180} unit={metric.unit} markers={markers} hours={hours} series={[{ label: metric.label, values: metric.values }]} /></div>)}</div><p className="health-warning" role="status">{restarts.length ? `Attention: ${restarts.length} process restarts detected in this range. Includes deploys and process replacements, not just crashes. Review deployment history and logs if unexpected.` : "No process restarts detected in this range."}</p><p className="health-note">{restarts.length} restarts detected in this range. {showRestarts ? "Red dashed markers shown (nearby markers grouped visually)." : "Markers hidden; enable above to inspect timing."}</p><dl><dt>Reported restart count</dt><dd>{row.restartCount ?? 0}</dd><dt>Host free</dt><dd>{row.hostMemoryFreeBytes === undefined ? "—" : bytes(row.hostMemoryFreeBytes)}</dd><dt>Load (1m)</dt><dd>{row.hostLoad1m?.toFixed(2) ?? "—"}</dd><dt>Disk free</dt><dd>{row.diskFreeBytes === undefined ? "—" : bytes(row.diskFreeBytes)}</dd><dt>Uptime</dt><dd>{duration(row.uptimeSeconds)}</dd></dl></article>; })}</div> : <Empty />}</section>;
}

function OccurrencePage({ id, navigate }: { id: string; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const [value, setValue] = useState<Record<string, any>>();
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  useEffect(() => { setValue(undefined); setError(undefined); void loadOccurrence(id).then(setValue).catch((reason: Error) => setError(reason.message)); }, [id]);
  const copyLink = () => { void navigator.clipboard?.writeText(window.location.href).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => undefined); };
  if (error) return <div className="page"><BackButton /><div className="error" role="alert"><strong>Could not load the occurrence.</strong> {error}</div></div>;
  if (!value) return <div className="page"><BackButton /><Loading /></div>;
  const timeline = [...(value.events ?? []).map((item: any) => ({ ...item, kind: "event", durationMs: null })), ...(value.steps ?? []).map((item: any) => ({ ...item, kind: "step" })), ...(value.database?.operations ?? []).map((item: any) => ({ ...item, kind: "database", name: `${item.model}.${item.action}` })), ...(value.dependencies ?? []).map((item: any) => ({ ...item, kind: "dependency", name: `${item.method} ${item.host}${item.path}` }))].sort((a, b) => a.atMs - b.atMs);
  return <div className="page detail-page">
    <div className="page-head"><BackButton /><button className="small-button" onClick={copyLink}><Copy aria-hidden="true" />{copied ? "Copied" : "Copy link"}</button>{value.distributed?.traceId ? <a className="small-button" href={`/trace/${encodeURIComponent(value.distributed.traceId)}`} onClick={(event) => { event.preventDefault(); navigate(`/trace/${encodeURIComponent(value.distributed.traceId)}`); }}>Open full trace</a> : null}</div>
    <p className="eyebrow">Occurrence</p>
    <h1 className="detail-title">{value.operation}</h1>
    <div className="detail-meta"><Status bad={value.status === "error"}>{value.status}</Status><span><Duration value={value.durationMs} /></span><span>{value.service}</span><span>{value.environment}</span><span>{new Date(value.startedAt).toLocaleString()}</span></div>
    {value.error ? <div className="error-stack"><strong>{value.error.type}: {value.error.message}</strong><pre>{value.error.stack}</pre></div> : null}
    <h2>Business context</h2>
    <div className="chips">{Object.entries(value.context ?? {}).map(([key, item]) => <span key={key}>{key}<b>{String(item)}</b></span>)}</div>
    <h2>Distributed operation tree</h2>
    <DistributedTree occurrences={value.distributedOccurrences ?? [value]} currentId={value.id} navigate={navigate} />
    <h2>Local timeline</h2>
    <div className="timeline">{timeline.length ? timeline.map((item) => <div key={item.id}><i className={item.kind} /><span><Duration value={item.atMs} /></span><strong title={item.name}>{item.name}</strong><em>{item.durationMs === null ? item.kind : `$<Duration value={item.durationMs} />`}</em></div>) : <p>No child activity was captured.</p>}</div>
    <h2>Correlation</h2>
    <code className="trace-id">{value.distributed?.traceId}</code>
  </div>;
}

function TracePage({ traceId, navigate }: { traceId: string; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const [occurrences, setOccurrences] = useState<Array<Record<string, any>>>();
  const [error, setError] = useState<string>();
  useEffect(() => { setOccurrences(undefined); setError(undefined); void loadTrace(traceId).then(setOccurrences).catch((reason: Error) => setError(reason.message)); }, [traceId]);
  if (error) return <div className="page"><BackButton /><div className="error" role="alert"><strong>Could not load the trace.</strong> {error}</div></div>;
  if (!occurrences) return <div className="page"><BackButton /><Loading /></div>;
  if (!occurrences.length) return <div className="page"><BackButton /><p className="eyebrow">Trace</p><h1 className="detail-title">No occurrences</h1><Empty /></div>;
  const traceStart = Math.min(...occurrences.map((item) => Date.parse(item.startedAt)));
  const traceEnd = Math.max(...occurrences.map((item) => Date.parse(item.startedAt) + Number(item.durationMs)));
  const total = Math.max(traceEnd - traceStart, 1);
  const bySpan = new Map(occurrences.map((item) => [item.distributed?.spanId, { item, children: [] as any[] }]));
  const roots: Array<{ item: any; children: any[] }> = [];
  for (const node of bySpan.values()) { const parent = bySpan.get(node.item.distributed?.parentId); if (parent) parent.children.push(node); else roots.push(node); }

  const bar = (startMs: number, durationMs: number, status: string) => {
    const left = ((startMs - traceStart) / total) * 100;
    const width = Math.max((durationMs / total) * 100, 0.6);
    return <span className="wf-track"><i className={`wf-bar ${status === "error" ? "bad" : ""}`} style={{ left: `${left}%`, width: `${width}%` }} /></span>;
  };

  const render = (node: { item: any; children: any[] }, depth: number): React.ReactNode => {
    const item = node.item;
    const startMs = Date.parse(item.startedAt);
    const technical = [...(item.database?.operations ?? []).map((entry: any) => ({ ...entry, label: `${entry.model}.${entry.action}`, kind: "database" })), ...(item.dependencies ?? []).map((entry: any) => ({ ...entry, label: `${entry.method} ${entry.host}${entry.path}`, kind: "dependency" }))];
    return <div className="wf-branch" key={item.id}>
      <div className="wf-row" style={{ paddingLeft: depth * 18 }} role="button" tabIndex={0} onClick={() => navigate(`/occurrence/${encodeURIComponent(item.id)}`)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); navigate(`/occurrence/${encodeURIComponent(item.id)}`); } }}>
        <span className="wf-name" title={item.operation}><Status bad={item.status === "error"}>{item.status}</Status><strong>{item.service}</strong>{item.operation}</span>
        {bar(startMs, Number(item.durationMs), item.status)}
        <em><Duration value={item.durationMs} /></em>
      </div>
      {technical.map((entry: any) => <div className="wf-row technical" style={{ paddingLeft: (depth + 1) * 18 }} key={`${item.id}:${entry.id}`}><span className="wf-name" title={entry.label}><Status bad={entry.status === "error"}>{entry.status}</Status><strong>{entry.kind}</strong>{entry.label}</span>{bar(startMs + Number(entry.atMs ?? 0), Number(entry.durationMs), entry.status)}<em><Duration value={entry.durationMs} /></em></div>)}
      {node.children.map((child) => render(child, depth + 1))}
    </div>;
  };

  return <div className="page">
    <div className="page-head"><BackButton /><button className="small-button" onClick={() => void navigator.clipboard?.writeText(window.location.href).catch(() => undefined)}><Copy aria-hidden="true" />Copy link</button></div>
    <p className="eyebrow">Trace</p>
    <h1 className="detail-title">{occurrences[0]?.operation} <span className="detail-sub">{occurrences.length} occurrences · <Duration value={Math.round(total)} /> total</span></h1>
    <div className="waterfall">{roots.map((root) => render(root, 0))}</div>
    <h2>Correlation</h2>
    <code className="trace-id">{traceId}</code>
  </div>;
}

function OperationPage({ operation, search, navigate }: { operation: string; search: URLSearchParams; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const hoursParam = Number(search.get("hours"));
  const hours = validHours.has(hoursParam) ? hoursParam : 24;
  const service = serviceParam(search);
  const environment = search.get("environment") ?? "";
  const [trend, setTrend] = useState<OperationTrend[]>();
  const [recent, setRecent] = useState<OccurrencePage>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    setError(undefined);
    void loadOperationTrend(operation, hours, { service, environment }).then(setTrend).catch((reason: Error) => setError(reason.message));
    void loadOccurrences(hours, { service, environment, operation }).then(setRecent).catch(() => undefined);
  }, [operation, hours, service, environment]);
  const totals = useMemo(() => (trend ?? []).reduce((state, row) => ({ calls: state.calls + Number(row.calls), errors: state.errors + Number(row.errors) }), { calls: 0, errors: 0 }), [trend]);
  const hoursAxis = (trend ?? []).map((row) => row.hour);
  const percentileSeries: Series[] = [{ label: "p50", values: (trend ?? []).map((row) => row.p50), color: "#68d391" }, { label: "p95", values: (trend ?? []).map((row) => row.p95), color: "#e9bc68" }, { label: "p99", values: (trend ?? []).map((row) => row.p99), color: "#ff756d" }];
  return <div className="page">
    <div className="page-head"><BackButton /><a className="small-button" href={`/?view=operations&operation=${encodeURIComponent(operation)}`} onClick={(event) => { event.preventDefault(); const next = new URLSearchParams(window.location.search); next.set("view", "operations"); next.set("operation", operation); navigate("/", "push", `?${next}`); }}>All occurrences</a></div>
    <p className="eyebrow">Operation</p>
    <h1 className="detail-title">{operation}</h1>
    <div className="detail-meta"><span>{format(totals.calls)} calls</span><span>{totals.errors} errors</span><span>{totals.calls ? ((totals.errors / totals.calls) * 100).toFixed(1) : "0.0"}% error rate</span><span>Last {hours === 1 ? "hour" : hours === 24 ? "24 hours" : hours === 168 ? "7 days" : "30 days"}</span></div>
    {error ? <div className="error" role="alert">{error}</div> : null}
    {!trend ? <Loading /> : trend.length ? <>
      <section className="panel"><PanelHeading title="Latency percentiles" subtitle="Hourly p50, p95 and p99 for this operation." /><div className="single-chart"><Chart hours={hoursAxis} series={percentileSeries} unit="ms" /></div></section>
      <section className="panel"><PanelHeading title="Volume and reliability" subtitle="Hourly calls and errors." /><div className="single-chart"><Chart hours={hoursAxis} series={[{ label: "Calls", values: trend.map((row) => row.calls) }, { label: "Errors", values: trend.map((row) => row.errors), color: "#ff756d" }]} /></div></section>
      <section className="panel"><PanelHeading title="Database time / wall time (%)" subtitle="Summed database query time as a percentage of wall time. Can exceed 100% when queries run concurrently." /><div className="single-chart"><Chart hours={hoursAxis} series={[{ label: "DB / wall time", values: trend.map((row) => row.dbShare), color: "#7ea8ff" }]} unit="%" /></div></section>
    </> : <Empty />}
    <section className="panel"><PanelHeading title="Recent occurrences" subtitle="The latest executions of this operation." />{recent ? <OccurrenceTable rows={recent.rows.slice(0, 10)} navigate={navigate} /> : <Loading />}</section>
  </div>;
}

function BackButton() {
  return <button className="small-button back" onClick={() => { if (window.history.length > 1) window.history.back(); else window.location.href = "/"; }}><ArrowLeft aria-hidden="true" />Back</button>;
}

function DistributedTree({ occurrences, currentId, navigate }: { occurrences: any[]; currentId: string; navigate(path: string, mode?: "push" | "replace", search?: string): void }) {
  const bySpan = new Map(occurrences.map((item) => [item.distributed?.spanId, { item, children: [] as any[] }]));
  const roots: Array<{ item: any; children: any[] }> = [];
  for (const node of bySpan.values()) { const parent = bySpan.get(node.item.distributed?.parentId); if (parent) parent.children.push(node); else roots.push(node); }
  const render = (node: { item: any; children: any[] }, depth: number): React.ReactNode => {
    const technical = [...(node.item.database?.operations ?? []).map((item: any) => ({ ...item, label: `${item.model}.${item.action}`, kind: "database" })), ...(node.item.dependencies ?? []).map((item: any) => ({ ...item, label: `${item.method} ${item.host}${item.path}`, kind: "dependency" }))];
    const open = () => { if (node.item.id !== currentId) navigate(`/occurrence/${encodeURIComponent(node.item.id)}`); };
    return <div className="trace-branch" key={node.item.id}><div className={`trace-node ${node.item.id === currentId ? "current" : "clickable"}`} style={{ marginLeft: depth * 18 }} role={node.item.id === currentId ? undefined : "button"} tabIndex={node.item.id === currentId ? undefined : 0} onClick={open} onKeyDown={(event) => { if ((event.key === "Enter" || event.key === " ") && node.item.id !== currentId) { event.preventDefault(); open(); } }}><Status bad={node.item.status === "error"}>{node.item.status}</Status><strong>{node.item.service}</strong><span title={node.item.operation}>{node.item.operation}</span><em><Duration value={node.item.durationMs} /></em></div>{technical.map((item) => <div className="trace-node technical" style={{ marginLeft: (depth + 1) * 18 }} key={`${node.item.id}:${item.id}`}><Status bad={item.status === "error"}>{item.status}</Status><strong>{item.kind}</strong><span title={item.label}>{item.label}</span><em><Duration value={item.durationMs} /></em></div>)}{node.children.map((child) => render(child, depth + 1))}</div>;
  };
  return <div className="trace-tree">{roots.map((root) => render(root, 0))}</div>;
}

function TrendPanel({ rows }: { rows: Trend[] }) {
  const hours = rows.map((row) => row.hour);
  return <section className="panel"><PanelHeading title="Change over time" subtitle="Volume, reliability, and tail latency over time for the current selection. Windows up to an hour use minute or 5-minute steps; longer ones use hours." />{rows.length ? <div className="trend-grid"><article className="trend-card"><Chart height={140} hours={hours} series={[{ label: "Calls", values: rows.map((row) => Number(row.calls)) }]} /></article><article className="trend-card"><Chart height={140} unit="%" hours={hours} series={[{ label: "Error rate", values: rows.map((row) => Number(row.errorRate)), color: "#ff756d" }]} /></article><article className="trend-card"><Chart height={140} unit="ms" hours={hours} series={[{ label: "p95 latency", values: rows.map((row) => Number(row.p95)), color: "#e9bc68" }]} /></article></div> : <Empty />}</section>;
}

function Duration({ value }: { value: number }) { return <span title={`${value} ms`}>{formatDuration(value)}</span>; }
function Metric({ label, value, detail, tone, rawMs }: { label: string; value: string; detail: string; tone?: string; rawMs?: number }) { return <article className={`metric ${tone ?? ""}`}><span>{label}</span><strong title={rawMs === undefined ? undefined : `${rawMs} ms`}>{value}</strong><small>{detail}</small></article>; }
function PanelHeading({ title, subtitle }: { title: string; subtitle: string }) { return <div className="panel-heading"><h2>{title}</h2><p>{subtitle}</p></div>; }
function Status({ bad, children }: { bad: boolean; children: React.ReactNode }) { return <span className={`status ${bad ? "bad" : "good"}`}>{children}</span>; }
function Empty() {
  const { meta, lastSeen, widen } = useContext(DashboardContext);
  return <div className="empty"><Logo /><strong>No observed data in this range</strong>{meta ? <p>Successful operations are kept for {meta.successRetentionDays} days and errors for {meta.errorRetentionDays} days.{lastSeen ? ` Data last arrived ${relative(lastSeen)}.` : ""}</p> : <p>Instrument one operation, exercise it, and it will appear here.</p>}{meta ? <button className="small-button" onClick={widen}>View last 30 days</button> : null}</div>;
}
function Loading() { return <div className="loading"><i /><span>Looking through the glass…</span></div>; }
function Logo() { return <svg className="logo" viewBox="0 0 42 42" aria-hidden="true"><path d="M9 3h24v7c0 5-3 7-5 10 2 3 5 5 5 12v7H9v-7c0-7 3-9 5-12-2-3-5-5-5-10V3Z"/><path className="liquid" d="M14 28c3-3 5-3 7-2 3 2 5 2 7-1v8H14v-5Z"/></svg>; }
function format(value: number) { return new Intl.NumberFormat().format(value); }
function relative(value: string) { const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).valueOf()) / 1000)); if (seconds < 60) return `${seconds}s ago`; if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`; if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`; return new Date(value).toLocaleDateString(); }
function humanize(value: string) { if (value.endsWith("Ms")) return value.replace(/Ms$/, " time").replace(/^./, letter => letter.toUpperCase()); return value.replace(/([A-Z])/g, " $1").replace(/^./, (letter) => letter.toUpperCase()); }
function formatCell(value: unknown, column: string) { if (typeof value === "number" && column.toLowerCase().includes("ms")) return <Duration value={value} />; return value === null ? "—" : String(value); }
function bytes(value: number) { return `${(value / 1024 / 1024).toFixed(0)} MB`; }
function duration(seconds: number) { const hours = Math.floor(seconds / 3600); return hours > 24 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : `${hours}h ${Math.floor((seconds % 3600) / 60)}m`; }
