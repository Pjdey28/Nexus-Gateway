import { gatewayApiUrl } from "./dashboard.js";

function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) {
    throw new Error(`Missing dashboard element: ${id}`);
  }
  return found as T;
}

let adminKey = "";
let gatewayUrl = "http://localhost:3000";

async function request(path: string, options: RequestInit = {}): Promise<unknown> {
  const response = await fetch(gatewayApiUrl(gatewayUrl, path), {
    ...options,
    headers: {
      "content-type": "application/json",
      "x-admin-key": adminKey,
      ...options.headers
    }
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(typeof body === "object" && body && "error" in body
      ? String((body as { error: { message: string } }).error.message)
      : `Request failed (${response.status})`);
  }
  return body;
}

function show(value: unknown): void {
  element<HTMLPreElement>("output").textContent = JSON.stringify(value, null, 2);
}

async function connect(): Promise<void> {
  adminKey = element<HTMLInputElement>("adminKey").value;
  gatewayUrl = element<HTMLInputElement>("gatewayUrl").value;
  const status = element<HTMLSpanElement>("connectStatus");
  try {
    const response = await request("/metrics") as { data: {
      total: number;
      successful: number;
      failed: number;
      averageLatencyMs: number;
    } };
    element<HTMLElement>("total").textContent = String(response.data.total);
    element<HTMLElement>("successful").textContent = String(response.data.successful);
    element<HTMLElement>("failed").textContent = String(response.data.failed);
    element<HTMLElement>("latency").textContent = `${response.data.averageLatencyMs.toFixed(1)} ms`;
    status.textContent = " Connected";
    status.className = "success";
  } catch (error) {
    status.textContent = ` ${error instanceof Error ? error.message : "Connection failed"}`;
    status.className = "error";
  }
}

if (typeof document !== "undefined") {
  element<HTMLButtonElement>("connect").addEventListener("click", () => void connect());
  element<HTMLButtonElement>("createTenant").addEventListener("click", async () => {
    try {
      show(await request("/admin/tenants", {
        method: "POST",
        body: JSON.stringify({
          name: element<HTMLInputElement>("tenantName").value,
          slug: element<HTMLInputElement>("tenantSlug").value
        })
      }));
    } catch (error) {
      show({ error: error instanceof Error ? error.message : "Tenant creation failed" });
    }
  });
  element<HTMLButtonElement>("createKey").addEventListener("click", async () => {
    const tenantId = element<HTMLInputElement>("keyTenantId").value;
    try {
      show(await request(`/admin/tenants/${encodeURIComponent(tenantId)}/api-keys`, {
        method: "POST",
        body: JSON.stringify({ name: element<HTMLInputElement>("keyName").value })
      }));
    } catch (error) {
      show({ error: error instanceof Error ? error.message : "API key creation failed" });
    }
  });
  element<HTMLButtonElement>("createUpstream").addEventListener("click", async () => {
    const tenantId = element<HTMLInputElement>("upstreamTenantId").value;
    try {
      show(await request(`/admin/tenants/${encodeURIComponent(tenantId)}/upstreams`, {
        method: "POST",
        body: JSON.stringify({
          name: element<HTMLInputElement>("upstreamName").value,
          baseUrl: element<HTMLInputElement>("upstreamUrl").value,
          weight: Number(element<HTMLInputElement>("upstreamWeight").value)
        })
      }));
    } catch (error) {
      show({ error: error instanceof Error ? error.message : "Upstream creation failed" });
    }
  });
}
