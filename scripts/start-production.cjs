const { spawn } = require("node:child_process");
const { resolve } = require("node:path");

const workerCount = Number(process.env.JOB_WORKER_COUNT ?? "1");
if (!Number.isSafeInteger(workerCount) || workerCount < 1) {
  console.error("JOB_WORKER_COUNT must be a positive integer");
  process.exit(1);
}

const children = new Set();
let stopping = false;
let deadline;

function stop(exitCode) {
  if (stopping) return;
  stopping = true;
  process.exitCode = exitCode;
  if (!children.size) return;

  deadline = setTimeout(() => {
    console.error("Shutdown deadline reached. Stopping remaining processes.");
    process.exitCode = 1;
    for (const child of children) child.kill("SIGKILL");
  }, 25_000);
  for (const child of children) child.kill("SIGTERM");
}

function launch(name, workspace, env = process.env) {
  const child = spawn(process.execPath, ["dist/index.js"], {
    cwd: resolve(__dirname, "..", workspace),
    env,
    stdio: "inherit",
  });
  children.add(child);
  child.on("error", (error) => {
    console.error(`${name} process error:`, error);
    stop(1);
  });
  child.once("close", (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(`${name} exited unexpectedly (${signal ?? code})`);
      stop(1);
    }
    if (!children.size) clearTimeout(deadline);
  });
}

process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));

launch("API", "backend");
for (let index = 1; index <= workerCount; index++) {
  const env = { ...process.env };
  if (workerCount > 1 && env.WORKER_ID) env.WORKER_ID += `-${index}`;
  launch(`Queue worker ${index}`, "workers", env);
}
