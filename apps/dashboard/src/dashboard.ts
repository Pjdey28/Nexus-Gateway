export function gatewayApiUrl(baseUrl: string, path: string): string {
  const configuredBaseUrl = import.meta.env.VITE_API_URL?.trim();
  const resolvedBaseUrl = configuredBaseUrl || baseUrl;
  return `${resolvedBaseUrl.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}
