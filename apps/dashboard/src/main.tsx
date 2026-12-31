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
  Gauge,
  KeyRound,
  LayoutDashboard,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Menu,
  Plus,
  RefreshCw,
  Route as RouteIcon,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Users,
  X,
  Zap,
} from "lucide-react";
import { gatewayApiUrl } from "./dashboard.js";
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
type Notice = { tone: Tone; title: string; detail?: string };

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

const navigation: { id: Page; label: string; icon: typeof LayoutDashboard }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "tenants", label: "Tenants", icon: Users },
  { id: "keys", label: "API keys", icon: KeyRound },
  { id: "routing", label: "Routing", icon: RouteIcon },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
  { id: "logs", label: "Gateway logs", icon: FileText },
  { id: "guardrails", label: "Limits & resilience", icon: Shield },
  { id: "rabbitmq", label: "RabbitMQ", icon: Activity },
  { id: "audit", label: "Audit log", icon: ClipboardList },
];

const pageCopy: Record<Page, { eyebrow: string; title: string; description: string }> = {
  overview: {
    eyebrow: "Operations",
    title: "Gateway overview",
    description:
      "A live read on request flow, service health, and the routes in front of your APIs.",
  },
  tenants: {
    eyebrow: "Workspace",
    title: "Tenants",
    description: "Keep customer environments distinct and manage them from one place.",
  },
  keys: {
    eyebrow: "Access",
    title: "API keys",
    description:
      "Issue tenant credentials, check activity, and revoke access when it is no longer needed.",
  },
  routing: {
    eyebrow: "Traffic",
    title: "Upstreams & routes",
    description:
      "Connect services, define public paths, and distribute requests across healthy targets.",
  },
  analytics: {
    eyebrow: "Observability",
    title: "Request analytics",
    description: "Review persisted tenant traffic and inspect the latest request outcomes.",
  },
  logs: {
    eyebrow: "Observability",
    title: "Gateway logs",
    description: "Inspect recent persisted request outcomes and filter failures in real time.",
  },
  guardrails: {
    eyebrow: "Reliability",
    title: "Limits & resilience",
    description:
      "Set a tenant request budget and see the circuit-breaker posture of each upstream.",
  },
  rabbitmq: {
    eyebrow: "Background processing",
    title: "RabbitMQ operations",
    description: "Inspect durable event queues, worker activity, retries, and dead-letter backlog.",
  },
  audit: {
    eyebrow: "Security",
    title: "Administrator audit log",
    description: "Review recent management changes and trace them back to their request context.",
  },
};

const gatewayEndpoint = import.meta.env.VITE_API_URL?.trim() || "Vite /api proxy";

function storedTenants(): Tenant[] {
  try {
    const raw = window.localStorage.getItem("nexus-dashboard-tenants");
    return raw ? (JSON.parse(raw) as Tenant[]) : [];
  } catch {
    return [];
  }
}

function apiError<T>(payload: ApiEnvelope<T>, status: number): Error {
  return new Error(payload.error?.message ?? `Request failed (${status})`);
}

