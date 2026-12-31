export interface RouteMatchCandidate {
  publicPath: string;
}

export function isValidRoutePath(path: string): boolean {
  return /^(?:\/\*|\/[A-Za-z0-9._~/-]*(?:\/\*)?)$/.test(path) && !path.includes("/**");
}

export function routePathMatches(routePath: string, requestPath: string): boolean {
  if (routePath === requestPath) {
    return true;
  }
  if (!routePath.endsWith("/*")) {
    return false;
  }
  const base = routePath.slice(0, -2) || "/";
  if (base === "/") {
    return requestPath.startsWith("/");
  }
  return requestPath === base || requestPath.startsWith(`${base}/`);
}

export function selectMatchingRoute<T extends RouteMatchCandidate>(
  routes: T[],
  requestPath: string
): T | undefined {
  const exact = routes.find((route) => route.publicPath === requestPath);
  if (exact) {
    return exact;
  }
  return routes
    .filter((route) => route.publicPath.endsWith("/*") && routePathMatches(route.publicPath, requestPath))
    .sort((a, b) => b.publicPath.length - a.publicPath.length)[0];
}
