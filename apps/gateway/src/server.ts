import { createApp } from "./app.js";
import { env } from "@nexus/config";

export async function startServer(): Promise<void> {
  const app = createApp();

  try {
    await app.listen({
      host: env.HOST,
      port: env.PORT
    });

    app.log.info(
      `Gateway listening on http://${env.HOST}:${env.PORT}`
    );
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}