async function request<T>(path: string, adminKey: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (adminKey) headers.set("x-admin-key", adminKey);
  if (options.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  const response = await fetch(gatewayApiUrl("/api", path), { ...options, headers });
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

function App() {
  const [page, setPage] = useState<Page>("overview");
  const [adminKey, setAdminKey] = useState("");
  const [keyInput, setKeyInput] = useState("");
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [tenantList, setTenantList] = useState<Tenant[]>(storedTenants);
  const [activeTenantId, setActiveTenantId] = useState(
    () => window.localStorage.getItem("nexus-dashboard-active-tenant") ?? "",
  );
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

  const selectedTenant = useMemo(
    () => tenantList.find((item) => item.id === activeTenantId),
    [activeTenantId, tenantList],
  );
  const copy = pageCopy[page];

  const loadTenant = useCallback(
    async (id: string, key = adminKey) => {
      if (!id || !key) return;
      const tenantPath = `/admin/tenants/${encodeURIComponent(id)}`;
      const [tenantInfo, keyList, upstreamList, routeList, analyticsData, requestLogs, policy] =
        await Promise.all([
          request<Tenant>(tenantPath, key),
          request<ApiKeyRecord[]>(`${tenantPath}/api-keys`, key),
          request<Upstream[]>(`${tenantPath}/upstreams`, key),
          request<GatewayRoute[]>(`${tenantPath}/routes`, key),
          request<Analytics>(`${tenantPath}/analytics`, key),
          request<RequestLog[]>(`${tenantPath}/request-logs`, key),
          request<RateLimitPolicy>(`${tenantPath}/rate-limit`, key),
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
    [adminKey],
  );

  const loadRabbitMQ = useCallback(async () => {
    if (!adminKey) return;
    setRabbitLoading(true);
    setRabbitError("");
    try {
      setRabbitMQ(await request<RabbitMQStatus>("/admin/rabbitmq", adminKey));
    } catch (error) {
      setRabbitError(error instanceof Error ? error.message : "RabbitMQ metrics could not be loaded.");
    } finally {
      setRabbitLoading(false);
    }
  }, [adminKey]);

  const loadRequestLogs = useCallback(async () => {
    if (!activeTenantId || !adminKey) return;
    setLogsLoading(true);
    setLogsError("");
    try {
      setLogs(await request<RequestLog[]>(
        `/admin/tenants/${encodeURIComponent(activeTenantId)}/request-logs`,
        adminKey,
      ));
    } catch (error) {
      setLogsError(error instanceof Error ? error.message : "Gateway logs could not be loaded.");
    } finally {
      setLogsLoading(false);
    }
  }, [activeTenantId, adminKey]);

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
          request<Metrics>("/metrics", adminKey),
          request<Readiness>("/ready", adminKey),
        ]);
        setMetrics(nextMetrics);
        setReadiness(nextReadiness);
      } catch {
        setNotice({
          tone: "warning",
          title: "Live metrics are temporarily unavailable",
          detail: "The dashboard will retry automatically.",
        });
      }
    };
    const timer = window.setInterval(() => void refreshLiveMetrics(), 10_000);
    return () => window.clearInterval(timer);
  }, [adminKey, connected, page]);

  const refresh = useCallback(
    async (key = adminKey, tenantId = activeTenantId) => {
      if (!key) return;
      setBusy(true);
      try {
        const [nextReadiness, nextMetrics, nextTenants] = await Promise.all([
          request<Readiness>("/ready", key).catch(() => null),
          request<Metrics>("/metrics", key),
          request<Tenant[]>("/admin/tenants", key),
        ]);
        setReadiness(nextReadiness);
        setMetrics(nextMetrics);
        setTenantList(nextTenants);
        window.localStorage.setItem("nexus-dashboard-tenants", JSON.stringify(nextTenants));
        if (tenantId) await loadTenant(tenantId, key);
        setNotice({
          tone: "good",
          title: "Workspace refreshed",
          detail: "Latest gateway data is loaded.",
        });
      } catch (error) {
        setNotice({
          tone: "bad",
          title: "Could not refresh",
          detail: error instanceof Error ? error.message : "The gateway request failed.",
        });
      } finally {
        setBusy(false);
      }
    },
    [activeTenantId, adminKey, loadTenant],
  );

  const loadAuditLogs = useCallback(
    async (cursor?: string) => {
      if (!adminKey) return;
      setAuditLoading(true);
      setAuditError("");
      const query = new URLSearchParams({ limit: "50" });
      if (cursor) query.set("cursor", cursor);
      try {
        const result = await request<AuditLogPage>(`/admin/audit-logs?${query}`, adminKey);
        setAuditLogs((current) => (cursor ? [...current, ...result.items] : result.items));
        setAuditNextCursor(result.nextCursor);
      } catch (error) {
        setAuditError(error instanceof Error ? error.message : "The audit log request failed.");
      } finally {
        setAuditLoading(false);
      }
    },
    [adminKey],
  );

  useEffect(() => {
    if (connected && page === "audit") {
      void loadAuditLogs();
    }
  }, [connected, loadAuditLogs, page]);

  useEffect(() => {
    if (connected && activeTenantId) {
      void loadTenant(activeTenantId).catch((error: unknown) => {
        setNotice({
          tone: "bad",
          title: "Tenant could not be loaded",
          detail: error instanceof Error ? error.message : "The tenant request failed.",
        });
      });
    }
  }, [activeTenantId, connected, loadTenant]);

  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = keyInput.trim();
    if (!candidate) {
      setNotice({ tone: "warning", title: "Enter an administrator key" });
      return;
    }
    setConnecting(true);
    try {
      await request<{ authenticated: boolean }>("/admin/status", candidate);
      const [nextReadiness, nextMetrics, nextTenants] = await Promise.all([
        request<Readiness>("/ready", candidate).catch(() => null),
        request<Metrics>("/metrics", candidate),
        request<Tenant[]>("/admin/tenants", candidate),
      ]);
      setAdminKey(candidate);
      setConnected(true);
      setReadiness(nextReadiness);
      setMetrics(nextMetrics);
      updateTenantList(nextTenants);
      setKeyInput("");
      setNotice({ tone: "good", title: "Connected to Nexus Gateway" });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Connection failed",
        detail: error instanceof Error ? error.message : "Check the key and gateway status.",
      });
    } finally {
      setConnecting(false);
    }
  }

  function chooseTenant(id: string) {
    setActiveTenantId(id);
    if (id) window.localStorage.setItem("nexus-dashboard-active-tenant", id);
    else window.localStorage.removeItem("nexus-dashboard-active-tenant");
  }

  function updateTenantList(next: Tenant[]) {
    setTenantList(next);
    window.localStorage.setItem("nexus-dashboard-tenants", JSON.stringify(next));
  }

  async function createTenant(name: string, slug: string) {
    setBusy(true);
    try {
      const created = await request<Tenant>("/admin/tenants", adminKey, {
        method: "POST",
        body: JSON.stringify({ name, slug }),
      });
      updateTenantList([created, ...tenantList.filter((item) => item.id !== created.id)]);
      chooseTenant(created.id);
      setNotice({
        tone: "good",
        title: "Tenant created",
        detail: `${created.name} is ready to configure.`,
      });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Tenant was not created",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function createApiKey(name: string) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      const created = await request<NewApiKey>(
        `/admin/tenants/${encodeURIComponent(activeTenantId)}/api-keys`,
        adminKey,
        { method: "POST", body: JSON.stringify({ name }) },
      );
      setNewKey(created);
      await loadTenant(activeTenantId);
      setNotice({
        tone: "good",
        title: "API key issued",
        detail: "Copy the secret now; it will not be shown again.",
      });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "API key was not created",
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
        adminKey,
        { method: "POST", body: "{}" },
      );
      await loadTenant(activeTenantId);
      setNotice({
        tone: "good",
        title: "Key revoked",
        detail: "The credential can no longer authenticate.",
      });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Key could not be revoked",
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
      await request(`/admin/tenants/${encodeURIComponent(activeTenantId)}/upstreams`, adminKey, {
        method: "POST",
        body: JSON.stringify(input),
      });
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "Upstream connected", detail: input.name });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Upstream was not created",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function updateUpstreamWeight(upstreamId: string, weight: number) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      await request(
        `/admin/tenants/${encodeURIComponent(activeTenantId)}/upstreams/${encodeURIComponent(upstreamId)}`,
        adminKey,
        { method: "PATCH", body: JSON.stringify({ weight }) },
      );
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "Canary weight updated", detail: `New relative weight: ${weight}.` });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Canary weight was not updated",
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
        adminKey,
        { method: "PUT", body: JSON.stringify({ activeUpstreamId }) },
      );
      await loadTenant(activeTenantId);
      setNotice({ tone: "good", title: "Blue-green traffic switched" });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Blue-green traffic was not switched",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  async function createRoute(input: {
    name: string;
    publicPath: string;
    methods: string[];
    upstreamIds: string[];
    balancingStrategy: string;
    retryCount: number;
    requireRequestSignature: boolean;
  }) {
    if (!activeTenantId) return;
    setBusy(true);
    try {
      await request(`/admin/tenants/${encodeURIComponent(activeTenantId)}/routes`, adminKey, {
        method: "POST",
        body: JSON.stringify(input),
      });
      await loadTenant(activeTenantId);
      setNotice({
        tone: "good",
        title: "Route published",
        detail: `${input.publicPath} is now configured.`,
      });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Route was not created",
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
      await request(`/admin/tenants/${encodeURIComponent(activeTenantId)}/rate-limit`, adminKey, {
        method: "PUT",
        body: JSON.stringify(input),
      });
      await loadTenant(activeTenantId);
      setNotice({
        tone: "good",
        title: "Rate limit updated",
        detail: `${input.requests} requests per ${input.windowSec} seconds.`,
      });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Rate limit was not updated",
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
      setNotice({
        tone: "good",
        title: "Tenant key is valid",
        detail: `Authenticated as ${result.data.tenantSlug}.`,
      });
    } catch (error) {
      setNotice({
        tone: "bad",
        title: "Tenant key check failed",
        detail: error instanceof Error ? error.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  }

  function disconnect() {
    setAdminKey("");
    setConnected(false);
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
    setNotice({
      tone: "neutral",
      title: "Disconnected",
      detail: "The administrator key was cleared from memory.",
    });
  }

  const tenantName =
    selectedTenant?.name ?? (page === "audit" || page === "rabbitmq" ? "System-wide" : "Select a tenant");

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""}`}>
        <div className="brand">
          <div className="brand-mark">
            <span />
            <span />
            <span />
            <span />
          </div>
          <div className="brand-copy">
            <strong>NEXUS</strong>
            <span>GATEWAY CONTROL</span>
          </div>
          <button
            className="icon-button mobile-close"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Close navigation"
          >
            <X size={18} />
          </button>
        </div>

        <div className="workspace-label">WORKSPACE</div>
        <div className="workspace-chip">
          <div className="workspace-avatar">N</div>
          <div className="workspace-copy">
            <strong>Gateway workspace</strong>
            <span>Local environment</span>
          </div>
          <ChevronDown size={15} />
        </div>

        <nav className="primary-nav" aria-label="Main navigation">
          <div className="nav-section-label">CONTROL PLANE</div>
          {navigation.map(({ id, label, icon: Icon }) => (
            <button
              className={`nav-link ${page === id ? "nav-link-active" : ""}`}
              key={id}
              onClick={() => {
                setPage(id);
                setMobileNavOpen(false);
              }}
            >
              <Icon size={17} strokeWidth={1.8} />
              <span>{label}</span>
              {id === "keys" && activeTenantId && keys.some((key) => !key.revokedAt) && (
                <span className="nav-count">{keys.filter((key) => !key.revokedAt).length}</span>
              )}
            </button>
          ))}
        </nav>

        <div className="sidebar-bottom">
          <div className={`connection-card ${connected ? "connection-card-live" : ""}`}>
            <div className="connection-indicator">
              <span />
            </div>
            <div>
              <strong>{connected ? "Gateway connected" : "Not connected"}</strong>
              <span>{connected ? gatewayEndpoint : "Connect an administrator key"}</span>
            </div>
          </div>
          <div className="sidebar-footer">
            <span>Gateway console</span>
            <span className="version-tag">v1.0</span>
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
              <Menu size={19} />
            </button>
            <div className="breadcrumbs">
              <span>Workspace</span>
              <span className="breadcrumb-separator">/</span>
              <strong>{copy.title}</strong>
            </div>
          </div>
          <div className="topbar-actions">
            <label className="tenant-switcher">
              <Users size={15} />
              <select
                aria-label="Selected tenant"
                value={activeTenantId}
                onChange={(event) => chooseTenant(event.target.value)}
                disabled={!connected}
              >
                <option value="">All tenants</option>
                {tenantList.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} />
            </label>
            <span className={`system-pill ${connected ? "system-pill-live" : ""}`}>
              <span className="system-dot" />
              {connected ? "Systems operational" : "Offline"}
            </span>
            {connected ? (
              <>
                <button
                  className="icon-button refresh-button"
                  onClick={() => void refresh()}
                  disabled={busy}
                  aria-label="Refresh dashboard"
                  title="Refresh"
                >
                  <RefreshCw size={16} className={busy ? "spin" : ""} />
                </button>
                <button
                  className="icon-button"
                  onClick={disconnect}
                  aria-label="Disconnect administrator key"
                  title="Disconnect"
                >
                  <LogOut size={16} />
                </button>
              </>
            ) : (
              <button
                className="button button-dark top-connect"
                onClick={() => document.getElementById("admin-key")?.focus()}
              >
                Connect <ArrowUpRight size={15} />
              </button>
            )}
          </div>
        </header>

        <main className="content">
          {notice && (
            <div className={`notice notice-${notice.tone}`} role="status">
              <span className="notice-icon">
                {notice.tone === "good" ? (
                  <Check size={16} />
                ) : notice.tone === "bad" ? (
                  <AlertTriangle size={16} />
                ) : (
                  <CircleHelp size={16} />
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
                <X size={16} />
              </button>
            </div>
          )}

          <div className="page-heading">
            <div>
              <div className="eyebrow">
                <span className="eyebrow-rule" />
                {copy.eyebrow}
              </div>
              <h1>{copy.title}</h1>
              <p>{copy.description}</p>
            </div>
            {connected && (
              <div className="tenant-context">
                <span className="tenant-context-label">CURRENT TENANT</span>
                <strong>{tenantName}</strong>
              </div>
            )}
          </div>

          {!connected ? (
            <ConnectionPanel
              keyInput={keyInput}
              setKeyInput={setKeyInput}
              onConnect={connect}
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
                  busy={busy}
                  onCreate={createTenant}
                  onSelect={chooseTenant}
                />
              )}
              {page === "keys" && (
                <KeysPage
                  tenant={selectedTenant}
                  keys={keys}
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
                  busy={busy}
                  onCreateUpstream={createUpstream}
                  onCreateRoute={createRoute}
                  onUpdateUpstreamWeight={updateUpstreamWeight}
                  onSwitchBlueGreen={switchBlueGreen}
                  onGoTenants={() => setPage("tenants")}
                />
              )}
              {page === "analytics" && (
                <AnalyticsPage
                  tenant={selectedTenant}
                  analytics={analytics}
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
          <footer className="content-footer">
            <span>
              Nexus Gateway <span className="footer-divider">·</span> Operational console
            </span>
            <span>Admin credentials stay in this tab’s memory.</span>
          </footer>
        </main>
      </div>

      {busy && (
        <div className="busy-indicator" aria-live="polite">
          <LoaderCircle size={15} className="spin" /> Updating gateway…
        </div>
      )}
    </div>
  );
}

function ConnectionPanel({
  keyInput,
  setKeyInput,
  onConnect,
  connecting,
}: {
  keyInput: string;
  setKeyInput: (value: string) => void;
  onConnect: (event: FormEvent<HTMLFormElement>) => void;
  connecting: boolean;
}) {
  return (
    <section className="connect-layout">
      <div className="connect-card">
        <div className="connect-symbol">
          <LockKeyhole size={21} />
        </div>
        <div className="eyebrow">SECURE ADMIN SESSION</div>
        <h2>Connect to your gateway</h2>
        <p>
          Use your administrator key to load tenant configuration and operational data. The key is
          held only in this page’s memory.
        </p>
        <form onSubmit={onConnect} className="connect-form">
          <label htmlFor="admin-key">Administrator key</label>
          <div className="input-with-icon">
            <KeyRound size={16} />
            <input
              id="admin-key"
              type="password"
              autoComplete="off"
              placeholder="Paste key from your local .env"
              value={keyInput}
              onChange={(event) => setKeyInput(event.target.value)}
              required
            />
          </div>
          <button className="button button-primary button-wide" type="submit" disabled={connecting}>
            {connecting ? (
              <>
                <LoaderCircle size={16} className="spin" /> Connecting…
              </>
            ) : (
              <>
                Connect securely <ArrowUpRight size={16} />
              </>
            )}
          </button>
        </form>
        <div className="connect-footnote">
          <ShieldCheck size={15} /> Sent only to your local gateway through the development proxy.
        </div>
      </div>
      <div className="connect-aside">
        <div className="connect-aside-kicker">CONTROL PLANE / LOCAL</div>
        <h3>
          One clear view
          <br />
          of your traffic.
        </h3>
        <p>
          Manage tenant access, route traffic, and understand service behavior without leaving the
          control room.
        </p>
        <div className="connect-aside-meta">
          <span>
            <span className="system-dot system-dot-muted" /> Gateway API base
          </span>
          <code>{gatewayEndpoint}</code>
        </div>
      </div>
    </section>
  );
}

function Panel({
  title,
  subtitle,
  action,
  children,
  className = "",
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`panel ${className}`}>
      <div className="panel-heading">
        <div>
          <h2>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function MetricCard({
  label,
  value,
  detail,
  icon: Icon,
  tone = "blue",
}: {
  label: string;
  value: string;
  detail: string;
  icon: typeof Activity;
  tone?: "blue" | "green" | "amber" | "slate";
}) {
  return (
    <article className="metric-card">
      <div className="metric-topline">
        <span>{label}</span>
        <span className={`metric-icon metric-icon-${tone}`}>
          <Icon size={17} />
        </span>
      </div>
      <div className="metric-value">{value}</div>
      <div className="metric-detail">{detail}</div>
      <div className={`metric-accent metric-accent-${tone}`} />
    </article>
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
    .slice(0, 5);
  const maxRouteCount = Math.max(1, ...byRoute.map(([, count]) => count));
  const recentLogs = logs.slice(0, 5);
  const dependencies = [
    { label: "PostgreSQL", value: readiness?.database ?? "unknown" },
    { label: "Redis", value: readiness?.redis ?? "unknown" },
    { label: "RabbitMQ", value: readiness?.rabbitmq ?? "unknown" },
  ];

  return (
    <>
      <div className="metric-grid">
        <MetricCard
          label="Requests handled"
          value={compactNumber(metrics?.total ?? 0)}
          detail="Since gateway process started"
          icon={Activity}
          tone="blue"
        />
        <MetricCard
          label="Success rate"
          value={`${successRate}%`}
          detail={`${compactNumber(metrics?.successful ?? 0)} successful responses`}
          icon={ArrowUpRight}
          tone="green"
        />
        <MetricCard
          label="P95 latency"
          value={`${(metrics?.p95LatencyMs ?? 0).toFixed(0)} ms`}
          detail={`Avg. ${(metrics?.averageLatencyMs ?? 0).toFixed(1)} ms`}
          icon={Gauge}
          tone="amber"
        />
        <MetricCard
          label="Upstream failures"
          value={compactNumber(metrics?.upstreamFailures ?? 0)}
          detail={`${metrics?.rateLimitRejections ?? 0} rate-limit rejections`}
          icon={AlertTriangle}
          tone="slate"
        />
      </div>

      <div className="overview-grid">
        <Panel
          title="Traffic by route"
          subtitle="Most active paths · current process"
          className="traffic-panel"
        >
          {byRoute.length ? (
            <div className="route-bars">
              {byRoute.map(([path, count], index) => (
                <div className="route-bar-row" key={path}>
                  <div className="route-bar-label">
                    <span className={`route-bar-index route-bar-index-${index + 1}`}>
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <code>{path}</code>
                    <strong>{compactNumber(count)}</strong>
                  </div>
                  <div className="bar-track">
                    <span style={{ width: `${Math.max(4, (count / maxRouteCount) * 100)}%` }} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState
              icon={Activity}
              title="No gateway traffic yet"
              detail="Send a tenant request through a configured route to populate live counters."
            />
          )}
          <div className="panel-footnote">
            <span className="live-pulse" /> Counters reset when the gateway process restarts.
          </div>
        </Panel>

        <Panel
          title="System health"
          subtitle="Dependency readiness and routing posture"
          className="health-panel"
        >
          <div className="dependency-list">
            {dependencies.map(({ label, value }) => (
              <div className="dependency-row" key={label}>
                <span className="dependency-icon">
                  {label === "PostgreSQL" ? (
                    <Server size={16} />
                  ) : label === "Redis" ? (
                    <Zap size={16} />
                  ) : (
                    <Activity size={16} />
                  )}
                </span>
                <span className="dependency-name">{label}</span>
                <StatusBadge
                  label={
                    value === "ready"
                      ? "Operational"
                      : value === "unknown"
                        ? "Unknown"
                        : "Unavailable"
                  }
                  tone={value === "ready" ? "good" : value === "unknown" ? "neutral" : "bad"}
                />
              </div>
            ))}
          </div>
          <div className="health-divider" />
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
          <button className="text-button" onClick={() => onNavigate("guardrails")}>
            View resilience posture <ArrowUpRight size={14} />
          </button>
        </Panel>
      </div>

      <div className="overview-grid overview-grid-lower">
        <Panel
          title="Recent requests"
          subtitle={
            tenant
              ? `Persisted activity for ${tenant.name}`
              : "Choose a tenant to inspect persisted activity"
          }
          action={
            <button className="text-button" onClick={() => onNavigate("analytics")}>
              View analytics <ArrowUpRight size={14} />
            </button>
          }
          className="requests-panel"
        >
          {!tenant ? (
            <EmptyState
              icon={Users}
              title="Select a tenant"
              detail="Tenant request logs are scoped. Select one in the top bar or create a tenant to get started."
              action={
                <button className="button button-small button-outline" onClick={onConnectTenant}>
                  Manage tenants
                </button>
              }
            />
          ) : recentLogs.length ? (
            <RequestTable logs={recentLogs} compact />
          ) : (
            <EmptyState
              icon={Clock3}
              title="Nothing recorded yet"
              detail="Authenticated tenant traffic will appear here after it passes through a gateway route."
            />
          )}
        </Panel>
        <Panel
          title="Tenant snapshot"
          subtitle={tenant ? tenant.slug : "No tenant selected"}
          className="snapshot-panel"
        >
          {tenant ? (
            <div className="snapshot-content">
              <div className="snapshot-total">
                <strong>{compactNumber(analytics?.total ?? 0)}</strong>
                <span>persisted requests</span>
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
                  <i className="legend-dot legend-success" /> Successful{" "}
                  <strong>{analytics?.successful ?? 0}</strong>
                </span>
                <span>
                  <i className="legend-dot legend-error" /> Failed{" "}
                  <strong>{analytics?.failed ?? 0}</strong>
                </span>
              </div>
              <div className="snapshot-meta">
                <span>Tenant status</span>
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
              detail="Tenant-specific analytics will appear once you select a workspace."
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
  busy,
  onCreate,
  onSelect,
}: {
  tenants: Tenant[];
  activeTenantId: string;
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
        <Panel title="Create a tenant" subtitle="Provision an isolated customer workspace.">
          <form className="form-stack" onSubmit={submitCreate}>
            <Field label="Display name" hint="A name your team will recognize.">
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Northstar Labs"
                maxLength={200}
                required
              />
            </Field>
            <Field label="Slug" hint="Lowercase letters, numbers, and hyphens.">
              <input
                value={slug}
                onChange={(event) =>
                  setSlug(event.target.value.replace(/[^a-zA-Z0-9-]/g, "").toLowerCase())
                }
                placeholder="northstar-labs"
                pattern="[a-z0-9-]+"
                required
              />
            </Field>
            <button className="button button-primary" type="submit" disabled={busy}>
              <Plus size={16} /> Create tenant
            </button>
          </form>
        </Panel>
        <Panel title="Tenant directory" subtitle="A server-wide view of configured workspaces.">
          <div className="directory-count">
            <strong>{tenants.length}</strong>
            <span>tenant{tenants.length === 1 ? "" : "s"} configured</span>
          </div>
          <div className="inline-note">
            <Shield size={15} /> The directory is loaded from PostgreSQL when you connect and
            refresh.
          </div>
        </Panel>
      </div>

      <Panel
        title="Gateway tenants"
        subtitle={`${tenants.length} tenant${tenants.length === 1 ? "" : "s"} in this workspace`}
      >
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
                    {item.slug} <i>·</i> {item.id}
                  </span>
                </div>
                <StatusBadge
                  label={item.active ? "Active" : "Paused"}
                  tone={item.active ? "good" : "warning"}
                />
                <span className="tenant-created">{dateLabel(item.createdAt)}</span>
                <ArrowUpRight size={16} className="tenant-open-icon" />
              </button>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={Users}
            title="No tenants in this browser yet"
            detail="Create one above, or add an existing tenant by ID."
          />
        )}
      </Panel>
    </>
  );
}

function KeysPage({
  tenant,
  keys,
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
  busy: boolean;
  newKey: NewApiKey | null;
  onCreate: (name: string) => Promise<void>;
  onRevoke: (id: string) => Promise<void>;
  onTest: (secret: string) => Promise<void>;
  onDismissSecret: () => void;
  onGoTenants: () => void;
}) {
  const [name, setName] = useState("");
  const [testSecret, setTestSecret] = useState("");
  const activeKeys = keys.filter((key) => !key.revokedAt);

  if (!tenant) return <TenantRequired feature="API key management" onGoTenants={onGoTenants} />;

  return (
    <>
      <div className="content-grid content-grid-aside">
        <Panel title="Issue a credential" subtitle={`New key for ${tenant.name}`}>
          <form
            className="form-stack"
            onSubmit={(event) => {
              event.preventDefault();
              void onCreate(name.trim());
              setName("");
            }}
          >
            <Field label="Key name" hint="Use a service or environment name.">
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. production-api"
                maxLength={200}
              />
            </Field>
            <button className="button button-primary" type="submit" disabled={busy}>
              <Plus size={16} /> Create API key
            </button>
          </form>
          <div className="inline-note">
            <LockKeyhole size={15} /> The secret is returned once. Store it in your application’s
            secret manager.
          </div>
        </Panel>
        <Panel title="Verify a key" subtitle="Check a tenant credential against the live gateway.">
          <form
            className="form-stack"
            onSubmit={(event) => {
              event.preventDefault();
              void onTest(testSecret.trim());
            }}
          >
            <Field label="Tenant API key">
              <input
                type="password"
                autoComplete="off"
                value={testSecret}
                onChange={(event) => setTestSecret(event.target.value)}
                placeholder="ngw_live_…"
                required
              />
            </Field>
            <button className="button button-outline" type="submit" disabled={busy}>
              <ShieldCheck size={16} /> Verify key
            </button>
          </form>
        </Panel>
      </div>

      <Panel
        title="Credentials"
        subtitle={`${activeKeys.length} active · ${keys.length - activeKeys.length} revoked`}
      >
        {keys.length ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Credential</th>
                  <th>Prefix</th>
                  <th>Created</th>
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
                    <td>{dateLabel(key.createdAt)}</td>
                    <td>{dateLabel(key.lastUsedAt)}</td>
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
                      {!key.revokedAt && (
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
            detail="Create a key to authenticate requests for this tenant."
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
              <X size={18} />
            </button>
            <div className="modal-icon">
              <KeyRound size={20} />
            </div>
            <div className="eyebrow">ONE-TIME SECRET</div>
            <h2 id="secret-title">Copy this API key now</h2>
            <p>Nexus stores only a hash. This is the only time the complete key will be visible.</p>
            <div className="secret-value">
              <code>{newKey.secret}</code>
              <CopyButton value={newKey.secret} />
            </div>
            <div className="modal-warning">
              <AlertTriangle size={16} /> Keep it private. Do not put it in source control or
              screenshots.
            </div>
            <button className="button button-primary button-wide" onClick={onDismissSecret}>
              I’ve saved the key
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
  busy,
  onCreateUpstream,
  onCreateRoute,
  onUpdateUpstreamWeight,
  onSwitchBlueGreen,
  onGoTenants,
}: {
  tenant: Tenant | undefined;
  upstreams: Upstream[];
  routes: GatewayRoute[];
  busy: boolean;
  onCreateUpstream: (input: {
    name: string;
    baseUrl: string;
    healthCheckPath: string;
    weight: number;
    timeoutMs: number;
  }) => Promise<void>;
  onCreateRoute: (input: {
    name: string;
    publicPath: string;
    methods: string[];
    upstreamIds: string[];
    balancingStrategy: string;
    retryCount: number;
    requireRequestSignature: boolean;
  }) => Promise<void>;
  onUpdateUpstreamWeight: (upstreamId: string, weight: number) => Promise<void>;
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
  const [activeUpstreamSelections, setActiveUpstreamSelections] = useState<Record<string, string>>({});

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
    void onCreateRoute({
      name: routeName.trim(),
      publicPath: publicPath.startsWith("/") ? publicPath.trim() : `/${publicPath.trim()}`,
      methods,
      upstreamIds,
      balancingStrategy,
      retryCount: Number(retryCount),
      requireRequestSignature,
    });
    setRouteName("");
    setPublicPath("");
    setMethods(["GET"]);
    setUpstreamIds([]);
    setBalancingStrategy("ROUND_ROBIN");
    setRetryCount("0");
    setRequireRequestSignature(false);
  }

  function toggleMethod(method: string) {
    setMethods((current) =>
      current.includes(method) ? current.filter((value) => value !== method) : [...current, method],
    );
  }

  return (
    <>
      <div className="content-grid content-grid-equal">
        <Panel title="Register an upstream" subtitle="Add an origin service to this tenant.">
          <form className="form-stack" onSubmit={submitUpstream}>
            <Field label="Service name">
              <input
                value={upstreamName}
                onChange={(event) => setUpstreamName(event.target.value)}
                placeholder="catalog-api"
                required
              />
            </Field>
            <Field
              label="Base URL"
              hint="The gateway container must be able to reach this address."
            >
              <input
                type="url"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder="https://api.example.com"
                required
              />
            </Field>
            <Field label="Health check path" hint="A successful 2xx GET keeps this upstream eligible for traffic.">
              <input
                value={healthCheckPath}
                onChange={(event) => setHealthCheckPath(event.target.value)}
                placeholder="/health"
                pattern="\/[A-Za-z0-9._~\/-]*"
                required
              />
            </Field>
            <div className="form-row">
              <Field label="Traffic weight">
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={weight}
                  onChange={(event) => setWeight(event.target.value)}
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
                  required
                />
              </Field>
            </div>
            <button className="button button-primary" type="submit" disabled={busy}>
              <Plus size={16} /> Add upstream
            </button>
          </form>
        </Panel>
        <Panel title="Publish a route" subtitle="Map a public path to one or more upstreams.">
          <form className="form-stack" onSubmit={submitRoute}>
            <div className="form-row">
              <Field label="Route name">
                <input
                  value={routeName}
                  onChange={(event) => setRouteName(event.target.value)}
                  placeholder="Public catalog"
                  required
                />
              </Field>
              <Field label="Public path">
                <input
                  value={publicPath}
                  onChange={(event) => setPublicPath(event.target.value)}
                  placeholder="/v1/catalog"
                  required
                />
              </Field>
            </div>
            <Field label="Allowed methods">
              <div className="method-picker">
                {["GET", "POST", "PUT", "PATCH", "DELETE"].map((method) => (
                  <button
                    type="button"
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
              <Field label="Traffic strategy">
                <select
                  value={balancingStrategy}
                  onChange={(event) => setBalancingStrategy(event.target.value)}
                >
                  <option value="ROUND_ROBIN">Round robin</option>
                  <option value="WEIGHTED_ROUND_ROBIN">Weighted round robin</option>
                  <option value="LEAST_CONNECTIONS">Least connections</option>
                  <option value="CANARY">Canary by upstream weight</option>
                  <option value="BLUE_GREEN">Blue-green deployment</option>
                  <option value="STICKY_SESSION">Sticky sessions</option>
                </select>
              </Field>
              <Field label="Retry count" hint="Bodyless GET/HEAD/OPTIONS only, up to 5 attempts.">
                <input
                  type="number"
                  min="0"
                  max="5"
                  value={retryCount}
                  onChange={(event) => setRetryCount(event.target.value)}
                  required
                />
              </Field>
            </div>
            <label className="flex items-start gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={requireRequestSignature}
                onChange={(event) => setRequireRequestSignature(event.target.checked)}
              />
              <span>
                <strong>Require signed requests</strong>
                <small className="block">Require timestamped HMAC signatures made with the tenant API key.</small>
              </span>
            </label>
            <Field
              label="Upstream targets"
              hint="Select multiple targets to enable load balancing."
            >
              {upstreams.length ? (
                <div className="upstream-picker">
                  {upstreams.map((upstream) => (
                    <label className="upstream-option" key={upstream.id}>
                      <input
                        type="checkbox"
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
                <div className="subtle-empty">Add an upstream before publishing a route.</div>
              )}
            </Field>
            <button
              className="button button-primary"
              type="submit"
              disabled={
                busy ||
                !upstreamIds.length ||
                !methods.length ||
                (["CANARY", "BLUE_GREEN"].includes(balancingStrategy) && upstreamIds.length < 2)
              }
            >
              <RouteIcon size={16} /> Publish route
            </button>
          </form>
        </Panel>
      </div>

      <Panel
        title="Configured routes"
        subtitle={`${routes.length} route${routes.length === 1 ? "" : "s"} · ${tenant.name}`}
      >
        {routes.length ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Route</th>
                  <th>Public path</th>
                  <th>Methods</th>
                  <th>Targets</th>
                  <th>Traffic policy</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {routes.map((route) => (
                  <tr key={route.id}>
                    <td>
                      <div className="table-primary">{route.name}</div>
                      <div className="table-secondary">{route.id}</div>
                    </td>
                    <td>
                      <code className="path-code">{route.publicPath}</code>
                    </td>
                    <td>
                      <div className="method-list">
                        {route.methods.map((method) => (
                          <span key={method}>{method}</span>
                        ))}
                      </div>
                    </td>
                    <td>
                      {route.upstreamIds.length || (route.upstreamId ? 1 : 0)} upstream
                      {(route.upstreamIds.length || (route.upstreamId ? 1 : 0)) === 1 ? "" : "s"}
                    </td>
                    <td>
                      <div className="table-primary">
                        {route.balancingStrategy.replaceAll("_", " ")}
                      </div>
                      <div className="table-secondary">
                        {route.retryCount} retries
                        {route.requireRequestSignature ? " · signed requests" : ""}
                      </div>
                    </td>
                    <td>
                      <div className="route-deployment-status">
                        <StatusBadge
                          label={route.active ? "Active" : "Paused"}
                          tone={route.active ? "good" : "warning"}
                        />
                        {route.balancingStrategy === "BLUE_GREEN" && (() => {
                          const targetIds = route.upstreamIds.length
                            ? route.upstreamIds
                            : route.upstreamId
                              ? [route.upstreamId]
                              : [];
                          const activeId = activeUpstreamSelections[route.id] ??
                            route.activeUpstreamId ??
                            targetIds[0] ??
                            "";
                          return (
                            <form
                              className="mt-2 flex flex-wrap items-center gap-2"
                              onSubmit={(event) => {
                                event.preventDefault();
                                if (activeId) void onSwitchBlueGreen(route.id, activeId);
                              }}
                            >
                              <select
                                aria-label={`Active deployment for ${route.name}`}
                                className="min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm"
                                value={activeId}
                                onChange={(event) => setActiveUpstreamSelections((current) => ({
                                  ...current,
                                  [route.id]: event.target.value,
                                }))}
                              >
                                {upstreams
                                  .filter((upstream) => targetIds.includes(upstream.id))
                                  .map((upstream) => (
                                    <option key={upstream.id} value={upstream.id}>
                                      {upstream.name}
                                    </option>
                                  ))}
                              </select>
                              <button className="button button-outline button-small" type="submit" disabled={busy}>
                                Switch
                              </button>
                            </form>
                          );
                        })()}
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
            detail="Add an upstream, choose a public path, and publish your first route above."
          />
        )}
      </Panel>

      <Panel
        title="Upstream services"
        subtitle={`${upstreams.length} configured target${upstreams.length === 1 ? "" : "s"}`}
      >
        {upstreams.length ? (
          <div className="upstream-grid">
            {upstreams.map((upstream) => (
              <article className="upstream-card" key={upstream.id}>
                <div className="upstream-card-top">
                  <span className="upstream-service-icon">
                    <Server size={17} />
                  </span>
                  <StatusBadge
                    label={upstream.healthy ? "Healthy" : "Unhealthy"}
                    tone={upstream.healthy ? "good" : "bad"}
                  />
                </div>
                <h3>{upstream.name}</h3>
                <code className="upstream-url">{upstream.baseUrl}</code>
                <div className="upstream-card-meta">
                  <span>
                    Weight <strong>{upstream.weight}</strong>
                  </span>
                  <span>
                    Timeout <strong>{upstream.timeoutMs} ms</strong>
                  </span>
                </div>
                <form
                  className="mt-3 flex flex-wrap items-end gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const form = new FormData(event.currentTarget);
                    const nextWeight = Number(form.get("weight"));
                    if (Number.isInteger(nextWeight) && nextWeight >= 1 && nextWeight <= 100) {
                      void onUpdateUpstreamWeight(upstream.id, nextWeight);
                    }
                  }}
                >
                  <label>
                    Canary weight
                    <input
                      key={`${upstream.id}-${upstream.weight}`}
                      name="weight"
                      type="number"
                      min="1"
                      max="100"
                      step="1"
                      defaultValue={upstream.weight}
                      aria-label={`Canary weight for ${upstream.name}`}
                      required
                    />
                  </label>
                  <button className="button button-outline button-small" type="submit" disabled={busy}>
                    Save weight
                  </button>
                </form>
                <div className="upstream-breaker">
                  <span>Circuit</span>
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
              </article>
            ))}
          </div>
        ) : (
          <EmptyState
            icon={Server}
            title="No upstream services"
            detail="Register one or more origins to make routes available."
          />
        )}
      </Panel>
    </>
  );
}

function AnalyticsPage({
  tenant,
  analytics,
  logs,
  metrics,
  onGoTenants,
}: {
  tenant: Tenant | undefined;
  analytics: Analytics | null;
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
      <div className="analytics-summary">
        <MetricCard
          label="Persisted requests"
          value={compactNumber(analytics?.total ?? 0)}
          detail="Stored for this tenant"
          icon={Activity}
          tone="blue"
        />
        <MetricCard
          label="Successful"
          value={compactNumber(analytics?.successful ?? 0)}
          detail="2xx and 3xx responses"
          icon={Check}
          tone="green"
        />
        <MetricCard
          label="Failed"
          value={compactNumber(analytics?.failed ?? 0)}
          detail="4xx and 5xx responses"
          icon={AlertTriangle}
          tone="amber"
        />
        <MetricCard
          label="P95 latency"
          value={`${(analytics?.p95LatencyMs ?? 0).toFixed(0)} ms`}
          detail={`Average ${(analytics?.averageLatencyMs ?? 0).toFixed(1)} ms`}
          icon={Gauge}
          tone="slate"
        />
      </div>
      <div className="content-grid content-grid-equal">
        <BreakdownPanel
          title="Requests by route"
          icon={RouteIcon}
          entries={routeBreakdown}
          empty="Routes will appear after authenticated requests pass through the gateway."
        />
        <BreakdownPanel
          title="Response codes"
          icon={Activity}
          entries={statusBreakdown}
          empty="No response codes recorded yet."
        />
        <BreakdownPanel
          title="Methods"
          icon={ArrowUpRight}
          entries={methodBreakdown}
          empty="No HTTP methods recorded yet."
        />
        <Panel title="Process counters" subtitle="In-memory telemetry across all tenants">
          <div className="process-counters">
            <div>
              <span>Rate-limit rejections</span>
              <strong>{metrics?.rateLimitRejections ?? 0}</strong>
            </div>
            <div>
              <span>Upstream failures</span>
              <strong>{metrics?.upstreamFailures ?? 0}</strong>
            </div>
            <div>
              <span>Requests by tenant</span>
              <strong>{metrics?.byTenant[tenant.id] ?? 0}</strong>
            </div>
          </div>
          <div className="inline-note">
            <Activity size={15} /> Process counters are reset when the gateway restarts; tenant
            analytics are persisted.
          </div>
        </Panel>
      </div>
      <Panel title="Request log" subtitle={`Most recent ${logs.length} records · ${tenant.name}`}>
        {logs.length ? (
          <RequestTable logs={logs} />
        ) : (
          <EmptyState
            icon={Clock3}
            title="No request records yet"
            detail="Once an API key is used against a configured route, records will be available here."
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
    return <TenantRequired feature="Gateway request logs" onGoTenants={onGoTenants} />;
  }

  const normalizedSearch = search.trim().toLowerCase();
  const filtered = logs.filter((log) => {
    const matchesText = !normalizedSearch ||
      `${log.method} ${log.route} ${log.statusCode}`.toLowerCase().includes(normalizedSearch);
    const matchesOutcome = outcome === "all" ||
      (outcome === "failed" ? log.statusCode >= 400 : log.statusCode < 400);
    return matchesText && matchesOutcome;
  });
  const successful = logs.filter((log) => log.statusCode < 400).length;
  const failed = logs.length - successful;

  return (
    <div className="space-y-5">
      <div className="grid gap-3 md:grid-cols-3">
        <MetricCard
          label="Recent requests"
          value={compactNumber(logs.length)}
          detail="Most recent persisted records"
          icon={Activity}
          tone="blue"
        />
        <MetricCard
          label="Successful"
          value={compactNumber(successful)}
          detail="2xx and 3xx responses"
          icon={Check}
          tone="green"
        />
        <MetricCard
          label="Failed"
          value={compactNumber(failed)}
          detail="4xx and 5xx responses"
          icon={AlertTriangle}
          tone={failed ? "amber" : "slate"}
        />
      </div>
      <Panel
        title="Gateway request log"
        subtitle={`${tenant.name} · latest ${logs.length} persisted requests`}
        className="space-y-4"
        action={
          <button className="button button-outline button-small" onClick={onRefresh} disabled={loading}>
            <RefreshCw size={15} className={loading ? "spin" : ""} />
            {loading ? "Refreshing" : "Refresh"}
          </button>
        }
      >
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-500">
            <Search size={16} aria-hidden="true" />
            <input
              aria-label="Search gateway logs"
              className="min-w-0 flex-1 border-0 bg-transparent text-sm text-slate-800 outline-none"
              placeholder="Search method, route, or status"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <select
            aria-label="Filter request outcome"
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
            value={outcome}
            onChange={(event) => setOutcome(event.target.value as typeof outcome)}
          >
            <option value="all">All outcomes</option>
            <option value="successful">Successful</option>
            <option value="failed">Failed</option>
          </select>
        </div>
        {error && <div className="notice notice-bad" role="alert">{error}</div>}
        {filtered.length ? (
          <RequestTable logs={filtered} />
        ) : (
          <EmptyState
            icon={FileText}
            title={logs.length ? "No matching requests" : "No request records yet"}
            detail={logs.length
              ? "Try changing the search or outcome filter."
              : "Requests appear here after traffic passes through a configured route."}
          />
        )}
        <div className="inline-note">
          <Activity size={15} /> Refreshes automatically every 10 seconds while this page is open.
        </div>
      </Panel>
    </div>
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
      title="Administrator activity"
      subtitle={`Most recent ${logs.length} events · newest first`}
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
      <div className="audit-toolbar">
        <label className="audit-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter action, target, or request ID"
            aria-label="Filter audit log"
          />
        </label>
        <span>{filteredLogs.length} shown</span>
      </div>

      {error && (
        <div className="notice notice-bad audit-error" role="alert">
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      )}

      {loading && !logs.length ? (
        <div className="audit-loading" role="status">
          <LoaderCircle size={16} className="spin" /> Loading administrator activity…
        </div>
      ) : filteredLogs.length ? (
        <div className="table-wrap">
          <table className="data-table audit-table">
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
                    <div className="table-secondary">{log.targetId ?? "Global action"}</div>
                  </td>
                  <td>
                    {log.tenantId ? (
                      <code className="audit-id">{log.tenantId}</code>
                    ) : (
                      "All tenants"
                    )}
                  </td>
                  <td>{log.requestId ? <code className="audit-id">{log.requestId}</code> : "—"}</td>
                  <td>{dateLabel(log.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          icon={ClipboardList}
          title={logs.length ? "No matching events" : "No administrator events yet"}
          detail={
            logs.length
              ? "Try a different search term."
              : "Successful tenant, key, route, upstream, and limit changes will appear here."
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
      <div className="metric-grid">
        <MetricCard
          label="Broker connection"
          value={status ? (connected ? "Connected" : "Offline") : "—"}
          detail={
            status?.managementAvailable
              ? "AMQP and management API responding"
              : "Server-side connection health"
          }
          icon={Activity}
          tone={connected ? "green" : "slate"}
        />
        <MetricCard
          label="Pending outbox"
          value={compactNumber(status?.pendingOutbox ?? 0)}
          detail="Durable events awaiting broker confirmation"
          icon={Clock3}
          tone="blue"
        />
        <MetricCard
          label="Processing failures"
          value={compactNumber(status?.processingFailures ?? 0)}
          detail="Failed consumer attempts, cumulative"
          icon={AlertTriangle}
          tone="amber"
        />
        <MetricCard
          label="Retries"
          value={compactNumber(status?.retries ?? 0)}
          detail="Confirmed retry deliveries"
          icon={RefreshCw}
          tone="slate"
        />
        <MetricCard
          label="Dead-letter ready"
          value={compactNumber(status?.deadLetterReadyMessages ?? 0)}
          detail="Messages waiting in dead-letter queues"
          icon={LockKeyhole}
          tone={status?.deadLetterReadyMessages ? "amber" : "green"}
        />
      </div>

      <Panel
        title="Queue activity"
        subtitle="Ready, unacknowledged, and active consumer counts from RabbitMQ"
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
        {error && (
          <div className="notice notice-bad audit-error" role="alert">
            <AlertTriangle size={15} />
            <span>{error}</span>
          </div>
        )}
        {status && !status.managementAvailable && (
          <div className="queue-notice" role="status">
            <span className={`system-dot ${connected ? "system-dot-warn" : "system-dot-bad"}`} />
            {connected
              ? "The broker is connected, but queue metrics are unavailable."
              : "RabbitMQ is disconnected. Events remain in PostgreSQL until the broker reconnects."}
          </div>
        )}
        {loading && !status ? (
          <div className="audit-loading" role="status">
            <LoaderCircle size={16} className="spin" /> Loading RabbitMQ metrics…
          </div>
        ) : status?.queues.length ? (
          <div className="table-wrap">
            <table className="data-table queue-table">
              <thead>
                <tr>
                  <th>Queue</th>
                  <th>Ready</th>
                  <th>Unacknowledged</th>
                  <th>Consumers</th>
                  <th>State</th>
                </tr>
              </thead>
              <tbody>
                {status.queues.map((queue) => (
                  <tr key={queue.name}>
                    <td><code className="queue-name">{queue.name}</code></td>
                    <td>{compactNumber(queue.messagesReady)}</td>
                    <td>{compactNumber(queue.messagesUnacknowledged)}</td>
                    <td>{queue.consumers}</td>
                    <td>
                      <StatusBadge
                        label={queue.consumers ? "Consuming" : queue.messagesReady ? "Waiting" : "Idle"}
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
            title={status?.managementAvailable ? "No queues reported" : "Queue metrics unavailable"}
            detail={
              status?.managementAvailable
                ? "The RabbitMQ management API returned no monitored queues."
                : "Check the broker connection and management API permissions."
            }
          />
        )}
        <div className="panel-footnote">
          <span className="live-pulse" /> Refreshes every 10 seconds. Broker credentials are never sent to this page.
        </div>
      </Panel>
    </>
  );
}

function GuardrailsPage({
  tenant,
  policy,
  upstreams,
  metrics,
  busy,
  onSave,
  onGoTenants,
}: {
  tenant: Tenant | undefined;
  policy: RateLimitPolicy | null;
  upstreams: Upstream[];
  metrics: Metrics | null;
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
        <Panel
          title="Tenant request budget"
          subtitle="The first matching request policy is applied per tenant API key."
        >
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
                  onChange={(event) => setWindowSec(event.target.value)}
                  required
                />
              </Field>
            </div>
            <div className="policy-preview">
              <Gauge size={17} />
              <span>
                Up to <strong>{requests || "—"} requests</strong> every{" "}
                <strong>{windowSec || "—"} seconds</strong> per API key.
              </span>
            </div>
            <button className="button button-primary" type="submit" disabled={busy}>
              <ShieldCheck size={16} /> Save request budget
            </button>
          </form>
          <div className="inline-note">
            <AlertTriangle size={15} /> If no custom policy is set, the gateway default is 100
            requests per 60 seconds.
          </div>
        </Panel>

        <Panel title="Resilience signals" subtitle="Live counters from this gateway process.">
          <div className="resilience-total-grid">
            <div className="resilience-total">
              <span className="metric-icon metric-icon-amber">
                <AlertTriangle size={17} />
              </span>
              <strong>{metrics?.rateLimitRejections ?? 0}</strong>
              <span>Rate limited</span>
            </div>
            <div className="resilience-total">
              <span className="metric-icon metric-icon-slate">
                <Activity size={17} />
              </span>
              <strong>{metrics?.upstreamFailures ?? 0}</strong>
              <span>Upstream errors</span>
            </div>
          </div>
          <div className="policy-source">
            <span>Applied policy</span>
            <strong>{policy?.name ?? "Gateway default"}</strong>
            <small>
              {policy?.source ??
                `${policy?.requests ?? 100} requests / ${policy?.windowSec ?? 60}s`}
            </small>
          </div>
        </Panel>
      </div>

      <Panel
        title="Circuit breakers"
        subtitle="An open circuit temporarily stops sending requests to a failing upstream."
      >
        {upstreams.length ? (
          <div className="breaker-list">
            {upstreams.map((upstream) => {
              const isOpen = upstream.circuitState === "OPEN";
              const isHalfOpen = upstream.circuitState === "HALF_OPEN";
              return (
                <div className="breaker-row" key={upstream.id}>
                  <div
                    className={`breaker-state-icon ${isOpen ? "breaker-open" : isHalfOpen ? "breaker-half" : "breaker-closed"}`}
                  >
                    {isOpen ? (
                      <X size={16} />
                    ) : isHalfOpen ? (
                      <RefreshCw size={16} />
                    ) : (
                      <Check size={16} />
                    )}
                  </div>
                  <div className="breaker-main">
                    <strong>{upstream.name}</strong>
                    <span>{upstream.baseUrl}</span>
                  </div>
                  <div className="breaker-availability">
                    <span>Traffic admission</span>
                    <strong>
                      {upstream.acceptingRequests ? "Accepting requests" : "Paused by circuit"}
                    </strong>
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
            title="No circuit states to report"
            detail="Add an upstream service; its breaker is closed until repeated failures are detected."
          />
        )}
        <div className="inline-note">
          <CircleHelp size={15} /> Breakers open automatically after repeated upstream failures and
          return to half-open after the recovery delay.
        </div>
      </Panel>
    </>
  );
}

function BreakdownPanel({
  title,
  icon: Icon,
  entries,
  empty,
}: {
  title: string;
  icon: typeof Activity;
  entries: [string, number][];
  empty: string;
}) {
  const max = Math.max(1, ...entries.map(([, count]) => count));
  return (
    <Panel title={title}>
      {entries.length ? (
        <div className="breakdown-list">
          {entries.slice(0, 6).map(([label, count]) => (
            <div className="breakdown-row" key={label}>
              <div className="breakdown-label">
                <Icon size={14} />
                <code>{label}</code>
                <strong>{compactNumber(count)}</strong>
              </div>
              <div className="bar-track">
                <span style={{ width: `${Math.max(4, (count / max) * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState icon={Icon} title="No data to chart" detail={empty} />
      )}
    </Panel>
  );
}

