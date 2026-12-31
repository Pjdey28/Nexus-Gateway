import { useState } from "react";
import { Check, Copy, X } from "lucide-react";

export interface AnalyticsBucket {
  bucketStart: string;
  total: number;
  successful: number;
  failed: number;
  averageLatencyMs: number;
}

export function TrendChart({ buckets }: { buckets: AnalyticsBucket[] }) {
  if (buckets.length === 0) {
    return null;
  }
  const width = 760;
  const height = 185;
  const padLeft = 36;
  const padRight = 38;
  const padTop = 12;
  const padBottom = 26;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;
  const maxTotal = Math.max(1, ...buckets.map((b) => b.total));
  const maxLatency = Math.max(1, ...buckets.map((b) => b.averageLatencyMs));
  const slotW = innerW / Math.max(1, buckets.length);
  const barW = Math.max(4, Math.min(28, slotW * 0.65));

  const latencyPath = buckets
    .map((bucket, index) => {
      const x = padLeft + index * slotW + slotW / 2;
      const y = padTop + innerH - (bucket.averageLatencyMs / maxLatency) * innerH;
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  const formatTick = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? ""
      : `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  return (
    <div className="chart-wrap">
      <svg viewBox={`0 0 ${width} ${height}`} className="chart-svg" role="img" aria-label="Traffic volume and average latency over time">
        {[0, 0.5, 1].map((ratio) => {
          const y = padTop + innerH - ratio * innerH;
          return (
            <g key={ratio}>
              <line x1={padLeft} x2={width - padRight} y1={y} y2={y} stroke="var(--rule-subtle)" strokeWidth="1" />
              <text x={padLeft - 6} y={y + 3} textAnchor="end" fontSize="10" fill="var(--ink-3)" fontFamily="var(--font-mono)">
                {Math.round(maxTotal * ratio)}
              </text>
              <text x={width - padRight + 6} y={y + 3} textAnchor="start" fontSize="10" fill="var(--ink-3)" fontFamily="var(--font-mono)">
                {Math.round(maxLatency * ratio)}ms
              </text>
            </g>
          );
        })}

        {buckets.map((bucket, index) => {
          const x = padLeft + index * slotW + (slotW - barW) / 2;
          const okH = (bucket.successful / maxTotal) * innerH;
          const errH = (bucket.failed / maxTotal) * innerH;
          const okY = padTop + innerH - okH;
          const errY = okY - errH;
          return (
            <g key={bucket.bucketStart}>
              <title>
                {`${new Date(bucket.bucketStart).toLocaleString()} — ${bucket.total} req (${bucket.successful} ok, ${bucket.failed} fail), avg ${bucket.averageLatencyMs.toFixed(1)}ms`}
              </title>
              {bucket.successful > 0 && (
                <rect x={x} y={okY} width={barW} height={okH} fill="var(--good)" opacity="0.85" />
              )}
              {bucket.failed > 0 && (
                <rect x={x} y={errY} width={barW} height={errH} fill="var(--bad)" opacity="0.9" />
              )}
              {(buckets.length <= 10 || index % Math.ceil(buckets.length / 8) === 0 || index === buckets.length - 1) && (
                <text
                  x={x + barW / 2}
                  y={height - 7}
                  textAnchor="middle"
                  fontSize="10"
                  fill="var(--ink-3)"
                  fontFamily="var(--font-mono)"
                >
                  {formatTick(bucket.bucketStart)}
                </text>
              )}
            </g>
          );
        })}

        {buckets.length > 1 && (
          <path d={latencyPath} fill="none" stroke="var(--accent)" strokeWidth="2" />
        )}
        {buckets.map((bucket, index) => {
          const x = padLeft + index * slotW + slotW / 2;
          const y = padTop + innerH - (bucket.averageLatencyMs / maxLatency) * innerH;
          return (
            <circle key={`pt-${bucket.bucketStart}`} cx={x} cy={y} r="2.5" fill="var(--accent)" />
          );
        })}
      </svg>
      <div className="chart-legend">
        <span><i className="chart-swatch" style={{ background: "var(--good)" }} /> 2xx / 3xx requests</span>
        <span><i className="chart-swatch" style={{ background: "var(--bad)" }} /> 4xx / 5xx requests</span>
        <span><i className="chart-swatch" style={{ background: "var(--accent)", height: "2px" }} /> Avg latency (ms)</span>
      </div>
    </div>
  );
}

export function CurlHelperModal({
  route,
  baseUrl,
  onClose,
}: {
  route: { publicPath: string; methods: string[]; requireRequestSignature: boolean };
  baseUrl: string;
  onClose: () => void;
}) {
  const [shell, setShell] = useState<"powershell" | "bash">("powershell");
  const [copied, setCopied] = useState(false);

  const method = route.methods[0] ?? "GET";
  const samplePath = route.publicPath.endsWith("/*")
    ? `${route.publicPath.slice(0, -2) || ""}/example`
    : route.publicPath;
  const fullUrl = `${baseUrl.replace(/\/+$/, "")}${samplePath}`;

  const psSnippet = route.requireRequestSignature
    ? `$key = "<tenant-api-key>"\n$ts = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds().ToString()\n$sig = node -e "const c=require('crypto');const h=c.createHash('sha256').update(Buffer.alloc(0)).digest('hex');console.log(c.createHmac('sha256',process.argv[1]).update(process.argv[2]+'\\n${method}\\n${samplePath}\\n'+h).digest('base64url'))" $key $ts\n\ncurl.exe -i -X ${method} \`\n  -H "x-api-key: $key" \`\n  -H "x-correlation-id: demo-1" \`\n  -H "x-nexus-timestamp: $ts" \`\n  -H "x-nexus-signature: $sig" \`\n  ${fullUrl}`
    : `curl.exe -i -X ${method} \`\n  -H "x-api-key: <tenant-api-key>" \`\n  -H "x-correlation-id: demo-1" \`\n  ${fullUrl}`;

  const bashSnippet = route.requireRequestSignature
    ? `KEY="<tenant-api-key>"\nTS=$(date +%s)\nBODY_HASH=$(printf '' | sha256sum | awk '{print $1}')\nSIG=$(node -e "const c=require('crypto');console.log(c.createHmac('sha256',process.argv[1]).update(process.argv[2]+'\\n${method}\\n${samplePath}\\n'+process.argv[3]).digest('base64url'))" "$KEY" "$TS" "$BODY_HASH")\n\ncurl -i -X ${method} \\\n  -H "x-api-key: $KEY" \\\n  -H "x-correlation-id: demo-1" \\\n  -H "x-nexus-timestamp: $TS" \\\n  -H "x-nexus-signature: $SIG" \\\n  "${fullUrl}"`
    : `curl -i -X ${method} \\\n  -H "x-api-key: <tenant-api-key>" \\\n  -H "x-correlation-id: demo-1" \\\n  "${fullUrl}"`;

  const snippet = shell === "powershell" ? psSnippet : bashSnippet;

  async function copySnippet() {
    try {
      await navigator.clipboard.writeText(snippet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="secret-modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="curl-title">
        <button className="icon-button modal-close" onClick={onClose} aria-label="Close">
          <X size={15} />
        </button>
        <h2 id="curl-title">Request snippet — <code>{route.publicPath}</code></h2>
        <p>
          {route.requireRequestSignature
            ? "This route requires HMAC-SHA256 request signing. Replace <tenant-api-key> with your key."
            : "Replace <tenant-api-key> with a valid tenant API key."}
        </p>
        <div className="mode-tabs" role="tablist">
          <button
            type="button"
            className={`mode-tab ${shell === "powershell" ? "mode-tab-active" : ""}`}
            onClick={() => setShell("powershell")}
          >
            PowerShell
          </button>
          <button
            type="button"
            className={`mode-tab ${shell === "bash" ? "mode-tab-active" : ""}`}
            onClick={() => setShell("bash")}
          >
            Bash / cURL
          </button>
        </div>
        <pre className="code-snippet">{snippet}</pre>
        <div className="modal-actions">
          <button className="button button-outline" type="button" onClick={() => void copySnippet()}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? "Copied" : "Copy snippet"}
          </button>
          <button className="button button-primary" type="button" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}
