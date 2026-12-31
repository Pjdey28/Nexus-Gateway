import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  Check,
  ChevronDown,
  CircleHelp,
  ClipboardList,
  Clock3,
  Copy,
  FileText,
  KeyRound,
  LayoutDashboard,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Menu,
  Moon,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Route as RouteIcon,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Sun,
  Terminal,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { CurlHelperModal, TrendChart, type AnalyticsBucket } from "./components.js";
import { gatewayApiUrl } from "./dashboard.js";
import { ConsumerPortal, type TenantProfile } from "./portal.js";
import "./styles.css";

type Page =
  | "overview"
  | "tenants"
  | "keys"
  | "routing"
  | "analytics"
  | "logs"
  | "guardrails"
  | "rabbitmq"
  | "audit";
type Tone = "good" | "warning" | "bad" | "neutral";
type AdminRole = "admin" | "operator" | "viewer";
type RangeKey = "1h" | "24h" | "7d" | "all";
type Notice = { tone: Tone; title: string; detail?: string };

interface ResponseTransformConfig {
  removeHeaders: string[];
  removeFields: string[];
  renameFields: Record<string, string>;
}

interface Tenant {
  id: string;
  name: string;
  slug: string;
  active: boolean;
  createdAt: string;
}

interface ApiKeyRecord {
  id: string;
  tenantId: string;
  name: string | null;
  prefix: string;
  revokedAt: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

interface NewApiKey extends ApiKeyRecord {
  secret: string;
}

interface Upstream {
  id: string;
  name: string;
  baseUrl: string;
  healthCheckPath: string;
  weight: number;
  timeoutMs: number;
  healthy: boolean;
  circuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
  acceptingRequests: boolean;
}

interface GatewayRoute {
  id: string;
  name: string;
  publicPath: string;
  methods: string[];
  upstreamId: string | null;
  upstreamIds: string[];
  balancingStrategy: string;
  activeUpstreamId: string | null;
  retryCount: number;
  requireRequestSignature: boolean;
  cacheTtlSeconds: number;
  allowedIps: string[];
  deniedIps: string[];
  responseTransform: ResponseTransformConfig | null;
  active: boolean;
  createdAt: string;
}

interface Metrics {
  total: number;
  successful: number;
  failed: number;
  averageLatencyMs: number;
  p95LatencyMs: number;
  byMethod: Record<string, number>;
  byStatus: Record<string, number>;
  byRoute: Record<string, number>;
  byTenant: Record<string, number>;
  byUpstream: Record<string, number>;
  rateLimitRejections: number;
  upstreamFailures: number;
}

interface Readiness {
  database: string;
  redis: string;
  rabbitmq: string;
}

interface RabbitMQQueue {
  name: string;
  messagesReady: number;
  messagesUnacknowledged: number;
  consumers: number;
}

interface RabbitMQStatus {
  connection: "connected" | "disconnected";
  managementAvailable: boolean;
  queues: RabbitMQQueue[];
  processingFailures: number;
  retries: number;
  deadLetterReadyMessages: number;
  pendingOutbox: number;
}

interface Analytics {
  total: number;
  successful: number;
  failed: number;
  averageLatencyMs: number;
  p95LatencyMs: number;
  statusDistribution: Record<string, number>;
  methodDistribution: Record<string, number>;
  routeDistribution: Record<string, number>;
  timeseries: AnalyticsBucket[];
}

interface RequestLog {
  id: string;
  method: string;
  route: string;
  statusCode: number;
  latencyMs: number;
  createdAt: string;
}

interface RateLimitPolicy {
  name?: string;
  requests: number;
  windowSec: number;
  source?: string;
}

interface AuditLogRecord {
  id: string;
  actor: string;
  action: string;
  targetType: string;
  targetId: string | null;
  tenantId: string | null;
  requestId: string | null;
  createdAt: string;
}

interface AuditLogPage {
  items: AuditLogRecord[];
  nextCursor: string | null;
}

interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  error?: { code?: string; message?: string };
}

interface NavGroup {
  label: string;
  items: { id: Page; label: string; icon: typeof LayoutDashboard }[];
}

const navGroups: NavGroup[] = [
  {
    label: "Monitor",
    items: [
      { id: "overview", label: "Overview", icon: LayoutDashboard },
      { id: "analytics", label: "Analytics", icon: BarChart3 },
      { id: "logs", label: "Gateway logs", icon: FileText },
      { id: "rabbitmq", label: "RabbitMQ", icon: Activity },
    ],
  },
  {
    label: "Traffic",
    items: [
      { id: "routing", label: "Upstreams & routes", icon: RouteIcon },
      { id: "guardrails", label: "Limits & circuits", icon: Shield },
    ],
  },
  {
    label: "Access",
    items: [
      { id: "tenants", label: "Tenants", icon: Users },
      { id: "keys", label: "API keys", icon: KeyRound },
      { id: "audit", label: "Audit log", icon: ClipboardList },
    ],
  },
];

const pageCopy: Record<Page, { title: string; description: string }> = {
  overview: {
    title: "Overview",
    description: "Process-level telemetry, dependency readiness, and recent tenant requests.",
  },
  tenants: {
    title: "Tenants",
    description: "Create and switch between isolated customer environments.",
  },
  keys: {
    title: "API keys",
    description: "Issue, expire, verify, and revoke hashed tenant credentials.",
  },
  routing: {
    title: "Upstreams & routes",
    description: "Register origin targets, configure caching/IP/transforms, and manage live routes.",
  },
  analytics: {
    title: "Traffic analytics",
    description: "Time-series trends, latency percentiles, and persisted distributions per tenant.",
  },
  logs: {
    title: "Gateway logs",
    description: "Search recent persisted requests and isolate 4xx/5xx failures.",
  },
  guardrails: {
    title: "Limits & circuits",
    description: "Configure tenant request budgets and inspect circuit-breaker states.",
  },
  rabbitmq: {
    title: "RabbitMQ",
    description: "Broker connection, queue depth, retries, dead letters, and outbox backlog.",
  },
  audit: {
    title: "Audit log",
    description: "Recorded administrative mutations linked by actor and request ID.",
  },
};

const gatewayEndpoint = import.meta.env.VITE_API_URL?.trim() || "/api (Vite proxy)";
const publicGatewayBase = import.meta.env.VITE_API_URL?.trim() || "http://localhost:3000";

function storedTenants(): Tenant[] {
  try {
    const raw = window.localStorage.getItem("nexus-dashboard-tenants");
    return raw ? (JSON.parse(raw) as Tenant[]) : [];
  } catch {
    return [];
  }
}

