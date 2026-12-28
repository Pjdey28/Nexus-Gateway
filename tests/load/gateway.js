import http from "k6/http";
import { check, sleep } from "k6";

const baseUrl = (__ENV.BASE_URL || "http://127.0.0.1:3000").replace(/\/+$/, "");
const authority = /^https?:\/\/([^/?#]+)/i.exec(baseUrl)?.[1];
if (!authority || authority.includes("@")) {
  throw new Error("BASE_URL must be an HTTP(S) URL without embedded credentials");
}
const hostname = authority.startsWith("[")
  ? authority.slice(1, authority.indexOf("]"))
  : authority.split(":")[0];
const localHosts = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
if (!localHosts.has(hostname.toLowerCase()) && __ENV.ALLOW_EXTERNAL_TARGET !== "true") {
  throw new Error("Non-local load-test targets require ALLOW_EXTERNAL_TARGET=true");
}

const virtualUsers = Number(__ENV.VUS || 5);
if (!Number.isInteger(virtualUsers) || virtualUsers < 1 || virtualUsers > 25) {
  throw new Error("VUS must be an integer between 1 and 25");
}

const proxyPath = __ENV.PROXY_PATH || "";
if (proxyPath && (!proxyPath.startsWith("/") || proxyPath.startsWith("//") || !__ENV.API_KEY)) {
  throw new Error("PROXY_PATH must be an absolute path and requires API_KEY");
}

export const options = {
  stages: [
    { duration: "10s", target: Math.min(virtualUsers, 3) },
    { duration: "30s", target: virtualUsers },
    { duration: "10s", target: 0 },
  ],
  thresholds: {
    http_req_duration: ["p(95)<500"],
    http_req_failed: ["rate<0.01"],
  },
  discardResponseBodies: true,
};

export default function () {
  const health = http.get(`${baseUrl}/health`, { tags: { endpoint: "health" } });
  check(health, { "health endpoint is available": (response) => response.status === 200 });

  if (proxyPath) {
    const proxied = http.get(`${baseUrl}${proxyPath}`, {
      headers: { "x-api-key": __ENV.API_KEY },
      tags: { endpoint: "proxy" },
    });
    check(proxied, { "configured proxy route succeeds": (response) => response.status < 400 });
  }

  sleep(1);
}
