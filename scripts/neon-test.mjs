import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile, chmod, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { waitForDeployment } from "./wait-for-deployment.mjs";
const project = process.env.NEON_TEST_PROJECT_ID;
const parent = process.env.NEON_TEST_PARENT_BRANCH_ID;
if (!project || !parent)
  throw new Error(
    "Set NEON_TEST_PROJECT_ID and NEON_TEST_PARENT_BRANCH_ID to a dedicated empty test environment",
  );
const name = `ds-chat-ci-${randomUUID()}`;
const directory = resolve(`.deployment/${name}`),
  envFile = `${directory}/.env`;
await mkdir(".deployment", { recursive: true });
await mkdir(directory, { recursive: false });
const state = { project, parent, name };
const save = () =>
  writeFile(`${directory}/state.json`, JSON.stringify(state, null, 2), {
    mode: 0o600,
  });
await save();
function run(command, args, label, env = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 16 * 1024 * 1024,
  });
  writeFileSync(`${directory}/${label}.log`, result.stdout + result.stderr, {
    mode: 0o600,
  });
  if (result.status !== 0) {
    const diagnostic = (result.stdout + result.stderr)
      .replace(/Bearer [A-Za-z0-9_.-]+/g, "Bearer [redacted]")
      .replace(/chat\/[A-Za-z0-9_-]{43}/g, "chat/[redacted]")
      .replace(/postgres(?:ql)?:\/\/[^\s]+/g, "[database URL redacted]");
    console.error(diagnostic.slice(-12000));
    throw new Error(
      `${label} failed; inspect ignored ${directory}/${label}.log`,
    );
  }
  return result.stdout;
}
const neon = (args, label) => run("pnpm", ["exec", "neon", ...args], label);
try {
  run("pnpm", ["build"], "build");
  const created = JSON.parse(
    neon(
      [
        "branches",
        "create",
        "--project-id",
        project,
        "--parent",
        parent,
        "--name",
        name,
        "--expires-at",
        new Date(Date.now() + 2 * 3600_000).toISOString(),
        "--no-secrets",
        "-o",
        "json",
      ],
      "create",
    ),
  );
  state.branchId = created.branch?.id ?? created.id;
  if (!state.branchId) throw new Error("Branch creation did not return an id");
  await save();
  const target = ["--project-id", project, "--branch", state.branchId];
  neon(["realtime", "enable", ...target], "realtime");
  for (const bucket of ["durable-streams", "durable-chat-web"])
    neon(
      ["buckets", "create", bucket, "--access-level", "private", ...target],
      bucket,
    );
  neon(
    [
      "env",
      "pull",
      ...target,
      "--file",
      envFile,
      "--service",
      "postgres",
      "--service",
      "object-storage",
      "--service",
      "ai-gateway",
      "--service",
      "realtime",
    ],
    "env",
  );
  await chmod(envFile, 0o600);
  const testEnv = {
    NEON_TEST_BRANCH_ID: state.branchId,
    NEON_TEST_STATE_FILE: `${directory}/state.json`,
  };
  run(
    "node",
    [
      `--env-file=${envFile}`,
      "--import",
      "tsx",
      "scripts/neon-regressions.ts",
      "--check-empty",
    ],
    "check-empty",
    testEnv,
  );
  run(
    "node",
    [`--env-file=${envFile}`, "--import", "tsx", "scripts/migrate.ts"],
    "migrate",
    testEnv,
  );
  run(
    "node",
    [`--env-file=${envFile}`, "--import", "tsx", "scripts/upload-assets.ts"],
    "assets",
    testEnv,
  );
  neon(
    ["deploy", ...target, "--env", envFile, "--no-env-pull", "-y"],
    "deploy",
  );
  const fn = JSON.parse(
    neon(["functions", "get", "chat", ...target, "-o", "json"], "function"),
  );
  const base = fn.invocation_url.replace(/\/$/, "");
  state.url = base;
  await save();
  await waitForDeployment(base);
  run(
    "node",
    [`--env-file=${envFile}`, "--import", "tsx", "scripts/neon-regressions.ts"],
    "regressions",
    testEnv,
  );
  run("pnpm", ["test:e2e"], "browser", { DEMO_URL: base });
  state.passed = true;
  await save();
  console.log("Actual-Neon recovery and browser qualification passed.");
} finally {
  if (!state.branchId) {
    const listed = JSON.parse(
      neon(
        ["branches", "list", "--project-id", project, "-o", "json"],
        "reconcile",
      ),
    );
    const branches = Array.isArray(listed) ? listed : listed.branches;
    state.branchId = branches.find((branch) => branch.name === name)?.id;
    await save();
  }
  if (state.branchId) {
    const branch = JSON.parse(
      neon(
        [
          "branches",
          "get",
          state.branchId,
          "--project-id",
          project,
          "-o",
          "json",
        ],
        "before-delete",
      ),
    );
    if (
      branch.name !== name ||
      branch.project_id !== project ||
      branch.parent_id !== parent ||
      branch.primary ||
      branch.default ||
      branch.protected
    )
      throw new Error("Test branch ownership mismatch; cleanup refused");
    neon(
      ["branches", "delete", state.branchId, "--project-id", project],
      "delete",
    );
    state.deleted = true;
    await save();
  }
  await rm(envFile, { force: true });
}