function initialTheme(): "light" | "dark" {
  try {
    const saved = window.localStorage.getItem("nexus-theme");
    if (saved === "dark" || saved === "light") return saved;
  } catch {
    // ignore storage errors
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function apiError<T>(payload: ApiEnvelope<T>, status: number): Error {
  return new Error(payload.error?.message ?? `Request failed (${status})`);
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(gatewayApiUrl("/api", path), {
    ...options,
    headers,
    credentials: "include",
  });
  let payload: ApiEnvelope<T>;
  try {
    payload = (await response.json()) as ApiEnvelope<T>;
  } catch {
    throw new Error(`Gateway returned an unreadable response (${response.status})`);
  }
  if (!response.ok || !payload.success) {
    throw apiError(payload, response.status);
  }
  return payload.data;
}

function dateLabel(value?: string | null): string {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function compactNumber(value: number): string {
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(
    value,
  );
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0] ?? "")
    .join("")
    .toUpperCase();
}

function rangeStartIso(range: RangeKey): string | undefined {
  const now = Date.now();
  if (range === "1h") return new Date(now - 3_600_000).toISOString();
  if (range === "24h") return new Date(now - 24 * 3_600_000).toISOString();
  if (range === "7d") return new Date(now - 7 * 24 * 3_600_000).toISOString();
  return undefined;
}

function parseCsvList(raw: string): string[] {
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseRenameMap(raw: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const line of raw.split(/[\n,]+/)) {
    const [src, dst] = line.split(":").map((part) => part.trim());
    if (src && dst) {
      map[src] = dst;
    }
  }
  return map;
}

function formatRenameMap(map?: Record<string, string> | null): string {
  if (!map) return "";
  return Object.entries(map)
    .map(([src, dst]) => `${src}:${dst}`)
    .join("\n");
}

function BrandMark() {
  return (
    <div className="brand-mark" aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
        <path
          d="M2.5 8H7.5L11.5 4M7.5 8L11.5 12"
          stroke="#F6F6F3"
          strokeWidth="1.5"
          strokeLinecap="square"
        />
        <rect x="1.5" y="6.5" width="3" height="3" fill="#F6F6F3" />
        <rect x="11" y="2.5" width="3" height="3" fill="#D9480F" />
        <rect x="11" y="10.5" width="3" height="3" fill="#F6F6F3" />
      </svg>
    </div>
  );
}

function App() {
  const [page, setPage] = useState<Page>("overview");
  const [theme, setTheme] = useState<"light" | "dark">(initialTheme);
  const [authMode, setAuthMode] = useState<"admin" | "consumer">("admin");
  const [checkingSession, setCheckingSession] = useState(true);
  const [adminRole, setAdminRole] = useState<AdminRole>("viewer");
  const [adminActor, setAdminActor] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [consumerKey, setConsumerKey] = useState("");
  const [consumerProfile, setConsumerProfile] = useState<TenantProfile | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [tenantList, setTenantList] = useState<Tenant[]>(storedTenants);
  const [activeTenantId, setActiveTenantId] = useState(
    () => window.localStorage.getItem("nexus-dashboard-active-tenant") ?? "",
  );
  const [analyticsRange, setAnalyticsRange] = useState<RangeKey>("24h");
  const [metrics, setMetrics] = useState<Metrics | null>(null);
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [rabbitMQ, setRabbitMQ] = useState<RabbitMQStatus | null>(null);
  const [rabbitLoading, setRabbitLoading] = useState(false);
  const [rabbitError, setRabbitError] = useState("");
  const [keys, setKeys] = useState<ApiKeyRecord[]>([]);
  const [upstreams, setUpstreams] = useState<Upstream[]>([]);
  const [routes, setRoutes] = useState<GatewayRoute[]>([]);
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [logs, setLogs] = useState<RequestLog[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState("");
  const [rateLimit, setRateLimit] = useState<RateLimitPolicy | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [auditNextCursor, setAuditNextCursor] = useState<string | null>(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState("");
  const [newKey, setNewKey] = useState<NewApiKey | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const canConfigure = adminRole === "admin" || adminRole === "operator";
  const canAdmin = adminRole === "admin";

  const selectedTenant = useMemo(
    () => tenantList.find((item) => item.id === activeTenantId),
    [activeTenantId, tenantList],
  );
  const copy = pageCopy[page];

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      window.localStorage.setItem("nexus-theme", theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const updateTenantList = useCallback((next: Tenant[]) => {
    setTenantList(next);
    window.localStorage.setItem("nexus-dashboard-tenants", JSON.stringify(next));
  }, []);

  const hydrateAdminWorkspace = useCallback(async () => {
    const [nextReadiness, nextMetrics, nextTenants] = await Promise.all([
      request<Readiness>("/ready").catch(() => null),
      request<Metrics>("/metrics"),
      request<Tenant[]>("/admin/tenants"),
    ]);
    setReadiness(nextReadiness);
    setMetrics(nextMetrics);
    updateTenantList(nextTenants);
  }, [updateTenantList]);

  useEffect(() => {
    let active = true;
    const restoreSession = async () => {
      try {
        const session = await request<{
          authenticated: boolean;
          role?: AdminRole;
          actor?: string;
        }>("/admin/session");
        if (active && session.authenticated) {
          setAdminRole(session.role ?? "viewer");
          setAdminActor(session.actor ?? "administrator");
          setConnected(true);
          await hydrateAdminWorkspace();
        }
      } catch {
        // Stay signed out
      } finally {
        if (active) setCheckingSession(false);
      }
    };
    void restoreSession();
    return () => {
      active = false;
    };
  }, [hydrateAdminWorkspace]);

  const loadAnalytics = useCallback(
    async (id: string, range: RangeKey) => {
      if (!id) return;
      const from = rangeStartIso(range);
      const path = `/admin/tenants/${encodeURIComponent(id)}/analytics${
        from ? `?${new URLSearchParams({ from })}` : ""
      }`;
      setAnalytics(await request<Analytics>(path));
    },
    [],
  );

  const loadTenant = useCallback(
    async (id: string, range: RangeKey = analyticsRange) => {
      if (!id) return;
      const tenantPath = `/admin/tenants/${encodeURIComponent(id)}`;
      const from = rangeStartIso(range);
      const analyticsUrl = `${tenantPath}/analytics${from ? `?${new URLSearchParams({ from })}` : ""}`;
      const [tenantInfo, keyList, upstreamList, routeList, analyticsData, requestLogs, policy] =
        await Promise.all([
          request<Tenant>(tenantPath),
          request<ApiKeyRecord[]>(`${tenantPath}/api-keys`),
          request<Upstream[]>(`${tenantPath}/upstreams`),
          request<GatewayRoute[]>(`${tenantPath}/routes`),
          request<Analytics>(analyticsUrl),
          request<RequestLog[]>(`${tenantPath}/request-logs`),
          request<RateLimitPolicy>(`${tenantPath}/rate-limit`),
        ]);
      setKeys(keyList);
      setUpstreams(upstreamList);
      setRoutes(routeList);
      setAnalytics(analyticsData);
      setLogs(requestLogs);
      setRateLimit(policy);
      setTenantList((items) => {
        const next = [tenantInfo, ...items.filter((item) => item.id !== tenantInfo.id)];
        window.localStorage.setItem("nexus-dashboard-tenants", JSON.stringify(next));
        return next;
      });
    },
    [analyticsRange],
  );

  const loadRabbitMQ = useCallback(async () => {
    setRabbitLoading(true);
    setRabbitError("");
    try {
      setRabbitMQ(await request<RabbitMQStatus>("/admin/rabbitmq"));
    } catch (error) {
      setRabbitError(
        error instanceof Error ? error.message : "RabbitMQ metrics could not be loaded.",
      );
    } finally {
      setRabbitLoading(false);
    }
  }, []);

  const loadRequestLogs = useCallback(async () => {
    if (!activeTenantId) return;
    setLogsLoading(true);
    setLogsError("");
    try {
      setLogs(
        await request<RequestLog[]>(
          `/admin/tenants/${encodeURIComponent(activeTenantId)}/request-logs`,
        ),
      );
    } catch (error) {
      setLogsError(error instanceof Error ? error.message : "Gateway logs could not be loaded.");
    } finally {
      setLogsLoading(false);
    }
  }, [activeTenantId]);

  useEffect(() => {
    if (!connected || page !== "rabbitmq") return;
    void loadRabbitMQ();
    const timer = window.setInterval(() => void loadRabbitMQ(), 10_000);
    return () => window.clearInterval(timer);
  }, [connected, loadRabbitMQ, page]);

  useEffect(() => {
    if (!connected || page !== "logs" || !activeTenantId) return;
    void loadRequestLogs();
    const timer = window.setInterval(() => void loadRequestLogs(), 10_000);
    return () => window.clearInterval(timer);
  }, [activeTenantId, connected, loadRequestLogs, page]);

  useEffect(() => {
    if (!connected || page !== "overview") return;
    const refreshLiveMetrics = async () => {
      try {
        const [nextMetrics, nextReadiness] = await Promise.all([
          request<Metrics>("/metrics"),
          request<Readiness>("/ready"),
        ]);
        setMetrics(nextMetrics);
        setReadiness(nextReadiness);
      } catch {
        setNotice({
          tone: "warning",
          title: "Live metrics paused",
          detail: "Retrying automatically.",
        });
      }
    };
    const timer = window.setInterval(() => void refreshLiveMetrics(), 10_000);
    return () => window.clearInterval(timer);
  }, [connected, page]);

  const refresh = useCallback(async () => {
    setBusy(true);
    try {
      await hydrateAdminWorkspace();
      if (activeTenantId) await loadTenant(activeTenantId, analyticsRange);
      setNotice({ tone: "good", title: "Refreshed", detail: "Latest gateway state loaded." });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Refresh failed",
        detail: error instanceof Error ? error.message : "The gateway request failed.",
      });
    } finally {
      setBusy(false);
    }
  }, [activeTenantId, analyticsRange, hydrateAdminWorkspace, loadTenant]);

  const loadAuditLogs = useCallback(async (cursor?: string) => {
    setAuditLoading(true);
    setAuditError("");
    const query = new URLSearchParams({ limit: "50" });
    if (cursor) query.set("cursor", cursor);
    try {
      const result = await request<AuditLogPage>(`/admin/audit-logs?${query}`);
      setAuditLogs((current) => (cursor ? [...current, ...result.items] : result.items));
      setAuditNextCursor(result.nextCursor);
    } catch (error) {
      setAuditError(error instanceof Error ? error.message : "The audit log request failed.");
    } finally {
      setAuditLoading(false);
    }
  }, []);

  useEffect(() => {
    if (connected && page === "audit") {
      void loadAuditLogs();
    }
  }, [connected, loadAuditLogs, page]);

  useEffect(() => {
    if (connected && activeTenantId) {
      void loadTenant(activeTenantId, analyticsRange).catch((error: unknown) => {
        setNotice({
          tone: "bad",
          title: "Tenant load failed",
          detail: error instanceof Error ? error.message : "The tenant request failed.",
        });
      });
    }
  }, [activeTenantId, analyticsRange, connected, loadTenant]);

  async function connectAdmin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = keyInput.trim();
    if (!candidate) {
      setNotice({ tone: "warning", title: "Enter an administrator key" });
      return;
    }
    setConnecting(true);
    try {
      const session = await request<{ authenticated: boolean; role: AdminRole; actor: string }>(
        "/admin/login",
        { method: "POST", body: JSON.stringify({ key: candidate }) },
      );
      setAdminRole(session.role);
      setAdminActor(session.actor);
      setConnected(true);
      await hydrateAdminWorkspace();
      setKeyInput("");
      setNotice({
        tone: "good",
        title: `Signed in as ${session.role}`,
        detail: "Session stored in HttpOnly cookie (survives reload).",
      });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Sign in failed",
        detail: error instanceof Error ? error.message : "Check the key and gateway status.",
      });
    } finally {
      setConnecting(false);
    }
  }

  async function connectConsumer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = keyInput.trim();
    if (!candidate) {
      setNotice({ tone: "warning", title: "Enter a tenant API key" });
      return;
    }
    setConnecting(true);
    try {
      const response = await fetch(gatewayApiUrl("/api", "/tenant/me"), {
        headers: { "x-api-key": candidate },
      });
      const payload = (await response.json()) as ApiEnvelope<TenantProfile>;
      if (!response.ok || !payload.success) throw apiError(payload, response.status);
      setConsumerKey(candidate);
      setConsumerProfile(payload.data);
      setKeyInput("");
      setNotice({ tone: "good", title: "Tenant portal opened", detail: payload.data.tenantSlug });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Invalid API key",
        detail: error instanceof Error ? error.message : "Check the key and try again.",
      });
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    if (connected) {
      await request("/admin/logout", { method: "POST", body: "{}" }).catch(() => undefined);
    }
    setConnected(false);
    setAdminRole("viewer");
    setAdminActor("");
    setConsumerKey("");
    setConsumerProfile(null);
    setReadiness(null);
    setRabbitMQ(null);
    setRabbitError("");
    setMetrics(null);
    setKeys([]);
    setUpstreams([]);
    setRoutes([]);
    setAnalytics(null);
    setLogs([]);
    setRateLimit(null);
    setAuditLogs([]);
    setAuditNextCursor(null);
    setAuditError("");
    setNotice({ tone: "neutral", title: "Signed out" });
  }

  function chooseTenant(id: string) {
    setActiveTenantId(id);
    if (id) window.localStorage.setItem("nexus-dashboard-active-tenant", id);
    else window.localStorage.removeItem("nexus-dashboard-active-tenant");
  }

  async function createTenant(name: string, slug: string) {
    setBusy(true);
    try {
      const created = await request<Tenant>("/admin/tenants", {
        method: "POST",
        body: JSON.stringify({ name, slug }),
      });
      updateTenantList([created, ...tenantList.filter((item) => item.id !== created.id)]);
      chooseTenant(created.id);
      setNotice({ tone: "good", title: "Tenant created", detail: created.slug });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Tenant not created",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function createApiKey(name: string, expiresAt?: string) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      const created = await request<NewApiKey>(
        `/admin/tenants/${encodeURIComponent(activeTenantId)}/api-keys`,
        {
          method: "POST",
          body: JSON.stringify({ name, ...(expiresAt ? { expiresAt } : {}) }),
        },
      );
      setNewKey(created);
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "API key issued", detail: "Copy the secret once." });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "API key not created",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function revokeApiKey(id: string) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      await request(
        `/admin/tenants/${encodeURIComponent(activeTenantId)}/api-keys/${encodeURIComponent(id)}/revoke`,
        { method: "POST", body: "{}" },
      );
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "Key revoked" });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Key not revoked",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function createUpstream(input: {
    name: string;
    baseUrl: string;
    healthCheckPath: string;
    weight: number;
    timeoutMs: number;
  }) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      await request(`/admin/tenants/${encodeURIComponent(activeTenantId)}/upstreams`, {
        method: "POST",
        body: JSON.stringify(input),
      });
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "Upstream registered", detail: input.name });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Upstream not registered",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function updateUpstream(
    upstreamId: string,
    patch: Partial<Pick<Upstream, "name" | "baseUrl" | "healthCheckPath" | "weight" | "timeoutMs">>,
  ) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      await request(
        `/admin/tenants/${encodeURIComponent(activeTenantId)}/upstreams/${encodeURIComponent(upstreamId)}`,
        { method: "PATCH", body: JSON.stringify(patch) },
      );
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "Upstream updated" });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Upstream not updated",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function deleteUpstream(upstreamId: string) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      await request(
        `/admin/tenants/${encodeURIComponent(activeTenantId)}/upstreams/${encodeURIComponent(upstreamId)}`,
        { method: "DELETE" },
      );
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "Upstream deleted" });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Upstream not deleted",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function createRoute(input: Record<string, unknown>) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      await request(`/admin/tenants/${encodeURIComponent(activeTenantId)}/routes`, {
        method: "POST",
        body: JSON.stringify(input),
      });
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "Route published" });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Route not published",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function updateRoute(routeId: string, patch: Record<string, unknown>) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      await request(
        `/admin/tenants/${encodeURIComponent(activeTenantId)}/routes/${encodeURIComponent(routeId)}`,
        { method: "PATCH", body: JSON.stringify(patch) },
      );
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "Route updated" });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Route not updated",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function deleteRoute(routeId: string) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      await request(
        `/admin/tenants/${encodeURIComponent(activeTenantId)}/routes/${encodeURIComponent(routeId)}`,
        { method: "DELETE" },
      );
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "Route deleted" });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Route not deleted",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function purgeRouteCache(routeId: string) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      const result = await request<{ purged: number }>(
        `/admin/tenants/${encodeURIComponent(activeTenantId)}/routes/${encodeURIComponent(routeId)}/cache/purge`,
        { method: "POST", body: "{}" },
      );
      setNotice({
        tone: "good",
        title: "Cache purged",
        detail: `${result.purged} cached entr${result.purged === 1 ? "y" : "ies"} removed.`,
      });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Cache purge failed",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function switchBlueGreen(routeId: string, activeUpstreamId: string) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      await request(
        `/admin/tenants/${encodeURIComponent(activeTenantId)}/routes/${encodeURIComponent(routeId)}/blue-green`,
        { method: "PUT", body: JSON.stringify({ activeUpstreamId }) },
      );
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "Active deployment switched" });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Deployment switch failed",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function saveRateLimit(input: { requests: number; windowSec: number }) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      await request(`/admin/tenants/${encodeURIComponent(activeTenantId)}/rate-limit`, {
        method: "PUT",
        body: JSON.stringify(input),
      });
      await loadTenant(activeTenantId);
      setNotice({
        tone: "good",
        title: "Rate limit saved",
        detail: `${input.requests} req / ${input.windowSec}s`,
      });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Rate limit not saved",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function testTenantKey(secret: string) {
    setBusy(true);
    try {
      const response = await fetch(gatewayApiUrl("/api", "/tenant/me"), {
        headers: { "x-api-key": secret },
      });
      const result = (await response.json()) as ApiEnvelope<{ tenantSlug: string }>;
      if (!response.ok || !result.success) throw apiError(result, response.status);
      setNotice({ tone: "good", title: "Key valid", detail: `Tenant: ${result.data.tenantSlug}` });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Key invalid",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  const tenantName =
    selectedTenant?.name ?? (page === "audit" || page === "rabbitmq" ? "Global" : "None selected");
  const activeKeyCount = keys.filter((key) => !key.revokedAt).length;

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""}`}>
        <div className="brand">
          <BrandMark />
          <div className="brand-copy">
            <strong>Nexus Gateway</strong>
            <span>{consumerProfile ? "tenant portal" : "control plane"}</span>
          </div>
          <button
            className="icon-button mobile-close"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
          >
            <X size={16} />
          </button>
        </div>

        <nav className="primary-nav" aria-label="Main navigation">
          {navGroups.map((group) => (
            <div className="nav-group" key={group.label}>
              <div className="nav-group-label">{group.label}</div>
              {group.items.map(({ id, label, icon: Icon }) => (
                <button
                  className={`nav-link ${page === id ? "nav-link-active" : ""}`}
                  key={id}
                  disabled={Boolean(consumerProfile)}
                  onClick={() => {
                    setPage(id);
                    setMobileNavOpen(false);
                  }}
                >
                  <Icon size={15} strokeWidth={1.75} />
                  <span>{label}</span>
                  {id === "keys" && activeTenantId && activeKeyCount > 0 && !consumerProfile && (
                    <span className="nav-count">{activeKeyCount}</span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className={`connection-card ${connected || consumerProfile ? "connection-card-live" : ""}`}>
            <span className="connection-led" />
            <div>
              <strong>
                {consumerProfile
                  ? consumerProfile.tenantSlug
                  : connected
                    ? adminActor || "Connected"
                    : "Signed out"}
              </strong>
              <span>{gatewayEndpoint}</span>
            </div>
          </div>
          <div className="sidebar-footer">
            <span>nexus-gateway</span>
            <span>v1.0</span>
          </div>
        </div>
      </aside>

      {mobileNavOpen && (
        <button
          className="mobile-backdrop"
          aria-label="Close navigation"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      <div className="main-column">
        <header className="topbar">
          <div className="topbar-left">
            <button
              className="icon-button mobile-menu"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation"
            >
              <Menu size={17} />
            </button>
            <div className="breadcrumbs">
              <span>nexus</span>
              <span className="breadcrumb-separator">/</span>
              <strong>{consumerProfile ? "Tenant portal" : copy.title}</strong>
            </div>
          </div>
          <div className="topbar-actions">
            {connected && (
              <>
                <span className={`role-chip role-chip-${adminRole}`}>{adminRole}</span>
                <label className="tenant-switcher">
                  <Users size={14} />
                  <select
                    aria-label="Selected tenant"
                    value={activeTenantId}
                    onChange={(event) => chooseTenant(event.target.value)}
                  >
                    <option value="">No tenant</option>
                    {tenantList.map((item) => (
                      <option value={item.id} key={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
            <span className={`system-pill ${connected || consumerProfile ? "system-pill-live" : ""}`}>
              <span className="system-dot" />
              {connected || consumerProfile ? "online" : "offline"}
            </span>
            <button
              className="icon-button"
              onClick={() => setTheme((current) => (current === "dark" ? "light" : "dark"))}
              aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
              title={`Switch to ${theme === "dark" ? "light" : "dark"} theme`}
            >
              {theme === "dark" ? <Sun size={15} /> : <Moon size={15} />}
            </button>
            {connected && (
              <>
                <button
                  className="icon-button"
                  onClick={() => void refresh()}
                  disabled={busy}
                  aria-label="Refresh dashboard"
                  title="Refresh"
                >
                  <RefreshCw size={15} className={busy ? "spin" : ""} />
                </button>
                <button
                  className="icon-button"
                  onClick={() => void disconnect()}
                  aria-label="Sign out"
                  title="Sign out"
                >
                  <LogOut size={15} />
                </button>
              </>
            )}
          </div>
        </header>

        <main className="content">
          {notice && (
            <div className={`notice notice-${notice.tone}`} role="status">
              <span className="notice-icon">
                {notice.tone === "good" ? (
                  <Check size={14} />
                ) : notice.tone === "bad" ? (
                  <AlertTriangle size={14} />
                ) : (
                  <CircleHelp size={14} />
                )}
              </span>
              <span className="notice-copy">
                <strong>{notice.title}</strong>
                {notice.detail && <span>{notice.detail}</span>}
              </span>
              <button
                className="icon-button notice-dismiss"
                aria-label="Dismiss message"
                onClick={() => setNotice(null)}
              >
                <X size={14} />
              </button>
            </div>
          )}

          {checkingSession ? (
            <div className="audit-loading" role="status">
              <LoaderCircle size={16} className="spin" /> Checking session…
            </div>
          ) : consumerProfile ? (
            <ConsumerPortal
              apiKey={consumerKey}
              profile={consumerProfile}
              onApiKeyRotated={(secret, nextProfile) => {
                setConsumerKey(secret);
                setConsumerProfile(nextProfile);
              }}
              onDisconnect={() => void disconnect()}
            />
          ) : (
            <>
              <div className="page-heading">
                <div>
                  <h1>{copy.title}</h1>
                  <p>{copy.description}</p>
                </div>
                {connected && (
                  <div className="tenant-context">
                    <span className="tenant-context-label">Scope</span>
                    <strong>{tenantName}</strong>
                  </div>
                )}
              </div>

              {connected && adminRole === "viewer" && (
                <div className="readonly-banner" role="status">
                  <Shield size={14} /> Read-only <strong>viewer</strong> session — mutations are disabled.
                </div>
              )}

              {!connected ? (
                <ConnectionPanel
                  authMode={authMode}
                  setAuthMode={setAuthMode}
                  keyInput={keyInput}
                  setKeyInput={setKeyInput}
                  onConnect={authMode === "admin" ? connectAdmin : connectConsumer}
                  connecting={connecting}
                />
              ) : (
                <>
                  {page === "overview" && (
                    <OverviewPage
                      metrics={metrics}
                      readiness={readiness}
                      tenant={selectedTenant}
                      analytics={analytics}
                      logs={logs}
                      upstreams={upstreams}
                      routes={routes}
                      onNavigate={setPage}
                      onConnectTenant={() => setPage("tenants")}
                    />
                  )}
                  {page === "tenants" && (
                    <TenantsPage
                      tenants={tenantList}
                      activeTenantId={activeTenantId}
                      canAdmin={canAdmin}
                      busy={busy}
                      onCreate={createTenant}
                      onSelect={chooseTenant}
                    />
                  )}
                  {page === "keys" && (
                    <KeysPage
                      tenant={selectedTenant}
                      keys={keys}
                      canAdmin={canAdmin}
                      busy={busy}
                      newKey={newKey}
                      onCreate={createApiKey}
                      onRevoke={revokeApiKey}
                      onTest={testTenantKey}
                      onDismissSecret={() => setNewKey(null)}
                      onGoTenants={() => setPage("tenants")}
                    />
                  )}
                  {page === "routing" && (
                    <RoutingPage
                      tenant={selectedTenant}
                      upstreams={upstreams}
                      routes={routes}
                      canConfigure={canConfigure}
                      busy={busy}
                      onCreateUpstream={createUpstream}
                      onUpdateUpstream={updateUpstream}
                      onDeleteUpstream={deleteUpstream}
                      onCreateRoute={createRoute}
                      onUpdateRoute={updateRoute}
                      onDeleteRoute={deleteRoute}
                      onPurgeCache={purgeRouteCache}
                      onSwitchBlueGreen={switchBlueGreen}
                      onGoTenants={() => setPage("tenants")}
                    />
                  )}
                  {page === "analytics" && (
                    <AnalyticsPage
                      tenant={selectedTenant}
                      analytics={analytics}
                      range={analyticsRange}
                      onChangeRange={(nextRange) => {
                        setAnalyticsRange(nextRange);
                        if (activeTenantId) void loadAnalytics(activeTenantId, nextRange);
                      }}
                      logs={logs}
                      metrics={metrics}
                      onGoTenants={() => setPage("tenants")}
                    />
                  )}
                  {page === "logs" && (
                    <GatewayLogsPage
                      tenant={selectedTenant}
                      logs={logs}
                      loading={logsLoading}
                      error={logsError}
                      onRefresh={() => void loadRequestLogs()}
                      onGoTenants={() => setPage("tenants")}
                    />
                  )}
                  {page === "guardrails" && (
                    <GuardrailsPage
                      tenant={selectedTenant}
                      policy={rateLimit}
                      upstreams={upstreams}
                      metrics={metrics}
                      canConfigure={canConfigure}
                      busy={busy}
                      onSave={saveRateLimit}
                      onGoTenants={() => setPage("tenants")}
                    />
                  )}
                  {page === "rabbitmq" && (
                    <RabbitMQPage
                      status={rabbitMQ}
                      loading={rabbitLoading}
                      error={rabbitError}
                      onRefresh={() => void loadRabbitMQ()}
                    />
                  )}
                  {page === "audit" && (
                    <AuditPage
                      logs={auditLogs}
                      nextCursor={auditNextCursor}
                      loading={auditLoading}
                      error={auditError}
                      onRefresh={() => void loadAuditLogs()}
                      onLoadMore={() => {
                        if (auditNextCursor) void loadAuditLogs(auditNextCursor);
                      }}
                    />
                  )}
                </>
              )}
            </>
          )}

          <footer className="content-footer">
            <span>Nexus Gateway control plane</span>
            <span>Admin sessions use HttpOnly signed cookies</span>
          </footer>
        </main>
      </div>

      {busy && (
        <div className="busy-indicator" aria-live="polite">
          <LoaderCircle size={13} className="spin" /> Updating gateway
        </div>
      )}
    </div>
  );
}

function ConnectionPanel({
  authMode,
  setAuthMode,
  keyInput,
  setKeyInput,
  onConnect,
  connecting,
}: {
  authMode: "admin" | "consumer";
  setAuthMode: (mode: "admin" | "consumer") => void;
  keyInput: string;
  setKeyInput: (value: string) => void;
  onConnect: (event: FormEvent<HTMLFormElement>) => void;
  connecting: boolean;
}) {
  return (
    <section className="connect-layout">
      <div className="connect-card">
        <div className="mode-tabs" role="tablist" aria-label="Sign in mode">
          <button
            type="button"
            className={`mode-tab ${authMode === "admin" ? "mode-tab-active" : ""}`}
            onClick={() => setAuthMode("admin")}
          >
            Administrator
          </button>
          <button
            type="button"
            className={`mode-tab ${authMode === "consumer" ? "mode-tab-active" : ""}`}
            onClick={() => setAuthMode("consumer")}
          >
            API consumer
          </button>
        </div>
        <h2>{authMode === "admin" ? "Sign in to control plane" : "Open tenant self-service portal"}</h2>
        <p>
          {authMode === "admin"
            ? "Uses a signed HttpOnly session cookie so reloading keeps you signed in without exposing credentials to JavaScript."
            : "Sign in with your tenant API key to inspect your routes, traffic trends, logs, and rotate your key."}
        </p>
        <form onSubmit={onConnect} className="connect-form">
          <label htmlFor="admin-key">{authMode === "admin" ? "x-admin-key" : "x-api-key"}</label>
          <div className="input-with-icon">
            <KeyRound size={15} />
            <input
              id="admin-key"
              type="password"
              autoComplete="off"
              placeholder={
                authMode === "admin"
                  ? "ADMIN_API_KEY or ADMIN_CREDENTIALS key"
                  : "ngw_live_..."
              }
              value={keyInput}
              onChange={(event) => setKeyInput(event.target.value)}
              required
            />
          </div>
          <button className="button button-primary button-wide" type="submit" disabled={connecting}>
            {connecting ? (
              <>
                <LoaderCircle size={15} className="spin" /> Authenticating…
              </>
            ) : (
              <>
                {authMode === "admin" ? "Open control plane" : "Open tenant portal"}
                <ArrowUpRight size={15} />
              </>
            )}
          </button>
        </form>
        <div className="connect-footnote">
          <ShieldCheck size={14} /> Proxied directly to the configured gateway origin.
        </div>
      </div>

      <div className="connect-aside">
        <div>
          <div className="connect-spec-title">Runtime specification</div>
          <div className="connect-spec-list">
            <div className="connect-spec-row">
              <span>Admin auth</span>
              <code>HttpOnly cookie · RBAC</code>
            </div>
            <div className="connect-spec-row">
              <span>Tenant auth</span>
              <code>API key · JWT/OIDC · HMAC</code>
            </div>
            <div className="connect-spec-row">
              <span>Traffic strategies</span>
              <code>RR · WRR · LC · Canary · B/G</code>
            </div>
            <div className="connect-spec-row">
              <span>Route matching</span>
              <code>Exact & wildcard (/*)</code>
            </div>
            <div className="connect-spec-row">
              <span>Telemetry</span>
              <code>OTel · Prometheus · Grafana</code>
            </div>
          </div>
        </div>
        <div className="connect-aside-meta">
          <span>endpoint</span>
          <code>{gatewayEndpoint}</code>
        </div>
      </div>
    </section>
  );
}

function TelemetryStrip({
  items,
}: {
  items: {
    label: string;
    value: string;
    unit?: string;
    detail: string;
    tone?: "default" | "good" | "warn" | "bad";
  }[];
}) {
  return (
    <section className="telemetry-strip" aria-label="Key metrics">
      {items.map((item) => (
        <div className="telemetry-cell" key={item.label}>
          <span className="telemetry-label">{item.label}</span>
          <div className="telemetry-value-row">
            <span
              className={`telemetry-value ${item.tone && item.tone !== "default" ? `telemetry-value-${item.tone}` : ""}`}
            >
              {item.value}
            </span>
            {item.unit && <span className="telemetry-unit">{item.unit}</span>}
          </div>
          <span className="telemetry-detail">{item.detail}</span>
        </div>
      ))}
    </section>
  );
}

function Panel({
  title,
  subtitle,
  action,
  flush = false,
  footnote,
  children,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  flush?: boolean;
  footnote?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <h2>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {action}
      </div>
      <div className={flush ? "panel-body-flush" : "panel-body"}>{children}</div>
      {footnote && <div className="panel-footnote">{footnote}</div>}
    </section>
  );
}

function OverviewPage({
  metrics,
  readiness,
  tenant,
  analytics,
  logs,
  upstreams,
  routes,
  onNavigate,
  onConnectTenant,
}: {
  metrics: Metrics | null;
  readiness: Readiness | null;
  tenant: Tenant | undefined;
  analytics: Analytics | null;
  logs: RequestLog[];
  upstreams: Upstream[];
  routes: GatewayRoute[];
  onNavigate: (page: Page) => void;
  onConnectTenant: () => void;
}) {
  const successRate = metrics?.total ? Math.round((metrics.successful / metrics.total) * 100) : 100;
  const byRoute = Object.entries(metrics?.byRoute ?? {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);
  const maxRouteCount = Math.max(1, ...byRoute.map(([, count]) => count));
  const recentLogs = logs.slice(0, 6);
  const dependencies = [
    { label: "PostgreSQL", value: readiness?.database ?? "unknown" },
    { label: "Redis", value: readiness?.redis ?? "unknown" },
    { label: "RabbitMQ", value: readiness?.rabbitmq ?? "unknown" },
  ];

  return (
    <>
      <TelemetryStrip
        items={[
          {
            label: "Requests handled",
            value: compactNumber(metrics?.total ?? 0),
            detail: "Current process lifetime",
          },
          {
            label: "Success rate",
            value: String(successRate),
            unit: "%",
            detail: `${compactNumber(metrics?.successful ?? 0)} ok · ${compactNumber(metrics?.failed ?? 0)} failed`,
            tone: successRate >= 98 ? "good" : successRate >= 90 ? "warn" : "bad",
          },
          {
            label: "P95 latency",
            value: (metrics?.p95LatencyMs ?? 0).toFixed(0),
            unit: "ms",
            detail: `Mean ${(metrics?.averageLatencyMs ?? 0).toFixed(1)} ms`,
          },
          {
            label: "Upstream errors",
            value: compactNumber(metrics?.upstreamFailures ?? 0),
            detail: `${metrics?.rateLimitRejections ?? 0} rate-limited (429)`,
            tone: (metrics?.upstreamFailures ?? 0) > 0 ? "warn" : "default",
          },
        ]}
      />

      <div className="overview-grid">
        <Panel
          title="Traffic by route"
          subtitle="Top active endpoints in current process"
          flush
          footnote={
            <>
              <span className="live-indicator" /> Polling /metrics every 10s
            </>
          }
        >
          {byRoute.length ? (
            <div className="route-bars">
              {byRoute.map(([path, count], index) => (
                <div className="route-bar-row" key={path}>
                  <div className="route-bar-label">
                    <span className="route-bar-index">{String(index + 1).padStart(2, "0")}</span>
                    <code>{path}</code>
                    <strong>{compactNumber(count)}</strong>
                  </div>
                  <div className="bar-track">
                    <span style={{ width: `${Math.max(3, (count / maxRouteCount) * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              icon={Activity}
              title="No traffic recorded"
              detail="Send an authenticated request through a published route to populate live counters."
            />
          )}
        </Panel>

        <Panel title="Dependency readiness" subtitle="Live probes from /ready" flush>
          <div className="dependency-list">
            {dependencies.map(({ label, value }) => (
              <div className="dependency-row" key={label}>
                <span className="dependency-name">{label}</span>
                <StatusBadge
                  label={value === "ready" ? "Ready" : value === "unknown" ? "Unknown" : "Down"}
                  tone={value === "ready" ? "good" : value === "unknown" ? "neutral" : "bad"}
                />
              </div>
            ))}
          </div>
          <div className="health-summary">
            <div>
              <span>Active routes</span>
              <strong>{routes.filter((route) => route.active).length}</strong>
            </div>
            <div>
              <span>Healthy upstreams</span>
              <strong>
                {
                  upstreams.filter((upstream) => upstream.healthy && upstream.acceptingRequests)
                    .length
                }
                <small> / {upstreams.length}</small>
              </strong>
            </div>
          </div>
          <div className="health-action">
            <button className="text-button" onClick={() => onNavigate("guardrails")}>
              Inspect circuit breakers <ArrowUpRight size={13} />
            </button>
          </div>
        </Panel>
      </div>

      <div className="overview-grid">
        <Panel
          title="Recent requests"
          subtitle={tenant ? `${tenant.name} · persisted logs` : "Select a tenant to inspect logs"}
          flush
          action={
            <button className="text-button" onClick={() => onNavigate("logs")}>
              All logs <ArrowUpRight size={13} />
            </button>
          }
        >
          {!tenant ? (
            <EmptyState
              icon={Users}
              title="No tenant selected"
              detail="Select a tenant in the header bar or create one to inspect request logs."
              action={
                <button className="button button-small button-outline" onClick={onConnectTenant}>
                  Manage tenants
                </button>
              }
            />
          ) : recentLogs.length ? (
            <RequestTable logs={recentLogs} />
          ) : (
            <EmptyState
              icon={Clock3}
              title="No persisted requests"
              detail="Traffic appears here after the background worker processes outbox events."
            />
          )}
        </Panel>

        <Panel
          title="Tenant outcome ratio"
          subtitle={tenant ? tenant.slug : "No tenant selected"}
          flush
        >
          {tenant ? (
            <div className="snapshot-content">
              <div className="snapshot-total">
                <strong>{compactNumber(analytics?.total ?? 0)}</strong>
                <span>total persisted requests</span>
              </div>
              <div className="snapshot-progress">
                <span
                  style={{
                    width: `${analytics?.total ? (analytics.successful / analytics.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <div className="snapshot-breakdown">
                <span>
                  <i className="legend-dot legend-success" /> 2xx/3xx{" "}
                  <strong>{analytics?.successful ?? 0}</strong>
                </span>
                <span>
                  <i className="legend-dot legend-error" /> 4xx/5xx{" "}
                  <strong>{analytics?.failed ?? 0}</strong>
                </span>
              </div>
              <div className="snapshot-meta">
                <span>Status</span>
                <StatusBadge
                  label={tenant.active ? "Active" : "Paused"}
                  tone={tenant.active ? "good" : "warning"}
                />
              </div>
            </div>
          ) : (
            <EmptyState
              icon={Users}
              title="No tenant selected"
              detail="Select a tenant to view persisted traffic ratios."
              action={
                <button className="button button-small button-outline" onClick={onConnectTenant}>
                  Select tenant
                </button>
              }
            />
          )}
        </Panel>
      </div>
    </>
  );
}

function TenantsPage({
  tenants,
  activeTenantId,
  canAdmin,
  busy,
  onCreate,
  onSelect,
}: {
  tenants: Tenant[];
  activeTenantId: string;
  canAdmin: boolean;
  busy: boolean;
  onCreate: (name: string, slug: string) => Promise<void>;
  onSelect: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");

  function submitCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void onCreate(name.trim(), slug.trim().toLowerCase());
    setName("");
    setSlug("");
  }

  return (
    <>
      <div className="content-grid content-grid-aside">
        <Panel title="Create tenant" subtitle="Provision an isolated workspace for API keys and routes.">
          <form className="form-stack" onSubmit={submitCreate}>
            <div className="form-row">
              <Field label="Display name">
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Northstar Labs"
                  maxLength={200}
                  disabled={!canAdmin}
                  required
                />
              </Field>
              <Field label="Slug" hint="Lowercase letters, digits, hyphens.">
                <input
                  value={slug}
                  onChange={(event) =>
                    setSlug(event.target.value.replace(/[^a-zA-Z0-9-]/g, "").toLowerCase())
                  }
                  placeholder="northstar-labs"
                  pattern="[a-z0-9-]+"
                  disabled={!canAdmin}
                  required
                />
              </Field>
            </div>
            <button className="button button-primary" type="submit" disabled={busy || !canAdmin}>
              <Plus size={14} /> Create tenant
            </button>
          </form>
        </Panel>
        <Panel title="Directory count" subtitle="Loaded from PostgreSQL">
          <div className="directory-count">
            <strong>{tenants.length}</strong>
            <span>tenant{tenants.length === 1 ? "" : "s"}</span>
          </div>
          <div className="inline-note">
            <Shield size={14} /> Selecting a tenant scopes API keys, routes, upstreams, logs, and
            rate limits.
          </div>
        </Panel>
      </div>

      <Panel title="Tenants" subtitle={`${tenants.length} configured`} flush>
        {tenants.length ? (
          <div className="tenant-list">
            {tenants.map((item) => (
              <button
                className={`tenant-row ${item.id === activeTenantId ? "tenant-row-active" : ""}`}
                key={item.id}
                onClick={() => onSelect(item.id)}
              >
                <div className="tenant-avatar">{initials(item.name)}</div>
                <div className="tenant-row-main">
                  <strong>{item.name}</strong>
                  <span>
                    {item.slug} · {item.id}
                  </span>
                </div>
                <StatusBadge
                  label={item.active ? "Active" : "Paused"}
                  tone={item.active ? "good" : "warning"}
                />
                <span className="tenant-created">{dateLabel(item.createdAt)}</span>
                <ArrowUpRight size={14} className="tenant-open-icon" />
              </button>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={Users}
            title="No tenants yet"
            detail="Create a tenant above to start issuing API keys and publishing routes."
          />
        )}
      </Panel>
    </>
  );
}

function KeysPage({
  tenant,
  keys,
  canAdmin,
  busy,
  newKey,
  onCreate,
  onRevoke,
  onTest,
  onDismissSecret,
  onGoTenants,
}: {
  tenant: Tenant | undefined;
  keys: ApiKeyRecord[];
  canAdmin: boolean;
  busy: boolean;
  newKey: NewApiKey | null;
  onCreate: (name: string, expiresAt?: string) => Promise<void>;
  onRevoke: (id: string) => Promise<void>;
  onTest: (secret: string) => Promise<void>;
  onDismissSecret: () => void;
  onGoTenants: () => void;
}) {
  const [name, setName] = useState("");
  const [expiryPreset, setExpiryPreset] = useState<"never" | "7d" | "30d" | "90d" | "custom">("never");
  const [customExpiry, setCustomExpiry] = useState("");
  const [testSecret, setTestSecret] = useState("");
  const activeKeys = keys.filter((key) => !key.revokedAt);

  if (!tenant) return <TenantRequired feature="API key management" onGoTenants={onGoTenants} />;

  function computeExpiresAt(): string | undefined {
    const now = Date.now();
    if (expiryPreset === "7d") return new Date(now + 7 * 86_400_000).toISOString();
    if (expiryPreset === "30d") return new Date(now + 30 * 86_400_000).toISOString();
    if (expiryPreset === "90d") return new Date(now + 90 * 86_400_000).toISOString();
    if (expiryPreset === "custom" && customExpiry) return new Date(customExpiry).toISOString();
    return undefined;
  }

  return (
    <>
      <div className="content-grid content-grid-aside">
        <Panel title="Issue API key" subtitle={`Scoped to ${tenant.name}`}>
          <form
            className="form-stack"
            onSubmit={(event) => {
              event.preventDefault();
              void onCreate(name.trim(), computeExpiresAt());
              setName("");
              setExpiryPreset("never");
              setCustomExpiry("");
            }}
          >
            <div className="form-row">
              <Field label="Label" hint="Service or environment identifier.">
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="production-api"
                  maxLength={200}
                  disabled={!canAdmin}
                />
              </Field>
              <Field label="Expiration">
                <select
                  value={expiryPreset}
                  disabled={!canAdmin}
                  onChange={(event) =>
                    setExpiryPreset(event.target.value as typeof expiryPreset)
                  }
                >
                  <option value="never">Never expires</option>
                  <option value="7d">7 days</option>
                  <option value="30d">30 days</option>
                  <option value="90d">90 days</option>
                  <option value="custom">Custom date</option>
                </select>
              </Field>
            </div>
            {expiryPreset === "custom" && (
              <Field label="Expiry date & time">
                <input
                  type="datetime-local"
                  value={customExpiry}
                  onChange={(event) => setCustomExpiry(event.target.value)}
                  required
                />
              </Field>
            )}
            <button className="button button-primary" type="submit" disabled={busy || !canAdmin}>
              <Plus size={14} /> Issue key
            </button>
          </form>
          <div className="inline-note">
            <LockKeyhole size={14} /> Only the HMAC hash is stored. Copy the secret immediately after
            creation.
          </div>
        </Panel>
        <Panel title="Verify key" subtitle="Calls GET /tenant/me">
          <form
            className="form-stack"
            onSubmit={(event) => {
              event.preventDefault();
              void onTest(testSecret.trim());
            }}
          >
            <Field label="Secret">
              <input
                type="password"
                autoComplete="off"
                value={testSecret}
                onChange={(event) => setTestSecret(event.target.value)}
                placeholder="ngw_live_..."
                required
              />
            </Field>
            <button className="button button-outline" type="submit" disabled={busy}>
              <ShieldCheck size={14} /> Check credential
            </button>
          </form>
        </Panel>
      </div>

      <Panel
        title="Credentials"
        subtitle={`${activeKeys.length} active · ${keys.length - activeKeys.length} revoked`}
        flush
      >
        {keys.length ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Prefix</th>
                  <th>Expires</th>
                  <th>Last used</th>
                  <th>Status</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {keys.map((key) => (
                  <tr key={key.id}>
                    <td>
                      <div className="table-primary">{key.name || "Unnamed key"}</div>
                      <div className="table-secondary">{key.id}</div>
                    </td>
                    <td>
                      <code className="key-prefix">{key.prefix}••••••</code>
                    </td>
                    <td className="mono">{dateLabel(key.expiresAt)}</td>
                    <td className="mono">{dateLabel(key.lastUsedAt)}</td>
                    <td>
                      <StatusBadge
                        label={
                          key.revokedAt
                            ? "Revoked"
                            : key.expiresAt && new Date(key.expiresAt) < new Date()
                              ? "Expired"
                              : "Active"
                        }
                        tone={key.revokedAt ? "bad" : "good"}
                      />
                    </td>
                    <td className="table-action">
                      {!key.revokedAt && canAdmin && (
                        <button
                          className="button button-quiet-danger"
                          disabled={busy}
                          onClick={() => void onRevoke(key.id)}
                        >
                          Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={KeyRound}
            title="No API keys issued"
            detail="Issue a credential to authenticate requests for this tenant."
          />
        )}
      </Panel>

      {newKey && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) onDismissSecret();
          }}
        >
          <section
            className="secret-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="secret-title"
          >
            <button
              className="icon-button modal-close"
              onClick={onDismissSecret}
              aria-label="Close"
            >
              <X size={15} />
            </button>
            <h2 id="secret-title">Save this API key</h2>
            <p>Only a keyed hash is stored in PostgreSQL. This secret will not be shown again.</p>
            <div className="secret-value">
              <code>{newKey.secret}</code>
              <CopyButton value={newKey.secret} />
            </div>
            <div className="modal-warning">
              <AlertTriangle size={14} /> Store in a secret manager. Never commit to git.
            </div>
            <button className="button button-primary button-wide" onClick={onDismissSecret}>
              Done
            </button>
          </section>
        </div>
      )}
    </>
  );
}

function RoutingPage({
  tenant,
  upstreams,
  routes,
  canConfigure,
  busy,
  onCreateUpstream,
  onUpdateUpstream,
  onDeleteUpstream,
  onCreateRoute,
  onUpdateRoute,
  onDeleteRoute,
  onPurgeCache,
  onSwitchBlueGreen,
  onGoTenants,
}: {
  tenant: Tenant | undefined;
  upstreams: Upstream[];
  routes: GatewayRoute[];
  canConfigure: boolean;
  busy: boolean;
  onCreateUpstream: (input: {
    name: string;
    baseUrl: string;
    healthCheckPath: string;
    weight: number;
    timeoutMs: number;
  }) => Promise<void>;
  onUpdateUpstream: (
    upstreamId: string,
    patch: Partial<Pick<Upstream, "name" | "baseUrl" | "healthCheckPath" | "weight" | "timeoutMs">>,
  ) => Promise<void>;
  onDeleteUpstream: (upstreamId: string) => Promise<void>;
  onCreateRoute: (input: Record<string, unknown>) => Promise<void>;
  onUpdateRoute: (routeId: string, patch: Record<string, unknown>) => Promise<void>;
  onDeleteRoute: (routeId: string) => Promise<void>;
  onPurgeCache: (routeId: string) => Promise<void>;
  onSwitchBlueGreen: (routeId: string, activeUpstreamId: string) => Promise<void>;
  onGoTenants: () => void;
}) {
  const [upstreamName, setUpstreamName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [healthCheckPath, setHealthCheckPath] = useState("/health");
  const [weight, setWeight] = useState("1");
  const [timeoutMs, setTimeoutMs] = useState("10000");

  const [routeName, setRouteName] = useState("");
  const [publicPath, setPublicPath] = useState("");
  const [methods, setMethods] = useState<string[]>(["GET"]);
  const [upstreamIds, setUpstreamIds] = useState<string[]>([]);
  const [balancingStrategy, setBalancingStrategy] = useState("ROUND_ROBIN");
  const [retryCount, setRetryCount] = useState("0");
  const [requireRequestSignature, setRequireRequestSignature] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [cacheTtlSeconds, setCacheTtlSeconds] = useState("0");
  const [allowedIps, setAllowedIps] = useState("");
  const [deniedIps, setDeniedIps] = useState("");
  const [removeHeaders, setRemoveHeaders] = useState("");
  const [removeFields, setRemoveFields] = useState("");
  const [renameFields, setRenameFields] = useState("");

  const [activeUpstreamSelections, setActiveUpstreamSelections] = useState<Record<string, string>>(
    {},
  );
  const [curlRoute, setCurlRoute] = useState<GatewayRoute | null>(null);
  const [editingRoute, setEditingRoute] = useState<GatewayRoute | null>(null);
  const [editingUpstream, setEditingUpstream] = useState<Upstream | null>(null);

  if (!tenant) return <TenantRequired feature="Routing configuration" onGoTenants={onGoTenants} />;

  function submitUpstream(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void onCreateUpstream({
      name: upstreamName.trim(),
      baseUrl: baseUrl.trim(),
      healthCheckPath: healthCheckPath.trim(),
      weight: Number(weight),
      timeoutMs: Number(timeoutMs),
    });
    setUpstreamName("");
    setBaseUrl("");
    setHealthCheckPath("/health");
    setWeight("1");
    setTimeoutMs("10000");
  }

  function submitRoute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const hdrs = parseCsvList(removeHeaders);
    const flds = parseCsvList(removeFields);
    const renames = parseRenameMap(renameFields);
    const hasTransform = hdrs.length || flds.length || Object.keys(renames).length;
    void onCreateRoute({
      name: routeName.trim(),
      publicPath: publicPath.startsWith("/") ? publicPath.trim() : `/${publicPath.trim()}`,
      methods,
      upstreamIds,
      balancingStrategy,
      retryCount: Number(retryCount),
      requireRequestSignature,
      cacheTtlSeconds: Number(cacheTtlSeconds) || 0,
      allowedIps: parseCsvList(allowedIps),
      deniedIps: parseCsvList(deniedIps),
      ...(hasTransform
        ? {
            responseTransform: {
              removeHeaders: hdrs,
              removeFields: flds,
              renameFields: renames,
            },
          }
        : {}),
    });
    setRouteName("");
    setPublicPath("");
    setMethods(["GET"]);
    setUpstreamIds([]);
    setBalancingStrategy("ROUND_ROBIN");
    setRetryCount("0");
    setRequireRequestSignature(false);
    setCacheTtlSeconds("0");
    setAllowedIps("");
    setDeniedIps("");
    setRemoveHeaders("");
    setRemoveFields("");
    setRenameFields("");
  }

  function toggleMethod(method: string) {
    setMethods((current) =>
      current.includes(method) ? current.filter((value) => value !== method) : [...current, method],
    );
  }

  return (
    <>
      <div className="content-grid content-grid-equal">
        <Panel title="Register upstream" subtitle="Add a backend service target.">
          <form className="form-stack" onSubmit={submitUpstream}>
            <Field label="Service name">
              <input
                value={upstreamName}
                onChange={(event) => setUpstreamName(event.target.value)}
                placeholder="catalog-api"
                disabled={!canConfigure}
                required
              />
            </Field>
            <Field label="Base URL" hint="Must be reachable from the gateway container.">
              <input
                type="url"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder="http://host.docker.internal:3457"
                disabled={!canConfigure}
                required
              />
            </Field>
            <Field label="Health check path" hint="2xx GET keeps target eligible.">
              <input
                value={healthCheckPath}
                onChange={(event) => setHealthCheckPath(event.target.value)}
                placeholder="/health"
                pattern="\/[A-Za-z0-9._~\/-]*"
                disabled={!canConfigure}
                required
              />
            </Field>
            <div className="form-row">
              <Field label="Weight (1–100)">
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={weight}
                  onChange={(event) => setWeight(event.target.value)}
                  disabled={!canConfigure}
                  required
                />
              </Field>
              <Field label="Timeout (ms)">
                <input
                  type="number"
                  min="1"
                  max="120000"
                  value={timeoutMs}
                  onChange={(event) => setTimeoutMs(event.target.value)}
                  disabled={!canConfigure}
                  required
                />
              </Field>
            </div>
            <button className="button button-primary" type="submit" disabled={busy || !canConfigure}>
              <Plus size={14} /> Add upstream
            </button>
          </form>
        </Panel>

        <Panel title="Publish route" subtitle="Supports exact paths or trailing wildcards (/v1/*).">
          <form className="form-stack" onSubmit={submitRoute}>
            <div className="form-row">
              <Field label="Route name">
                <input
                  value={routeName}
                  onChange={(event) => setRouteName(event.target.value)}
                  placeholder="Catalog API"
                  disabled={!canConfigure}
                  required
                />
              </Field>
              <Field label="Public path" hint="Exact or prefix wildcard (e.g. /v1/users/*).">
                <input
                  value={publicPath}
                  onChange={(event) => setPublicPath(event.target.value)}
                  placeholder="/catalog"
                  disabled={!canConfigure}
                  required
                />
              </Field>
            </div>
            <Field label="Methods">
              <div className="method-picker">
                {["GET", "POST", "PUT", "PATCH", "DELETE"].map((method) => (
                  <button
                    type="button"
                    disabled={!canConfigure}
                    className={`method-chip ${methods.includes(method) ? "method-chip-active" : ""}`}
                    onClick={() => toggleMethod(method)}
                    key={method}
                  >
                    {method}
                  </button>
                ))}
              </div>
            </Field>
            <div className="form-row">
              <Field label="Strategy">
                <select
                  value={balancingStrategy}
                  disabled={!canConfigure}
                  onChange={(event) => setBalancingStrategy(event.target.value)}
                >
                  <option value="ROUND_ROBIN">Round robin</option>
                  <option value="WEIGHTED_ROUND_ROBIN">Weighted round robin</option>
                  <option value="LEAST_CONNECTIONS">Least connections</option>
                  <option value="CANARY">Canary by weight</option>
                  <option value="BLUE_GREEN">Blue-green</option>
                  <option value="STICKY_SESSION">Sticky sessions</option>
                </select>
              </Field>
              <Field label="Retries (0–5)" hint="GET/HEAD/OPTIONS without body.">
                <input
                  type="number"
                  min="0"
                  max="5"
                  value={retryCount}
                  onChange={(event) => setRetryCount(event.target.value)}
                  disabled={!canConfigure}
                  required
                />
              </Field>
            </div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={requireRequestSignature}
                disabled={!canConfigure}
                onChange={(event) => setRequireRequestSignature(event.target.checked)}
              />
              <span>
                <strong>Require HMAC request signing</strong>
                <small>Validates x-nexus-timestamp and x-nexus-signature headers.</small>
              </span>
            </label>

            <button
              type="button"
              className="advanced-toggle"
              onClick={() => setShowAdvanced((open) => !open)}
            >
              <ChevronDown
                size={14}
                style={{ transform: showAdvanced ? "rotate(180deg)" : "none" }}
              />
              Advanced options (cache, IP filters, response transforms)
            </button>

            {showAdvanced && (
              <div className="advanced-box">
                <Field label="Redis cache TTL (seconds, 0–3600)" hint="Caches eligible JSON GET responses.">
                  <input
                    type="number"
                    min="0"
                    max="3600"
                    value={cacheTtlSeconds}
                    disabled={!canConfigure}
                    onChange={(event) => setCacheTtlSeconds(event.target.value)}
                  />
                </Field>
                <div className="form-row">
                  <Field label="Allowed IPs / CIDRs" hint="Comma-separated.">
                    <input
                      value={allowedIps}
                      disabled={!canConfigure}
                      placeholder="10.0.0.0/8, 127.0.0.1"
                      onChange={(event) => setAllowedIps(event.target.value)}
                    />
                  </Field>
                  <Field label="Denied IPs / CIDRs" hint="Deny takes precedence.">
                    <input
                      value={deniedIps}
                      disabled={!canConfigure}
                      placeholder="203.0.113.0/24"
                      onChange={(event) => setDeniedIps(event.target.value)}
                    />
                  </Field>
                </div>
                <div className="form-row">
                  <Field label="Remove headers" hint="Comma-separated.">
                    <input
                      value={removeHeaders}
                      disabled={!canConfigure}
                      placeholder="x-powered-by, server"
                      onChange={(event) => setRemoveHeaders(event.target.value)}
                    />
                  </Field>
                  <Field label="Remove JSON fields" hint="Comma-separated.">
                    <input
                      value={removeFields}
                      disabled={!canConfigure}
                      placeholder="internalId, secret"
                      onChange={(event) => setRemoveFields(event.target.value)}
                    />
                  </Field>
                </div>
                <Field label="Rename JSON fields" hint="One mapping per line or comma: oldKey:newKey">
                  <textarea
                    className="textarea-mono"
                    value={renameFields}
                    disabled={!canConfigure}
                    placeholder="message:title"
                    onChange={(event) => setRenameFields(event.target.value)}
                  />
                </Field>
              </div>
            )}

            <Field label="Targets">
              {upstreams.length ? (
                <div className="upstream-picker">
                  {upstreams.map((upstream) => (
                    <label className="upstream-option" key={upstream.id}>
                      <input
                        type="checkbox"
                        disabled={!canConfigure}
                        checked={upstreamIds.includes(upstream.id)}
                        onChange={(event) =>
                          setUpstreamIds((current) =>
                            event.target.checked
                              ? [...current, upstream.id]
                              : current.filter((id) => id !== upstream.id),
                          )
                        }
                      />
                      <span className="upstream-option-copy">
                        <strong>{upstream.name}</strong>
                        <small>{upstream.baseUrl}</small>
                      </span>
                      <span className="weight-tag">×{upstream.weight}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <div className="subtle-empty">Register an upstream target first.</div>
              )}
            </Field>
            <button
              className="button button-primary"
              type="submit"
              disabled={
                busy ||
                !canConfigure ||
                !upstreamIds.length ||
                !methods.length ||
                (["CANARY", "BLUE_GREEN"].includes(balancingStrategy) && upstreamIds.length < 2)
              }
            >
              <RouteIcon size={14} /> Publish route
            </button>
          </form>
        </Panel>
      </div>

      <Panel
        title="Published routes"
        subtitle={`${routes.length} route${routes.length === 1 ? "" : "s"} · ${tenant.name}`}
        flush
      >
        {routes.length ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Route</th>
                  <th>Public path</th>
                  <th>Policy</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {routes.map((route) => (
                  <tr key={route.id}>
                    <td>
                      <div className="table-primary">{route.name}</div>
                      <div className="method-list" style={{ marginTop: "4px" }}>
                        {route.methods.map((method) => (
                          <span key={method}>{method}</span>
                        ))}
                      </div>
                    </td>
                    <td>
                      <code className="path-code">{route.publicPath}</code>
                      <div className="table-secondary">
                        {route.upstreamIds.length || (route.upstreamId ? 1 : 0)} target(s)
                      </div>
                    </td>
                    <td>
                      <div className="table-primary">
                        {route.balancingStrategy.replaceAll("_", " ")}
                      </div>
                      <div className="route-meta-tags">
                        {route.retryCount > 0 && <span className="meta-tag">{route.retryCount} retries</span>}
                        {route.requireRequestSignature && <span className="meta-tag">HMAC</span>}
                        {route.cacheTtlSeconds > 0 && <span className="meta-tag">cache {route.cacheTtlSeconds}s</span>}
                        {(route.allowedIps.length > 0 || route.deniedIps.length > 0) && (
                          <span className="meta-tag">IP filter</span>
                        )}
                        {route.responseTransform && <span className="meta-tag">transform</span>}
                      </div>
                    </td>
                    <td>
                      <div className="route-deployment-status">
                        <StatusBadge
                          label={route.active ? "Active" : "Paused"}
                          tone={route.active ? "good" : "warning"}
                        />
                        {route.balancingStrategy === "BLUE_GREEN" &&
                          canConfigure &&
                          (() => {
                            const targetIds = route.upstreamIds.length
                              ? route.upstreamIds
                              : route.upstreamId
                                ? [route.upstreamId]
                                : [];
                            const activeId =
                              activeUpstreamSelections[route.id] ??
                              route.activeUpstreamId ??
                              targetIds[0] ??
                              "";
                            return (
                              <form
                                className="blue-green-form"
                                onSubmit={(event) => {
                                  event.preventDefault();
                                  if (activeId) void onSwitchBlueGreen(route.id, activeId);
                                }}
                              >
                                <select
                                  aria-label={`Active deployment for ${route.name}`}
                                  value={activeId}
                                  onChange={(event) =>
                                    setActiveUpstreamSelections((current) => ({
                                      ...current,
                                      [route.id]: event.target.value,
                                    }))
                                  }
                                >
                                  {upstreams
                                    .filter((upstream) => targetIds.includes(upstream.id))
                                    .map((upstream) => (
                                      <option key={upstream.id} value={upstream.id}>
                                        {upstream.name}
                                      </option>
                                    ))}
                                </select>
                                <button
                                  className="button button-outline button-small"
                                  type="submit"
                                  disabled={busy}
                                >
                                  Switch
                                </button>
                              </form>
                            );
                          })()}
                      </div>
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          className="button button-outline button-small"
                          title="Copy cURL / signed snippet"
                          onClick={() => setCurlRoute(route)}
                        >
                          <Terminal size={13} /> cURL
                        </button>
                        {canConfigure && (
                          <>
                            <button
                              className="button button-outline button-small"
                              title={route.active ? "Pause route" : "Resume route"}
                              disabled={busy}
                              onClick={() => void onUpdateRoute(route.id, { active: !route.active })}
                            >
                              {route.active ? <Pause size={13} /> : <Play size={13} />}
                            </button>
                            <button
                              className="button button-outline button-small"
                              title="Edit route"
                              disabled={busy}
                              onClick={() => setEditingRoute(route)}
                            >
                              <Pencil size={13} />
                            </button>
                            {route.cacheTtlSeconds > 0 && (
                              <button
                                className="button button-outline button-small"
                                title="Purge Redis cache"
                                disabled={busy}
                                onClick={() => void onPurgeCache(route.id)}
                              >
                                Purge
                              </button>
                            )}
                            <button
                              className="button button-quiet-danger"
                              title="Delete route"
                              disabled={busy}
                              onClick={() => void onDeleteRoute(route.id)}
                            >
                              <Trash2 size={13} />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={RouteIcon}
            title="No routes published"
            detail="Add an upstream and publish a route above."
          />
        )}
      </Panel>

      <Panel title="Upstream targets" subtitle={`${upstreams.length} registered`} flush>
        {upstreams.length ? (
          <div className="upstream-grid">
            {upstreams.map((upstream) => (
              <article className="upstream-card" key={upstream.id}>
                <div className="upstream-card-top">
                  <h3>{upstream.name}</h3>
                  <StatusBadge
                    label={upstream.healthy ? "Healthy" : "Unhealthy"}
                    tone={upstream.healthy ? "good" : "bad"}
                  />
                </div>
                <code className="upstream-url">{upstream.baseUrl}</code>
                <div className="upstream-card-meta">
                  <span>
                    Health <strong>{upstream.healthCheckPath}</strong>
                  </span>
                  <span>
                    Timeout <strong>{upstream.timeoutMs}ms</strong>
                  </span>
                </div>
                <form
                  className="weight-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const form = new FormData(event.currentTarget);
                    const nextWeight = Number(form.get("weight"));
                    if (Number.isInteger(nextWeight) && nextWeight >= 1 && nextWeight <= 100) {
                      void onUpdateUpstream(upstream.id, { weight: nextWeight });
                    }
                  }}
                >
                  <label>
                    Weight (1–100)
                    <input
                      key={`${upstream.id}-${upstream.weight}`}
                      name="weight"
                      type="number"
                      min="1"
                      max="100"
                      step="1"
                      defaultValue={upstream.weight}
                      disabled={!canConfigure}
                      aria-label={`Canary weight for ${upstream.name}`}
                      required
                    />
                  </label>
                  <button
                    className="button button-outline button-small"
                    type="submit"
                    disabled={busy || !canConfigure}
                  >
                    Save
                  </button>
                </form>
                <div className="upstream-breaker">
                  <span>Circuit breaker</span>
                  <StatusBadge
                    label={upstream.circuitState.replace("_", " ")}
                    tone={
                      upstream.circuitState === "CLOSED"
                        ? "good"
                        : upstream.circuitState === "OPEN"
                          ? "bad"
                          : "warning"
                    }
                  />
                </div>
                {canConfigure && (
                  <div className="row-actions">
                    <button
                      className="button button-outline button-small"
                      disabled={busy}
                      onClick={() => setEditingUpstream(upstream)}
                    >
                      <Pencil size={13} /> Edit
                    </button>
                    <button
                      className="button button-quiet-danger"
                      disabled={busy}
                      onClick={() => void onDeleteUpstream(upstream.id)}
                    >
                      <Trash2 size={13} /> Delete
                    </button>
                  </div>
                )}
              </article>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={Server}
            title="No upstreams registered"
            detail="Register a target service above to enable routing."
          />
        )}
      </Panel>

      {curlRoute && (
        <CurlHelperModal
          route={curlRoute}
          baseUrl={publicGatewayBase}
          onClose={() => setCurlRoute(null)}
        />
      )}

      {editingRoute && (
        <EditRouteModal
          route={editingRoute}
          upstreams={upstreams}
          busy={busy}
          onClose={() => setEditingRoute(null)}
          onSave={async (patch) => {
            await onUpdateRoute(editingRoute.id, patch);
            setEditingRoute(null);
          }}
        />
      )}

      {editingUpstream && (
        <EditUpstreamModal
          upstream={editingUpstream}
          busy={busy}
          onClose={() => setEditingUpstream(null)}
          onSave={async (patch) => {
            await onUpdateUpstream(editingUpstream.id, patch);
            setEditingUpstream(null);
          }}
        />
      )}
    </>
  );
}

function EditRouteModal({
  route,
  upstreams,
  busy,
  onClose,
  onSave,
}: {
  route: GatewayRoute;
  upstreams: Upstream[];
  busy: boolean;
  onClose: () => void;
  onSave: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [name, setName] = useState(route.name);
  const [publicPath, setPublicPath] = useState(route.publicPath);
  const [methods, setMethods] = useState(route.methods);
  const [strategy, setStrategy] = useState(route.balancingStrategy);
  const [retryCount, setRetryCount] = useState(String(route.retryCount));
  const [signed, setSigned] = useState(route.requireRequestSignature);
  const [cacheTtl, setCacheTtl] = useState(String(route.cacheTtlSeconds ?? 0));
  const [allowedIps, setAllowedIps] = useState((route.allowedIps ?? []).join(", "));
  const [deniedIps, setDeniedIps] = useState((route.deniedIps ?? []).join(", "));
  const [removeHeaders, setRemoveHeaders] = useState(
    (route.responseTransform?.removeHeaders ?? []).join(", "),
  );
  const [removeFields, setRemoveFields] = useState(
    (route.responseTransform?.removeFields ?? []).join(", "),
  );
  const [renameFields, setRenameFields] = useState(
    formatRenameMap(route.responseTransform?.renameFields),
  );
  const [selectedUpstreams, setSelectedUpstreams] = useState<string[]>(
    route.upstreamIds.length ? route.upstreamIds : route.upstreamId ? [route.upstreamId] : [],
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const hdrs = parseCsvList(removeHeaders);
    const flds = parseCsvList(removeFields);
    const renames = parseRenameMap(renameFields);
    const hasTransform = hdrs.length || flds.length || Object.keys(renames).length;
    void onSave({
      name: name.trim(),
      publicPath: publicPath.trim(),
      methods,
      balancingStrategy: strategy,
      retryCount: Number(retryCount),
      requireRequestSignature: signed,
      cacheTtlSeconds: Number(cacheTtl) || 0,
      allowedIps: parseCsvList(allowedIps),
      deniedIps: parseCsvList(deniedIps),
      upstreamIds: selectedUpstreams,
      responseTransform: hasTransform
        ? { removeHeaders: hdrs, removeFields: flds, renameFields: renames }
        : null,
    });
  }

  return (
    <div className="modal-backdrop" role="presentation">
      <section className="secret-modal modal-wide" role="dialog" aria-modal="true">
        <button className="icon-button modal-close" onClick={onClose} aria-label="Close">
          <X size={15} />
        </button>
        <h2>Edit route</h2>
        <form className="form-stack" onSubmit={submit}>
          <div className="form-row">
            <Field label="Name">
              <input value={name} onChange={(e) => setName(e.target.value)} required />
            </Field>
            <Field label="Public path">
              <input value={publicPath} onChange={(e) => setPublicPath(e.target.value)} required />
            </Field>
          </div>
          <Field label="Methods">
            <div className="method-picker">
              {["GET", "POST", "PUT", "PATCH", "DELETE"].map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`method-chip ${methods.includes(m) ? "method-chip-active" : ""}`}
                  onClick={() =>
                    setMethods((curr) =>
                      curr.includes(m) ? curr.filter((x) => x !== m) : [...curr, m],
                    )
                  }
                >
                  {m}
                </button>
              ))}
            </div>
          </Field>
          <div className="form-row">
            <Field label="Strategy">
              <select value={strategy} onChange={(e) => setStrategy(e.target.value)}>
                <option value="ROUND_ROBIN">Round robin</option>
                <option value="WEIGHTED_ROUND_ROBIN">Weighted round robin</option>
                <option value="LEAST_CONNECTIONS">Least connections</option>
                <option value="CANARY">Canary by weight</option>
                <option value="BLUE_GREEN">Blue-green</option>
                <option value="STICKY_SESSION">Sticky sessions</option>
              </select>
            </Field>
            <Field label="Retries (0–5)">
              <input
                type="number"
                min="0"
                max="5"
                value={retryCount}
                onChange={(e) => setRetryCount(e.target.value)}
              />
            </Field>
          </div>
          <div className="form-row">
            <Field label="Cache TTL (seconds)">
              <input
                type="number"
                min="0"
                max="3600"
                value={cacheTtl}
                onChange={(e) => setCacheTtl(e.target.value)}
              />
            </Field>
            <label className="checkbox-row" style={{ alignSelf: "end" }}>
              <input
                type="checkbox"
                checked={signed}
                onChange={(e) => setSigned(e.target.checked)}
              />
              <span><strong>HMAC signing</strong></span>
            </label>
          </div>
          <div className="form-row">
            <Field label="Allowed IPs">
              <input value={allowedIps} onChange={(e) => setAllowedIps(e.target.value)} />
            </Field>
            <Field label="Denied IPs">
              <input value={deniedIps} onChange={(e) => setDeniedIps(e.target.value)} />
            </Field>
          </div>
          <div className="form-row">
            <Field label="Remove headers">
              <input value={removeHeaders} onChange={(e) => setRemoveHeaders(e.target.value)} />
            </Field>
            <Field label="Remove fields">
              <input value={removeFields} onChange={(e) => setRemoveFields(e.target.value)} />
            </Field>
          </div>
          <Field label="Rename fields (old:new)">
            <textarea
              className="textarea-mono"
              value={renameFields}
              onChange={(e) => setRenameFields(e.target.value)}
            />
          </Field>
          <Field label="Upstream targets">
            <div className="upstream-picker">
              {upstreams.map((u) => (
                <label className="upstream-option" key={u.id}>
                  <input
                    type="checkbox"
                    checked={selectedUpstreams.includes(u.id)}
                    onChange={(e) =>
                      setSelectedUpstreams((curr) =>
                        e.target.checked ? [...curr, u.id] : curr.filter((id) => id !== u.id),
                      )
                    }
                  />
                  <span className="upstream-option-copy">
                    <strong>{u.name}</strong>
                    <small>{u.baseUrl}</small>
                  </span>
                </label>
              ))}
            </div>
          </Field>
          <div className="modal-actions">
            <button type="button" className="button button-outline" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="button button-primary" disabled={busy || !methods.length}>
              Save changes
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function EditUpstreamModal({
  upstream,
  busy,
  onClose,
  onSave,
}: {
  upstream: Upstream;
  busy: boolean;
  onClose: () => void;
  onSave: (patch: Partial<Pick<Upstream, "name" | "baseUrl" | "healthCheckPath" | "weight" | "timeoutMs">>) => Promise<void>;
}) {
  const [name, setName] = useState(upstream.name);
  const [baseUrl, setBaseUrl] = useState(upstream.baseUrl);
  const [healthCheckPath, setHealthCheckPath] = useState(upstream.healthCheckPath);
  const [weight, setWeight] = useState(String(upstream.weight));
  const [timeoutMs, setTimeoutMs] = useState(String(upstream.timeoutMs));

  return (
    <div className="modal-backdrop" role="presentation">
      <section className="secret-modal" role="dialog" aria-modal="true">
        <button className="icon-button modal-close" onClick={onClose} aria-label="Close">
          <X size={15} />
        </button>
        <h2>Edit upstream</h2>
        <form
          className="form-stack"
          onSubmit={(event) => {
            event.preventDefault();
            void onSave({
              name: name.trim(),
              baseUrl: baseUrl.trim(),
              healthCheckPath: healthCheckPath.trim(),
              weight: Number(weight),
              timeoutMs: Number(timeoutMs),
            });
          }}
        >
          <Field label="Service name">
            <input value={name} onChange={(e) => setName(e.target.value)} required />
          </Field>
          <Field label="Base URL">
            <input type="url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} required />
          </Field>
          <Field label="Health check path">
            <input
              value={healthCheckPath}
              onChange={(e) => setHealthCheckPath(e.target.value)}
              pattern="\/[A-Za-z0-9._~\/-]*"
              required
            />
          </Field>
          <div className="form-row">
            <Field label="Weight (1–100)">
              <input
                type="number"
                min="1"
                max="100"
                value={weight}
                onChange={(e) => setWeight(e.target.value)}
                required
              />
            </Field>
            <Field label="Timeout (ms)">
              <input
                type="number"
                min="1"
                max="120000"
                value={timeoutMs}
                onChange={(e) => setTimeoutMs(e.target.value)}
                required
              />
            </Field>
          </div>
          <div className="modal-actions">
            <button type="button" className="button button-outline" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="button button-primary" disabled={busy}>
              Save upstream
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

function AnalyticsPage({
  tenant,
  analytics,
  range,
  onChangeRange,
  logs,
  metrics,
  onGoTenants,
}: {
  tenant: Tenant | undefined;
  analytics: Analytics | null;
  range: RangeKey;
  onChangeRange: (range: RangeKey) => void;
  logs: RequestLog[];
  metrics: Metrics | null;
  onGoTenants: () => void;
}) {
  if (!tenant) return <TenantRequired feature="Tenant analytics" onGoTenants={onGoTenants} />;
  const routeBreakdown = Object.entries(analytics?.routeDistribution ?? {}).sort(
    (a, b) => b[1] - a[1],
  );
  const methodBreakdown = Object.entries(analytics?.methodDistribution ?? {}).sort(
    (a, b) => b[1] - a[1],
  );
  const statusBreakdown = Object.entries(analytics?.statusDistribution ?? {}).sort(
    (a, b) => b[1] - a[1],
  );

  return (
    <>
      <TelemetryStrip
        items={[
          {
            label: `Persisted (${range})`,
            value: compactNumber(analytics?.total ?? 0),
            detail: tenant.slug,
          },
          {
            label: "Successful (2xx/3xx)",
            value: compactNumber(analytics?.successful ?? 0),
            detail: analytics?.total
              ? `${Math.round((analytics.successful / analytics.total) * 100)}% of total`
              : "No data",
            tone: "good",
          },
          {
            label: "Failed (4xx/5xx)",
            value: compactNumber(analytics?.failed ?? 0),
            detail: "Client and upstream errors",
            tone: (analytics?.failed ?? 0) > 0 ? "warn" : "default",
          },
          {
            label: "P95 latency",
            value: (analytics?.p95LatencyMs ?? 0).toFixed(0),
            unit: "ms",
            detail: `Mean ${(analytics?.averageLatencyMs ?? 0).toFixed(1)} ms`,
          },
        ]}
      />

      <Panel
        title="Traffic & latency trend"
        subtitle={`Time-series buckets for ${tenant.name}`}
        flush
        action={
          <div className="range-group" role="group" aria-label="Time range">
            {(["1h", "24h", "7d", "all"] as const).map((option) => (
              <button
                key={option}
                className={`range-button ${range === option ? "range-button-active" : ""}`}
                onClick={() => onChangeRange(option)}
              >
                {option === "all" ? "All" : option}
              </button>
            ))}
          </div>
        }
      >
        {analytics?.timeseries.length ? (
          <TrendChart buckets={analytics.timeseries} />
        ) : (
          <EmptyState
            icon={BarChart3}
            title="No traffic buckets"
            detail="No persisted requests match this time range."
          />
        )}
      </Panel>

      <div className="content-grid content-grid-equal">
        <BreakdownPanel
          title="By route"
          entries={routeBreakdown}
          empty="Routes appear after traffic passes through the gateway."
        />
        <BreakdownPanel
          title="By status code"
          entries={statusBreakdown}
          empty="No response codes recorded yet."
        />
        <BreakdownPanel
          title="By HTTP method"
          entries={methodBreakdown}
          empty="No HTTP methods recorded yet."
        />
        <Panel title="Process telemetry" subtitle="In-memory across all tenants">
          <div className="process-counters">
            <div>
              <span>429 limited</span>
              <strong>{metrics?.rateLimitRejections ?? 0}</strong>
            </div>
            <div>
              <span>502 errors</span>
              <strong>{metrics?.upstreamFailures ?? 0}</strong>
            </div>
            <div>
              <span>This tenant</span>
              <strong>{metrics?.byTenant[tenant.id] ?? 0}</strong>
            </div>
          </div>
          <div className="inline-note">
            <Activity size={14} /> Process counters reset on restart; tenant logs are persisted in
            PostgreSQL.
          </div>
        </Panel>
      </div>

      <Panel title="Request log" subtitle={`Latest ${logs.length} · ${tenant.name}`} flush>
        {logs.length ? (
          <RequestTable logs={logs} />
        ) : (
          <EmptyState
            icon={Clock3}
            title="No request records"
            detail="Authenticated tenant traffic will populate this ledger."
          />
        )}
      </Panel>
    </>
  );
}

function GatewayLogsPage({
  tenant,
  logs,
  loading,
  error,
  onRefresh,
  onGoTenants,
}: {
  tenant: Tenant | undefined;
  logs: RequestLog[];
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onGoTenants: () => void;
}) {
  const [search, setSearch] = useState("");
  const [outcome, setOutcome] = useState<"all" | "successful" | "failed">("all");

  if (!tenant) {
    return <TenantRequired feature="Gateway logs" onGoTenants={onGoTenants} />;
  }

  const normalizedSearch = search.trim().toLowerCase();
  const filtered = logs.filter((log) => {
    const matchesText =
      !normalizedSearch ||
      `${log.method} ${log.route} ${log.statusCode}`.toLowerCase().includes(normalizedSearch);
    const matchesOutcome =
      outcome === "all" || (outcome === "failed" ? log.statusCode >= 400 : log.statusCode < 400);
    return matchesText && matchesOutcome;
  });
  const successful = logs.filter((log) => log.statusCode < 400).length;
  const failed = logs.length - successful;

  return (
    <>
      <TelemetryStrip
        items={[
          { label: "Loaded records", value: compactNumber(logs.length), detail: "Latest 100 max" },
          { label: "2xx / 3xx", value: compactNumber(successful), detail: "Successful", tone: "good" },
          {
            label: "4xx / 5xx",
            value: compactNumber(failed),
            detail: "Errors & rejections",
            tone: failed > 0 ? "warn" : "default",
          },
        ]}
      />

      <Panel
        title="Persisted requests"
        subtitle={tenant.name}
        flush
        action={
          <button
            className="button button-outline button-small"
            onClick={onRefresh}
            disabled={loading}
          >
            <RefreshCw size={13} className={loading ? "spin" : ""} />
            {loading ? "Refreshing" : "Refresh"}
          </button>
        }
        footnote={
          <>
            <span className="live-indicator" /> Auto-refreshes every 10s
          </>
        }
      >
        <div className="toolbar">
          <label className="search-box">
            <Search size={14} aria-hidden="true" />
            <input
              aria-label="Search gateway logs"
              placeholder="Filter by method, path, or status code"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <select
            aria-label="Filter request outcome"
            className="toolbar-select"
            value={outcome}
            onChange={(event) => setOutcome(event.target.value as typeof outcome)}
          >
            <option value="all">All outcomes</option>
            <option value="successful">Successful</option>
            <option value="failed">Failed</option>
          </select>
          <span className="toolbar-count">{filtered.length} shown</span>
        </div>

        {error && (
          <div className="notice notice-bad panel-alert" role="alert">
            <AlertTriangle size={14} />
            <span>{error}</span>
          </div>
        )}

        {filtered.length ? (
          <RequestTable logs={filtered} />
        ) : (
          <EmptyState
            icon={FileText}
            title={logs.length ? "No matching requests" : "No request records yet"}
            detail={
              logs.length
                ? "Adjust the search query or outcome filter."
                : "Requests appear after traffic flows through a route."
            }
          />
        )}
      </Panel>
    </>
  );
}

function AuditPage({
  logs,
  nextCursor,
  loading,
  error,
  onRefresh,
  onLoadMore,
}: {
  logs: AuditLogRecord[];
  nextCursor: string | null;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onLoadMore: () => void;
}) {
  const [filter, setFilter] = useState("");
  const searchTerm = filter.trim().toLowerCase();
  const filteredLogs = logs.filter((log) =>
    [
      log.action,
      log.actor,
      log.targetType,
      log.targetId ?? "",
      log.tenantId ?? "",
      log.requestId ?? "",
    ]
      .join(" ")
      .toLowerCase()
      .includes(searchTerm),
  );

  return (
    <Panel
      title="Administrative events"
      subtitle={`Loaded ${logs.length} · newest first`}
      flush
      action={
        <button
          className="button button-outline button-small"
          onClick={onRefresh}
          disabled={loading}
        >
          <RefreshCw size={13} className={loading ? "spin" : ""} />
          Refresh
        </button>
      }
    >
      <div className="toolbar">
        <label className="search-box">
          <Search size={14} aria-hidden="true" />
          <input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter action, actor, target, or request ID"
            aria-label="Filter audit log"
          />
        </label>
        <span className="toolbar-count">{filteredLogs.length} shown</span>
      </div>

      {error && (
        <div className="notice notice-bad panel-alert" role="alert">
          <AlertTriangle size={14} />
          <span>{error}</span>
        </div>
      )}

      {loading && !logs.length ? (
        <div className="audit-loading" role="status">
          <LoaderCircle size={15} className="spin" /> Loading audit events…
        </div>
      ) : filteredLogs.length ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Action</th>
                <th>Target</th>
                <th>Tenant</th>
                <th>Request ID</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {filteredLogs.map((log) => (
                <tr key={log.id}>
                  <td>
                    <span className="audit-action">{log.action}</span>
                    <div className="table-secondary">{log.actor}</div>
                  </td>
                  <td>
                    <span className="table-primary">{log.targetType}</span>
                    <div className="table-secondary">{log.targetId ?? "Global"}</div>
                  </td>
                  <td>
                    {log.tenantId ? <code className="audit-id">{log.tenantId}</code> : "Global"}
                  </td>
                  <td>{log.requestId ? <code className="audit-id">{log.requestId}</code> : "—"}</td>
                  <td className="mono">{dateLabel(log.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          icon={ClipboardList}
          title={logs.length ? "No matching events" : "No audit events"}
          detail={
            logs.length
              ? "Try a different filter term."
              : "Mutations to tenants, keys, routes, upstreams, and limits appear here."
          }
        />
      )}

      {nextCursor && (
        <div className="audit-pagination">
          <button
            className="button button-outline button-small"
            onClick={onLoadMore}
            disabled={loading}
          >
            {loading ? <LoaderCircle size={13} className="spin" /> : null}
            Load older events
          </button>
        </div>
      )}
    </Panel>
  );
}

function RabbitMQPage({
  status,
  loading,
  error,
  onRefresh,
}: {
  status: RabbitMQStatus | null;
  loading: boolean;
  error: string;
  onRefresh: () => void;
}) {
  const connected = status?.connection === "connected";
  return (
    <>
      <TelemetryStrip
        items={[
          {
            label: "Broker",
            value: status ? (connected ? "Connected" : "Offline") : "—",
            detail: status?.managementAvailable ? "AMQP + management API" : "AMQP health",
            tone: connected ? "good" : "bad",
          },
          {
            label: "Pending outbox",
            value: compactNumber(status?.pendingOutbox ?? 0),
            detail: "Awaiting publish confirm",
            tone: (status?.pendingOutbox ?? 0) > 0 ? "warn" : "default",
          },
          {
            label: "Processing failures",
            value: compactNumber(status?.processingFailures ?? 0),
            detail: "Cumulative consumer errors",
          },
          {
            label: "Retries",
            value: compactNumber(status?.retries ?? 0),
            detail: "Confirmed retry deliveries",
          },
          {
            label: "Dead letters",
            value: compactNumber(status?.deadLetterReadyMessages ?? 0),
            detail: "Ready in *.dead queues",
            tone: (status?.deadLetterReadyMessages ?? 0) > 0 ? "bad" : "good",
          },
        ]}
      />

      <Panel
        title="Monitored queues"
        subtitle="Ready, unacknowledged, and consumer counts"
        flush
        action={
          <button
            className="button button-outline button-small"
            onClick={onRefresh}
            disabled={loading}
          >
            <RefreshCw size={13} className={loading ? "spin" : ""} />
            Refresh
          </button>
        }
        footnote={
          <>
            <span className="live-indicator" /> Refreshes every 10s · credentials remain server-side
          </>
        }
      >
        {error && (
          <div className="notice notice-bad panel-alert" role="alert">
            <AlertTriangle size={14} />
            <span>{error}</span>
          </div>
        )}
        {status && !status.managementAvailable && (
          <div className="queue-notice" role="status">
            <span className={`system-dot ${connected ? "system-dot-warn" : "system-dot-bad"}`} />
            {connected
              ? "Broker connected, management API metrics unavailable."
              : "RabbitMQ disconnected. Events remain persisted in PostgreSQL outbox."}
          </div>
        )}
        {loading && !status ? (
          <div className="audit-loading" role="status">
            <LoaderCircle size={15} className="spin" /> Loading RabbitMQ metrics…
          </div>
        ) : status?.queues.length ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Queue</th>
                  <th className="num">Ready</th>
                  <th className="num">Unacked</th>
                  <th className="num">Consumers</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {status.queues.map((queue) => (
                  <tr key={queue.name}>
                    <td>
                      <code className="queue-name">{queue.name}</code>
                    </td>
                    <td className="num">{compactNumber(queue.messagesReady)}</td>
                    <td className="num">{compactNumber(queue.messagesUnacknowledged)}</td>
                    <td className="num">{queue.consumers}</td>
                    <td>
                      <StatusBadge
                        label={
                          queue.consumers ? "Consuming" : queue.messagesReady ? "Waiting" : "Idle"
                        }
                        tone={queue.consumers ? "good" : queue.messagesReady ? "warning" : "neutral"}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={Activity}
            title={status?.managementAvailable ? "No queues reported" : "Metrics unavailable"}
            detail={
              status?.managementAvailable
                ? "Management API returned no monitored queues."
                : "Verify broker connection and management API permissions."
            }
          />
        )}
      </Panel>
    </>
  );
}

function GuardrailsPage({
  tenant,
  policy,
  upstreams,
  metrics,
  canConfigure,
  busy,
  onSave,
  onGoTenants,
}: {
  tenant: Tenant | undefined;
  policy: RateLimitPolicy | null;
  upstreams: Upstream[];
  metrics: Metrics | null;
  canConfigure: boolean;
  busy: boolean;
  onSave: (input: { requests: number; windowSec: number }) => Promise<void>;
  onGoTenants: () => void;
}) {
  const [requests, setRequests] = useState(String(policy?.requests ?? 100));
  const [windowSec, setWindowSec] = useState(String(policy?.windowSec ?? 60));

  useEffect(() => {
    setRequests(String(policy?.requests ?? 100));
    setWindowSec(String(policy?.windowSec ?? 60));
  }, [policy?.requests, policy?.windowSec]);

  if (!tenant) return <TenantRequired feature="Rate-limit controls" onGoTenants={onGoTenants} />;

  return (
    <>
      <div className="content-grid content-grid-aside">
        <Panel title="Rate limit policy" subtitle="Redis-enforced atomic budget per API key.">
          <form
            className="form-stack"
            onSubmit={(event) => {
              event.preventDefault();
              void onSave({ requests: Number(requests), windowSec: Number(windowSec) });
            }}
          >
            <div className="form-row">
              <Field label="Requests">
                <input
                  type="number"
                  min="1"
                  max="1000000"
                  value={requests}
                  disabled={!canConfigure}
                  onChange={(event) => setRequests(event.target.value)}
                  required
                />
              </Field>
              <Field label="Window (seconds)">
                <input
                  type="number"
                  min="1"
                  max="86400"
                  value={windowSec}
                  disabled={!canConfigure}
                  onChange={(event) => setWindowSec(event.target.value)}
                  required
                />
              </Field>
            </div>
            <div className="policy-preview">
              <span>
                Limit: <strong>{requests || "—"} req</strong> /{" "}
                <strong>{windowSec || "—"}s</strong> per key
              </span>
            </div>
            <button className="button button-primary" type="submit" disabled={busy || !canConfigure}>
              <ShieldCheck size={14} /> Save policy
            </button>
          </form>
        </Panel>

        <Panel title="Resilience counters" subtitle="Current gateway process">
          <div className="resilience-total-grid">
            <div className="resilience-total">
              <strong>{metrics?.rateLimitRejections ?? 0}</strong>
              <span>429 rejected</span>
            </div>
            <div className="resilience-total">
              <strong>{metrics?.upstreamFailures ?? 0}</strong>
              <span>502 upstream errors</span>
            </div>
          </div>
          <div className="policy-source">
            <span>Active policy</span>
            <strong>{policy?.name ?? "default"}</strong>
            <small>
              {policy?.source ?? `${policy?.requests ?? 100} req / ${policy?.windowSec ?? 60}s`}
            </small>
          </div>
        </Panel>
      </div>

      <Panel
        title="Circuit breakers"
        subtitle="Opens after 5 consecutive proxied failures; probes again after 30s."
        flush
      >
        {upstreams.length ? (
          <div className="breaker-list">
            {upstreams.map((upstream) => {
              const isOpen = upstream.circuitState === "OPEN";
              const isHalfOpen = upstream.circuitState === "HALF_OPEN";
              return (
                <div className="breaker-row" key={upstream.id}>
                  <span
                    className={`breaker-led ${isOpen ? "breaker-open" : isHalfOpen ? "breaker-half" : ""}`}
                  />
                  <div className="breaker-main">
                    <strong>{upstream.name}</strong>
                    <span>{upstream.baseUrl}</span>
                  </div>
                  <div className="breaker-availability">
                    <span>Traffic</span>
                    <strong>{upstream.acceptingRequests ? "Accepting" : "Paused"}</strong>
                  </div>
                  <StatusBadge
                    label={upstream.circuitState.replace("_", " ")}
                    tone={isOpen ? "bad" : isHalfOpen ? "warning" : "good"}
                  />
                </div>
              );
            })}
          </div>
        ) : (
          <EmptyState
            icon={Shield}
            title="No upstreams configured"
            detail="Register an upstream target to monitor its circuit breaker."
          />
        )}
      </Panel>
    </>
  );
}

function BreakdownPanel({
  title,
  entries,
  empty,
}: {
  title: string;
  entries: [string, number][];
  empty: string;
}) {
  const max = Math.max(1, ...entries.map(([, count]) => count));
  return (
    <Panel title={title} flush>
      {entries.length ? (
        <div className="breakdown-list">
          {entries.slice(0, 6).map(([label, count]) => (
            <div className="breakdown-row" key={label}>
              <div className="breakdown-label">
                <code>{label}</code>
                <strong>{compactNumber(count)}</strong>
              </div>
              <div className="bar-track">
                <span style={{ width: `${Math.max(3, (count / max) * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState icon={BarChart3} title="No data" detail={empty} />
      )}
    </Panel>
  );
}

function RequestTable({ logs }: { logs: RequestLog[] }) {
  return (
    <div className="table-wrap">
      <table className="data-table">
        <thead>
          <tr>
            <th>Request</th>
            <th>Status</th>
            <th className="num">Latency</th>
            <th>Time</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((log) => (
            <tr key={log.id}>
              <td>
                <div className="request-route">
                  <span className="method-tag">{log.method}</span>
                  <code>{log.route}</code>
                </div>
              </td>
              <td>
                <StatusBadge
                  label={String(log.statusCode)}
                  tone={log.statusCode < 400 ? "good" : log.statusCode < 500 ? "warning" : "bad"}
                />
              </td>
              <td className="num">{log.latencyMs} ms</td>
              <td className="mono">{dateLabel(log.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

function StatusBadge({ label, tone }: { label: string; tone: Tone }) {
  return (
    <span className={`status-badge status-${tone}`}>
      <span />
      {label}
    </span>
  );
}

function EmptyState({
  icon: Icon,
  title,
  detail,
  action,
}: {
  icon: typeof Activity;
  title: string;
  detail: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">
        <Icon size={16} />
      </div>
      <strong>{title}</strong>
      <p>{detail}</p>
      {action}
    </div>
  );
}

function TenantRequired({ feature, onGoTenants }: { feature: string; onGoTenants: () => void }) {
  return (
    <div className="tenant-required">
      <div className="empty-icon">
        <Users size={16} />
      </div>
      <div>
        <strong>Select a tenant</strong>
        <p>{feature} is tenant-scoped. Choose one in the header bar or open Tenants.</p>
      </div>
      <button className="button button-primary button-small" onClick={onGoTenants}>
        Go to tenants <ArrowUpRight size={13} />
      </button>
    </div>
  );
}

function CopyButton({ value }: { value: string }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopyState("copied");
      window.setTimeout(() => setCopyState("idle"), 1800);
    } catch {
      setCopyState("failed");
    }
  }
  return (
    <>
      <button
        className="icon-button"
        aria-label="Copy API key"
        title="Copy API key"
        onClick={() => void copy()}
      >
        {copyState === "copied" ? <Check size={14} /> : <Copy size={14} />}
      </button>
      {copyState === "copied" && (
        <span className="copy-feedback" role="status">
          Copied
        </span>
      )}
      {copyState === "failed" && (
        <span className="copy-feedback copy-feedback-error" role="status">
          Copy manually
        </span>
      )}
    </>
  );
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Dashboard root element was not found.");
}
const root = createRoot(rootElement);
root.render(<App />);

if (import.meta.hot) {
  import.meta.hot.dispose(() => root.unmount());
}
