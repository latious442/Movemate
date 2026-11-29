import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Load env from the server package directory (not process.cwd()), so variables
 * work when the API is started from either the repository root or this package.
 */
export function loadServerEnv(): void {
  const examplePath = path.join(serverRoot, ".env.example");
  const envPath = path.join(serverRoot, ".env");
  const isServerlessHost =
    process.env.VERCEL === "1" || process.env.NETLIFY === "true";

  if (process.env.NODE_ENV !== "production" && !isServerlessHost && existsSync(examplePath)) {
    dotenv.config({ path: examplePath });
  }
  if (!isServerlessHost && existsSync(envPath)) {
    dotenv.config({ path: envPath, override: true });
  }
}