function RequestTable({ logs, compact = false }: { logs: RequestLog[]; compact?: boolean }) {
  return (
    <div className="table-wrap">
      <table className={`data-table request-table ${compact ? "request-table-compact" : ""}`}>
        <thead>
          <tr>
            <th>Request</th>
            <th>Response</th>
            <th>Latency</th>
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
              <td>{log.latencyMs} ms</td>
              <td>{dateLabel(log.createdAt)}</td>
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
        <Icon size={19} />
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
        <Users size={20} />
      </div>
      <div>
        <strong>Select a tenant first</strong>
        <p>{feature} is tenant-scoped. Create a tenant or choose one from the top bar.</p>
      </div>
      <button className="button button-primary" onClick={onGoTenants}>
        Go to tenants <ArrowUpRight size={15} />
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
        className="icon-button copy-button"
        aria-label="Copy API key"
        title="Copy API key"
        onClick={() => void copy()}
      >
        {copyState === "copied" ? <Check size={16} /> : <Copy size={16} />}
      </button>
      {copyState === "copied" && (
        <span className="copy-feedback" role="status">
          Copied
        </span>
      )}
      {copyState === "failed" && (
        <span className="copy-feedback copy-feedback-error" role="status">
          Select and copy manually
        </span>
      )}
    </>
  );
}

function AppRoot() {
  return <App />;
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Dashboard root element was not found.");
}
const root = createRoot(rootElement);
root.render(<AppRoot />);

if (import.meta.hot) {
  import.meta.hot.dispose(() => root.unmount());
}
