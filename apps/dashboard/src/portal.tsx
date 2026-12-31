import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  LogOut,
  RefreshCw,
  RotateCw,
  Terminal,
  X,
} from "lucide-react";
import { CurlHelperModal, TrendChart, type AnalyticsBucket } from "./components.js";
import { gatewayApiUrl } from "./dashboard.js";

export interface TenantProfile {
  tenantId: string;
  tenantSlug: string;
  apiKeyId: string;
}

interface TenantRoute {
  id: string;
  name: string;
  publicPath: string;
  methods: string[];
  balancingStrategy: string;
  retryCount: number;
  requireRequestSignature: boolean;
  cacheTtlSeconds: number;
  active: boolean;
}

interface TenantKey {
  id: string;
  name: string | null;
  prefix: string;
  revokedAt: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
  createdAt: string;
}

interface TenantAnalytics {
  total: number;
  successful: number;
  failed: number;
  averageLatencyMs: number;
  p95LatencyMs: number;
  timeseries: AnalyticsBucket[];
}

interface TenantLog {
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

type RangeKey = "1h" | "24h" | "7d" | "all";

async function tenantRequest<T>(path: string, apiKey: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("x-api-key", apiKey);
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(gatewayApiUrl("/api", path), { ...init, headers });
  const payload = (await response.json()) as {
    success: boolean;
    data: T;
    error?: { message?: string };
  };
  if (!response.ok || !payload.success) {
    throw new Error(payload.error?.message ?? `Request failed (${response.status})`);
  }
  return payload.data;
}

function rangeStartIso(range: RangeKey): string | undefined {
  const now = Date.now();
  if (range === "1h") return new Date(now - 3_600_000).toISOString();
  if (range === "24h") return new Date(now - 24 * 3_600_000).toISOString();
  if (range === "7d") return new Date(now - 7 * 24 * 3_600_000).toISOString();
  return undefined;
}

function formatDate(value?: string | null): string {
  if (!value) return "Never";
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? "—"
    : new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(d);
}

export function ConsumerPortal({
  apiKey,
  profile,
  onApiKeyRotated,
  onDisconnect,
}: {
  apiKey: string;
  profile: TenantProfile;
  onApiKeyRotated: (newSecret: string, nextProfile: TenantProfile) => void;
  onDisconnect: () => void;
}) {
  const [range, setRange] = useState<RangeKey>("24h");
  const [routes, setRoutes] = useState<TenantRoute[]>([]);
  const [keys, setKeys] = useState<TenantKey[]>([]);
  const [policy, setPolicy] = useState<RateLimitPolicy | null>(null);
  const [analytics, setAnalytics] = useState<TenantAnalytics | null>(null);
  const [logs, setLogs] = useState<TenantLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [error, setError] = useState("");
  const [rotatedSecret, setRotatedSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [curlRoute, setCurlRoute] = useState<TenantRoute | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError("");
    const from = rangeStartIso(range);
    const analyticsPath = from
      ? `/tenant/analytics?${new URLSearchParams({ from })}`
      : "/tenant/analytics";
    try {
      const [nextRoutes, nextPolicy, nextAnalytics, nextLogs, nextKeys] = await Promise.all([
        tenantRequest<TenantRoute[]>("/tenant/routes", apiKey),
        tenantRequest<RateLimitPolicy>("/tenant/rate-limit", apiKey),
        tenantRequest<TenantAnalytics>(analyticsPath, apiKey),
        tenantRequest<TenantLog[]>("/tenant/request-logs", apiKey),
        tenantRequest<TenantKey[]>("/tenant/api-keys", apiKey),
      ]);
      setRoutes(nextRoutes);
      setPolicy(nextPolicy);
      setAnalytics(nextAnalytics);
      setLogs(nextLogs);
      setKeys(nextKeys);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tenant portal data.");
    } finally {
      setLoading(false);
    }
  }, [apiKey, range]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function rotateKey() {
    setRotating(true);
    setError("");
    try {
      const rotated = await tenantRequest<TenantKey & { secret: string }>(
        "/tenant/api-keys/rotate",
        apiKey,
        { method: "POST", body: "{}" },
      );
      setRotatedSecret(rotated.secret);
      onApiKeyRotated(rotated.secret, {
        tenantId: profile.tenantId,
        tenantSlug: profile.tenantSlug,
        apiKeyId: rotated.id,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not rotate API key.");
    } finally {
      setRotating(false);
    }
  }

  async function copyRotated() {
    if (!rotatedSecret) return;
    try {
      await navigator.clipboard.writeText(rotatedSecret);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  const publicBase = import.meta.env.VITE_API_URL?.trim() || "http://localhost:3000";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      <div className="panel">
        <div className="panel-heading">
          <div>
            <h2>Tenant portal · <code>{profile.tenantSlug}</code></h2>
            <p>Self-service view scoped strictly to your tenant credentials and traffic.</p>
          </div>
          <div className="row-actions">
            <span className="portal-badge">
              Limit: {policy?.requests ?? 100} req / {policy?.windowSec ?? 60}s
            </span>
            <button
              className="button button-outline button-small"
              onClick={() => void loadAll()}
              disabled={loading}
            >
              <RefreshCw size={13} className={loading ? "spin" : ""} /> Refresh
            </button>
            <button
              className="button button-primary button-small"
              onClick={() => void rotateKey()}
              disabled={rotating}
            >
              <RotateCw size={13} className={rotating ? "spin" : ""} /> Rotate my key
            </button>
            <button className="button button-outline button-small" onClick={onDisconnect}>
              <LogOut size={13} /> Sign out
            </button>
          </div>
        </div>
        {error && (
          <div className="notice notice-bad panel-alert" role="alert">
            <AlertTriangle size={14} /> <span>{error}</span>
          </div>
        )}
      </div>

      <section className="telemetry-strip" aria-label="Tenant metrics">
        <div className="telemetry-cell">
          <span className="telemetry-label">Requests ({range})</span>
          <div className="telemetry-value-row">
            <span className="telemetry-value">{analytics?.total ?? 0}</span>
          </div>
          <span className="telemetry-detail">Scoped to {profile.tenantSlug}</span>
        </div>
        <div className="telemetry-cell">
          <span className="telemetry-label">Successful</span>
          <div className="telemetry-value-row">
            <span className="telemetry-value telemetry-value-good">{analytics?.successful ?? 0}</span>
          </div>
          <span className="telemetry-detail">2xx / 3xx responses</span>
        </div>
        <div className="telemetry-cell">
          <span className="telemetry-label">Failed</span>
          <div className="telemetry-value-row">
            <span className={`telemetry-value ${(analytics?.failed ?? 0) > 0 ? "telemetry-value-warn" : ""}`}>
              {analytics?.failed ?? 0}
            </span>
          </div>
          <span className="telemetry-detail">4xx / 5xx responses</span>
        </div>
        <div className="telemetry-cell">
          <span className="telemetry-label">P95 latency</span>
          <div className="telemetry-value-row">
            <span className="telemetry-value">{(analytics?.p95LatencyMs ?? 0).toFixed(0)}</span>
            <span className="telemetry-unit">ms</span>
          </div>
          <span className="telemetry-detail">Mean {(analytics?.averageLatencyMs ?? 0).toFixed(1)} ms</span>
        </div>
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>Traffic trend</h2>
            <p>Request outcomes and average latency over time</p>
          </div>
          <div className="range-group" role="group" aria-label="Time range">
            {(["1h", "24h", "7d", "all"] as const).map((option) => (
              <button
                key={option}
                className={`range-button ${range === option ? "range-button-active" : ""}`}
                onClick={() => setRange(option)}
              >
                {option === "all" ? "All" : option}
              </button>
            ))}
          </div>
        </div>
        {analytics?.timeseries.length ? (
          <TrendChart buckets={analytics.timeseries} />
        ) : (
          <div className="panel-body">
            <span style={{ color: "var(--ink-3)", fontSize: "12.5px" }}>
              No traffic buckets recorded in this window.
            </span>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <h2>Available routes</h2>
            <p>{routes.length} active endpoint{routes.length === 1 ? "" : "s"}</p>
          </div>
        </div>
        <div className="table-wrap">
          {routes.length ? (
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Public path</th>
                  <th>Methods</th>
                  <th>Policy</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {routes.map((route) => (
                  <tr key={route.id}>
                    <td className="table-primary">{route.name}</td>
                    <td><code className="path-code">{route.publicPath}</code></td>
                    <td>
                      <div className="method-list">
                        {route.methods.map((method) => <span key={method}>{method}</span>)}
                      </div>
                    </td>
                    <td>
                      <div className="route-meta-tags">
                        <span className="meta-tag">{route.balancingStrategy.replaceAll("_", " ")}</span>
                        {route.requireRequestSignature && <span className="meta-tag">HMAC signed</span>}
                        {route.cacheTtlSeconds > 0 && <span className="meta-tag">cache {route.cacheTtlSeconds}s</span>}
                      </div>
                    </td>
                    <td className="table-action">
                      <button
                        className="button button-outline button-small"
                        onClick={() => setCurlRoute(route)}
                      >
                        <Terminal size={13} /> cURL
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="panel-body" style={{ color: "var(--ink-3)", fontSize: "12.5px" }}>
              No active routes published for your tenant yet.
            </div>
          )}
        </div>
      </section>

      <div className="content-grid content-grid-equal">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <h2>Your API keys</h2>
              <p>Only masked prefixes are exposed</p>
            </div>
          </div>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Prefix</th>
                  <th>Last used</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((key) => (
                  <tr key={key.id}>
                    <td>
                      <div className="table-primary">{key.name || "Unnamed"}</div>
                      {key.id === profile.apiKeyId && (
                        <div className="table-secondary">current session</div>
                      )}
                    </td>
                    <td><code className="key-prefix">{key.prefix}••••</code></td>
                    <td className="mono">{formatDate(key.lastUsedAt)}</td>
                    <td>
                      <span className={`status-badge ${key.revokedAt ? "status-bad" : "status-good"}`}>
                        <span /> {key.revokedAt ? "Revoked" : "Active"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <h2>Recent requests</h2>
              <p>Latest {logs.length} persisted calls</p>
            </div>
          </div>
          <div className="table-wrap">
            {logs.length ? (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Request</th>
                    <th>Status</th>
                    <th className="num">Latency</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.slice(0, 12).map((log) => (
                    <tr key={log.id}>
                      <td>
                        <div className="request-route">
                          <span className="method-tag">{log.method}</span>
                          <code>{log.route}</code>
                        </div>
                      </td>
                      <td>
                        <span
                          className={`status-badge ${log.statusCode < 400 ? "status-good" : log.statusCode < 500 ? "status-warning" : "status-bad"}`}
                        >
                          <span /> {log.statusCode}
                        </span>
                      </td>
                      <td className="num">{log.latencyMs} ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="panel-body" style={{ color: "var(--ink-3)", fontSize: "12.5px" }}>
                No requests logged yet.
              </div>
            )}
          </div>
        </section>
      </div>

      {curlRoute && (
        <CurlHelperModal
          route={curlRoute}
          baseUrl={publicBase}
          onClose={() => setCurlRoute(null)}
        />
      )}

      {rotatedSecret && (
        <div className="modal-backdrop" role="presentation">
          <section className="secret-modal" role="dialog" aria-modal="true" aria-labelledby="rotated-title">
            <button className="icon-button modal-close" onClick={() => setRotatedSecret(null)} aria-label="Close">
              <X size={15} />
            </button>
            <h2 id="rotated-title"><KeyRound size={15} style={{ verticalAlign: "-2px" }} /> New rotated API key</h2>
            <p>Your previous key has been revoked and this session now uses the new key. Save it now — it will not be shown again.</p>
            <div className="secret-value">
              <code>{rotatedSecret}</code>
              <button className="icon-button" onClick={() => void copyRotated()} aria-label="Copy new key">
                {copied ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </div>
            <button className="button button-primary button-wide" onClick={() => setRotatedSecret(null)}>
              Done
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
