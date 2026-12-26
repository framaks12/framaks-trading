/**
 * Framaks Trading — Production Startup Entry Point (Namecheap cPanel Passenger / PM2 / Node.js)
 *
 * In Namecheap cPanel -> "Setup Node.js App":
 *   - Node.js version: 20.x or 22.x
 *   - Application mode: Production
 *   - Application startup file: app.js
 *
 * Make sure you have run `npm run build` (which produces `.next/` and `dist/server.cjs`)
 * before starting `app.js`.
 */
const fs = require("fs");
const path = require("path");

// Load .env cleanly on both Node 20 and Node 22 without external dotenv dependency
const envPath = path.join(__dirname, ".env");
if (fs.existsSync(envPath)) {
  if (typeof process.loadEnvFile === "function") {
    process.loadEnvFile(envPath);
  } else {
    const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

if (!process.env.NODE_ENV) {
  process.env.NODE_ENV = "production";
}

const serverBundle = path.join(__dirname, "dist", "server.cjs");
if (!fs.existsSync(serverBundle)) {
  console.error(
    "[Framaks Trading] Missing dist/server.cjs. Run `npm run build` before starting app.js."
  );
  process.exit(1);
}

require(serverBundle);
