import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/*
 * Integration tests against the LOCAL Supabase stack (`supabase start`).
 *
 * Connection details come from the environment, using the variable names that
 * `supabase status -o env` prints (API_URL, PUBLISHABLE_KEY / ANON_KEY,
 * SECRET_KEY / SERVICE_ROLE_KEY). When API_URL is not set, the config runs
 * `supabase status -o env` itself (override the command with SUPABASE_CLI,
 * e.g. SUPABASE_CLI="npx supabase@latest").
 */

type LocalStackEnv = {
  apiUrl: string;
  publishableKey: string;
  secretKey: string;
};

function parseEnvOutput(output: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const line of output.split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match) {
      vars[match[1]] = match[2].replace(/^"(.*)"$/, "$1");
    }
  }
  return vars;
}

function readStatusFromCli(): Record<string, string> {
  const cli = process.env.SUPABASE_CLI ?? "supabase";
  try {
    const output = execSync(`${cli} status -o env`, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return parseEnvOutput(output);
  } catch {
    return {};
  }
}

function resolveLocalStack(): LocalStackEnv {
  const vars: Record<string, string | undefined> = process.env.API_URL
    ? process.env
    : { ...readStatusFromCli(), ...process.env };

  const apiUrl = vars.API_URL;
  const publishableKey = vars.PUBLISHABLE_KEY ?? vars.ANON_KEY;
  const secretKey = vars.SECRET_KEY ?? vars.SERVICE_ROLE_KEY;
  if (!apiUrl || !publishableKey || !secretKey) {
    throw new Error(
      "Local Supabase not found. Run `supabase start`, then either have the " +
        "`supabase` CLI on PATH or export the output of `supabase status -o env`.",
    );
  }
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(apiUrl)) {
    throw new Error(
      `Refusing to run integration tests against non-local API_URL: ${apiUrl}`,
    );
  }
  return { apiUrl, publishableKey, secretKey };
}

const stack = resolveLocalStack();

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./", import.meta.url)),
      // `server-only` throws outside a React Server Components bundle; the
      // tests import server modules directly, so it is stubbed out here.
      "server-only": fileURLToPath(
        new URL("./tests/integration/support/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Tests in one file share users and courses and run in declared order.
    fileParallelism: false,
    env: {
      NEXT_PUBLIC_SUPABASE_URL: stack.apiUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: stack.publishableKey,
      SUPABASE_SECRET_KEY: stack.secretKey,
    },
  },
});
