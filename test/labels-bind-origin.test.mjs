import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { labelsHost } from "../shared/bind.mjs";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SERVER = path.join(root, "server.mjs");
const SHOP = "https://shop.blackforestautomotive.com";
const DESK = "chrome-extension://dghgdpkokecjeffbkghjahhhipdhlnkk";

function request(port, { method = "GET", path: reqPath = "/", headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: reqPath,
        method,
        headers: payload
          ? { "content-type": "application/json", "content-length": payload.length, ...headers }
          : headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch {
            parsed = text;
          }
          resolve({ status: res.statusCode, headers: res.headers, body: parsed, text });
        });
      },
    );
    req.on("error", reject);
    if (payload) req.end(payload);
    else req.end();
  });
}

async function withLabels(run) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bf-labels-bind-"));
  const child = spawn(process.execPath, [SERVER], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      LABELS_HOST: "0.0.0.0",
      LABELS_DATA_DIR: dataDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Labels did not start: ${stdout}${stderr}`)), 8000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
      const match = stdout.match(/Labels listening on 127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(Number(match[1]));
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Labels exited ${code}: ${stdout}${stderr}`));
    });
  });
  try {
    await run(port, stdout);
  } finally {
    child.kill("SIGTERM");
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

test("Labels binds loopback even when LABELS_HOST asks for every interface", () => {
  assert.equal(labelsHost({}), "127.0.0.1");
  assert.equal(labelsHost({ LABELS_HOST: "" }), "127.0.0.1");
  assert.equal(labelsHost({ LABELS_HOST: "0.0.0.0" }), "127.0.0.1");
  assert.equal(labelsHost({ LABELS_HOST: "192.168.1.20" }), "127.0.0.1");
  assert.equal(labelsHost({ LABELS_HOST: "127.0.0.1" }), "127.0.0.1");
  assert.equal(labelsHost({ LABELS_HOST: "localhost" }), "127.0.0.1");
});

test("Labels print and save refuse no Origin, and Create RO dry-run stays available to installed Desk", async () => {
  await withLabels(async (port, stdout) => {
    assert.match(stdout, /Labels listening on 127\.0\.0\.1:\d+/);
    assert.doesNotMatch(stdout, /0\.0\.0\.0/);

    const missingPrint = await request(port, {
      method: "POST",
      path: "/api/print",
      headers: { "content-type": "image/png" },
      body: "not-a-label",
    });
    assert.equal(missingPrint.status, 403);
    assert.equal(missingPrint.body.error, "origin_not_allowed");

    const missingSave = await request(port, {
      method: "PUT",
      path: "/api/labels",
      body: { docs: [], activeId: "" },
    });
    assert.equal(missingSave.status, 403);

    const missingRo = await request(port, {
      method: "POST",
      path: "/api/print-ro?dryRun=1",
      body: { lastName: "Test", model: "911", dryRun: true },
    });
    assert.equal(missingRo.status, 403);

    const missingUpdate = await request(port, {
      method: "POST",
      path: "/api/update-desk-extension",
      body: {},
    });
    assert.equal(missingUpdate.status, 403);

    const foreign = await request(port, {
      method: "POST",
      path: "/api/print-ro?dryRun=1",
      headers: { origin: "chrome-extension://abcdefghijklmnopqrstuvwxyzabcdef" },
      body: { lastName: "Test", model: "911", dryRun: true },
    });
    assert.equal(foreign.status, 403);

    const shopSave = await request(port, {
      method: "PUT",
      path: "/api/labels",
      headers: { origin: SHOP },
      body: { docs: [], activeId: "" },
    });
    assert.equal(shopSave.status, 403);

    const deskDry = await request(port, {
      method: "POST",
      path: "/api/print-ro?dryRun=1",
      headers: { origin: DESK },
      body: { lastName: "Test", model: "911" },
    });
    assert.equal(deskDry.status, 200);
    assert.equal(deskDry.body.ok, true);
    assert.equal(deskDry.body.dryRun, true);
    assert.equal(deskDry.body.printed, false);

    const shopDry = await request(port, {
      method: "POST",
      path: "/api/print-ro?dryRun=1",
      headers: { origin: SHOP },
      body: { lastName: "Test", model: "911" },
    });
    assert.equal(shopDry.status, 200);
    assert.equal(shopDry.body.dryRun, true);
    assert.equal(shopDry.body.printed, false);

    const editorSave = await request(port, {
      method: "PUT",
      path: "/api/labels",
      headers: { origin: `http://127.0.0.1:${port}` },
      body: { docs: [], activeId: "" },
    });
    assert.equal(editorSave.status, 200);
    assert.equal(editorSave.body.ok, true);
  });
});
