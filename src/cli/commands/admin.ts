import type { Command } from "commander";
import { CoastError } from "../../core/errors.js";
import { PLANS, type PlanId } from "../../gateway/plans.js";
import { defaultDbPath, SCOPES, type Scope, Store } from "../../gateway/store.js";
import { accent, bold, dim, green, red } from "../ui.js";

type DbOption = { db?: string };

async function open(options: DbOption): Promise<Store> {
  return Store.open(options.db ?? defaultDbPath());
}

function date(ms: number | null): string {
  return ms === null ? "—" : new Date(ms).toISOString().slice(0, 16).replace("T", " ");
}

function parsePlan(plan: string): PlanId {
  if (!(plan in PLANS)) {
    throw new CoastError(
      "invalid_request",
      `Unknown plan "${plan}". Plans: ${Object.keys(PLANS).join(", ")}.`,
    );
  }
  return plan as PlanId;
}

/** "90d", "12h", "30m" → milliseconds. */
function parseDuration(value: string): number {
  const match = /^(\d+)([dhm])$/.exec(value);
  if (!match)
    throw new CoastError(
      "invalid_request",
      `Use a duration like 90d, 12h or 30m (got "${value}").`,
    );
  const n = Number(match[1]);
  return n * { d: 86_400_000, h: 3_600_000, m: 60_000 }[match[2] as "d" | "h" | "m"];
}

export function registerAdmin(program: Command): void {
  const admin = program
    .command("admin")
    .description("Manage gateway users, API keys and usage (runs against the local database)")
    .option("--db <path>", `database path (default ${defaultDbPath()})`);
  const db = () => admin.opts<DbOption>();

  // ---- users
  const users = admin.command("users").description("Manage users");

  users
    .command("add <email>")
    .description("Create a user")
    .option("--name <name>", "display name")
    .option("--plan <plan>", `plan: ${Object.keys(PLANS).join(", ")}`, "free")
    .action(async (email: string, options: { name?: string; plan: string }) => {
      const store = await open(db());
      const user = store.createUser({
        email,
        plan: parsePlan(options.plan),
        ...(options.name ? { name: options.name } : {}),
      });
      console.log(`${green("✓")} ${user.email} ${dim(`${user.id} · ${user.plan}`)}`);
      store.close();
    });

  users
    .command("list")
    .description("List users")
    .action(async () => {
      const store = await open(db());
      for (const u of store.listUsers()) {
        const status = u.status === "active" ? green(u.status) : red(u.status);
        console.log(`${u.id.padEnd(18)} ${u.email.padEnd(32)} ${u.plan.padEnd(11)} ${status}`);
      }
      store.close();
    });

  users
    .command("plan <user> <plan>")
    .description("Change a user's plan (by id or email)")
    .action(async (who: string, plan: string) => {
      const store = await open(db());
      const user = store.requireUser(who);
      store.setPlan(user.id, parsePlan(plan));
      console.log(`${green("✓")} ${user.email} is now on ${plan}`);
      store.close();
    });

  for (const [command, status] of [
    ["suspend", "suspended"],
    ["activate", "active"],
  ] as const) {
    users
      .command(`${command} <user>`)
      .description(
        command === "suspend" ? "Block every key of a user" : "Re-enable a suspended user",
      )
      .action(async (who: string) => {
        const store = await open(db());
        const user = store.requireUser(who);
        store.setStatus(user.id, status);
        console.log(`${green("✓")} ${user.email} is ${status}`);
        store.close();
      });
  }

  // ---- keys
  const keys = admin.command("keys").description("Manage API keys");

  keys
    .command("create <user>")
    .description("Create an API key for a user (by id or email); the secret is shown once")
    .option("--name <name>", "label for the key", "default")
    .option("--scopes <scopes>", `comma-separated: ${SCOPES.join(",")}`, SCOPES.join(","))
    .option("--expires <duration>", "expire after e.g. 90d, 12h")
    .action(async (who: string, options: { name: string; scopes: string; expires?: string }) => {
      const store = await open(db());
      const user = store.requireUser(who);
      const scopes = options.scopes
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean) as Scope[];
      const expiresAt = options.expires ? Date.now() + parseDuration(options.expires) : null;
      const { key, secret } = store.createKey(user.id, { name: options.name, scopes, expiresAt });
      console.log(
        `${green("✓")} key ${bold(key.id)} for ${user.email} ${dim(`(${key.scopes.join(", ")})`)}`,
      );
      console.log(`  ${accent(secret)}`);
      console.log(dim("  Shown once: store it in a secret manager. Coast keeps only its hash."));
      store.close();
    });

  keys
    .command("list [user]")
    .description("List keys (never shows secrets)")
    .action(async (who?: string) => {
      const store = await open(db());
      const userId = who ? store.requireUser(who).id : undefined;
      for (const k of store.listKeys(userId)) {
        const state = k.revokedAt
          ? red("revoked")
          : k.expiresAt && k.expiresAt <= Date.now()
            ? red("expired")
            : green("active");
        console.log(
          `${k.display.padEnd(34)} ${k.name.padEnd(12)} ${state}  ${dim(`user ${k.userId} · ${k.scopes.join(",")} · last used ${date(k.lastUsedAt)} · expires ${date(k.expiresAt)}`)}`,
        );
      }
      store.close();
    });

  keys
    .command("revoke <keyId>")
    .description("Revoke a key immediately")
    .action(async (keyId: string) => {
      const store = await open(db());
      const id = keyId.replace(/^coast_sk_/, "").split("_")[0] ?? keyId;
      console.log(store.revokeKey(id) ? `${green("✓")} revoked ${id}` : `No active key ${id}.`);
      store.close();
    });

  // ---- usage
  admin
    .command("usage")
    .description("Usage across the gateway")
    .option("--user <user>", "only this user (id or email)")
    .option("--days <n>", "how far back", "7")
    .option("--by <group>", "group by day, model or user", "day")
    .action(async (options: { user?: string; days: string; by: string }) => {
      if (!["day", "model", "user"].includes(options.by)) {
        throw new CoastError("invalid_request", "--by must be day, model or user.");
      }
      const store = await open(db());
      const userId = options.user ? store.requireUser(options.user).id : undefined;
      const rows = store.usageSummary({
        ...(userId ? { userId } : {}),
        since: Date.now() - Number(options.days) * 86_400_000,
        groupBy: options.by as "day" | "model" | "user",
      });
      console.log(dim(`${"".padEnd(34)} requests   input   output   cost(USD)  errors`));
      for (const r of rows) {
        console.log(
          `${r.bucket.padEnd(34)} ${String(r.requests).padStart(8)} ${String(r.inputTokens).padStart(7)} ${String(r.outputTokens).padStart(8)} ${r.costUsd.toFixed(4).padStart(11)} ${String(r.errors).padStart(7)}`,
        );
      }
      if (rows.length === 0) console.log(dim("No usage in this period."));
      store.close();
    });
}
