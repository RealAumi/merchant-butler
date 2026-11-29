import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const esbuild = path.join(root, "node_modules", ".bin", "esbuild");
const celld = process.env.CELLD_BIN || "celld";
process.env.PATH = `${path.dirname(esbuild)}:${process.env.HOME}/.local/bin:${process.env.PATH}`;
process.env.CELLD_ESBUILD = esbuild;
process.env.BUTLER_PORT ??= "9876";
process.env.BUTLER_DATA ??= path.join(root, ".data", "merchants");

const children = [];
function start(command, args, extra = {}) {
  const child = spawn(command, args, { cwd: root, stdio: "inherit", env: process.env, ...extra });
  children.push(child);
  return child;
}

async function healthy() {
  try {
    const response = await fetch(`http://127.0.0.1:${process.env.BUTLER_PORT}/api/health`);
    if (!response.ok) return false;
    const body = await response.json();
    return body.ok === true ? body.runtime : false;
  } catch {
    return false;
  }
}

async function waitHealthy(tries) {
  for (let i = 0; i < tries; i += 1) {
    const runtime = await healthy();
    if (runtime) return runtime;
    await delay(500);
  }
  return false;
}

let api;
const celldChild = start(celld, [
  "dev",
  "packages/worker",
  "--port",
  process.env.BUTLER_PORT,
  "--host",
  "127.0.0.1",
]);
const celldRuntime = await waitHealthy(16);
if (celldRuntime === "celld") {
  api = celldChild;
  console.log("API 跑在 celld 上");
} else {
  celldChild.kill("SIGTERM");
  await delay(600);
  console.log("celld 没能接上健康检查，改用本机 Durable 回退（同一套 MerchantHandle）");
  api = start(process.execPath, ["--experimental-strip-types", "packages/server/src/main.ts"]);
  const nodeRuntime = await waitHealthy(20);
  if (!nodeRuntime) {
    console.error("API 没有起来");
    process.exit(1);
  }
}

const web = start(
  path.join(root, "node_modules", ".bin", "vp"),
  ["dev", "--host", "127.0.0.1", "--port", "43117"],
  {
    cwd: path.join(root, "apps", "web"),
  },
);

function shutdown() {
  for (const child of [web, api, ...children]) child.kill("SIGTERM");
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

api.on("exit", (code) => {
  if (code === 1) {
    console.log("API 按演示崩溃退出，正在拉起");
    api = start(process.execPath, ["--experimental-strip-types", "packages/server/src/main.ts"]);
    api.on("exit", () => undefined);
    children.push(api);
  }
});
await new Promise(() => undefined);
