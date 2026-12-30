ALTER TABLE "UpstreamService"
ADD COLUMN "healthCheckPath" TEXT NOT NULL DEFAULT '/health';
