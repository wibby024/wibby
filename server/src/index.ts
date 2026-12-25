import "dotenv/config";
import http from "http";
import app from "./app.js";
import { connectToDatabase, closeDatabase } from "./lib/mongodb.js";
import { initializeSocket } from "./socket/index.js";

const PORT = Number(process.env.PORT) || 3000;
const SHUTDOWN_TIMEOUT_MS = 15_000;

async function startServer() {
  try {
    await connectToDatabase();

    const server = http.createServer(app);
    // Explicit HTTP server timeouts (keepAliveTimeout above typical reverse-proxy idle timeout)
    server.requestTimeout = 30_000;
    server.headersTimeout = 35_000;
    server.keepAliveTimeout = 65_000;

    // Initialize Socket.IO
    const io = initializeSocket(server);

    server.listen(PORT, () => {
      console.log(`Wibby server running on http://localhost:${PORT}`);
    });

    let isShuttingDown = false;
    const shutdown = (signal: string) => {
      if (isShuttingDown) return;
      isShuttingDown = true;
      console.log(`Received ${signal}, starting graceful shutdown...`);

      const forceTimer = setTimeout(() => {
        console.error("Graceful shutdown timed out; forcing exit.");
        process.exit(1);
      }, SHUTDOWN_TIMEOUT_MS);
      forceTimer.unref();

      io.close(() => {
        server.close(async (err) => {
          if (err) {
            console.error("Error closing HTTP server:", err);
          }
          try {
            await closeDatabase();
          } catch (dbErr) {
            console.error("Error closing MongoDB client:", dbErr);
          }
          clearTimeout(forceTimer);
          process.exit(err ? 1 : 0);
        });
      });
    };

    process.on("SIGTERM", () => shutdown("SIGTERM"));
    process.on("SIGINT", () => shutdown("SIGINT"));
  } catch (error) {
    console.error("Failed to start server", error);
    process.exit(1);
  }
}

startServer();
