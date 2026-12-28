CREATE TABLE "Tenant" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Tenant_slug_key" ON "Tenant"("slug");

CREATE TABLE "ApiKey" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "name" TEXT,
  "keyHash" TEXT NOT NULL,
  "prefix" TEXT NOT NULL,
  "metadata" JSONB,
  "revokedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "lastUsedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ApiKey_keyHash_key" ON "ApiKey"("keyHash");
CREATE INDEX "ApiKey_tenantId_idx" ON "ApiKey"("tenantId");
CREATE INDEX "ApiKey_expiresAt_idx" ON "ApiKey"("expiresAt");
CREATE INDEX "ApiKey_revokedAt_idx" ON "ApiKey"("revokedAt");
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "GatewayRoute" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "publicPath" TEXT NOT NULL,
  "methods" TEXT[],
  "upstreamId" TEXT,
  "upstreamIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "active" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "GatewayRoute_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GatewayRoute_tenantId_publicPath_key" ON "GatewayRoute"("tenantId", "publicPath");
CREATE INDEX "GatewayRoute_tenantId_active_idx" ON "GatewayRoute"("tenantId", "active");
ALTER TABLE "GatewayRoute" ADD CONSTRAINT "GatewayRoute_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "UpstreamService" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "baseUrl" TEXT NOT NULL,
  "timeoutMs" INTEGER NOT NULL DEFAULT 10000,
  "weight" INTEGER NOT NULL DEFAULT 1,
  "healthy" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "UpstreamService_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "UpstreamService_tenantId_name_key" ON "UpstreamService"("tenantId", "name");
CREATE INDEX "UpstreamService_tenantId_healthy_idx" ON "UpstreamService"("tenantId", "healthy");
ALTER TABLE "UpstreamService" ADD CONSTRAINT "UpstreamService_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "GatewayRoute" ADD CONSTRAINT "GatewayRoute_upstreamId_fkey"
FOREIGN KEY ("upstreamId") REFERENCES "UpstreamService"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "RateLimitPolicy" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "requests" INTEGER NOT NULL,
  "windowSec" INTEGER NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "RateLimitPolicy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "RateLimitPolicy_tenantId_name_key" ON "RateLimitPolicy"("tenantId", "name");
CREATE INDEX "RateLimitPolicy_tenantId_idx" ON "RateLimitPolicy"("tenantId");
ALTER TABLE "RateLimitPolicy" ADD CONSTRAINT "RateLimitPolicy_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "RequestLog" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "method" TEXT NOT NULL,
  "route" TEXT NOT NULL,
  "statusCode" INTEGER NOT NULL,
  "latencyMs" INTEGER NOT NULL,
  "upstreamId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RequestLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "RequestLog_tenantId_createdAt_idx" ON "RequestLog"("tenantId", "createdAt");
CREATE INDEX "RequestLog_statusCode_idx" ON "RequestLog"("statusCode");
CREATE INDEX "RequestLog_route_idx" ON "RequestLog"("route");
ALTER TABLE "RequestLog" ADD CONSTRAINT "RequestLog_tenantId_fkey"
FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
