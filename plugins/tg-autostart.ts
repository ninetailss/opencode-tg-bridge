// Плагин автозапуска OpenCode TG Bridge v1 (OpenCode v2, Plugin.define).
// При загрузке плагина проверяет, запущен ли мост (healthz по WEBAPP_PORT / PID-файл),
// и при необходимости поднимает его в фоне (detached, stdio: 'ignore').
// Дубликаты не создаются: PID-файл + healthz + атомарная блокировка в самом мосте.
import { Plugin } from "@opencode/plugin"
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"

const BRIDGE_DIR = path.join(os.homedir(), ".config", "opencode", "tg-bridge")
const ENTRY = path.join(BRIDGE_DIR, "src", "index.js")
const ENV_FILE = path.join(BRIDGE_DIR, ".env")
const PID_FILE = path.join(BRIDGE_DIR, "tg-bridge.pid")
const LOCK_FILE = path.join(BRIDGE_DIR, ".autostart.lock")
const LOG_FILE = path.join(BRIDGE_DIR, "bridge.log")
const DEFAULT_PORT = 4097

function logLine(message: string) {
  try {
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} [PLUGIN] ${message}\n`, "utf8")
  } catch {}
}

function readPort(): number {
  try {
    const raw = fs.readFileSync(ENV_FILE, "utf8")
    const m = raw.match(/^\s*WEBAPP_PORT\s*=\s*(\d+)/m)
    if (m) {
      const p = Number(m[1])
      if (Number.isInteger(p) && p > 0 && p < 65536) return p
    }
  } catch {}
  return DEFAULT_PORT
}

function readPid(): number | null {
  try {
    const j = JSON.parse(fs.readFileSync(PID_FILE, "utf8"))
    const p = Number(j?.pid)
    return Number.isInteger(p) && p > 0 ? p : null
  } catch {
    return null
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return Boolean(e && (e as NodeJS.ErrnoException).code === "EPERM")
  }
}

function checkHealth(port: number, timeoutMs = 700): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      try {
        socket.destroy()
      } catch {}
      resolve(ok)
    }
    const socket = net.connect({ host: "127.0.0.1", port })
    socket.setTimeout(timeoutMs)
    socket.once("connect", () => {
      // Проверяем, что это именно tg-bridge
      try {
        socket.write(`GET /healthz HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`)
      } catch {
        finish(false)
      }
    })
    let data = ""
    socket.on("data", (chunk) => {
      data += chunk.toString("utf8")
      if (data.includes("tg-bridge")) finish(true)
      if (data.length > 4096) finish(false)
    })
    socket.once("end", () => finish(data.includes("tg-bridge")))
    socket.once("close", () => finish(data.includes("tg-bridge")))
    socket.once("timeout", () => finish(false))
    socket.once("error", () => finish(false))
  })
}

function portInUse(port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port })
    let done = false
    const finish = (v: boolean) => {
      if (done) return
      done = true
      try {
        socket.destroy()
      } catch {}
      resolve(v)
    }
    socket.setTimeout(timeoutMs)
    socket.once("connect", () => finish(true))
    socket.once("timeout", () => finish(false))
    socket.once("error", () => finish(false))
  })
}

/** Проверяет, что процесс с данным PID — действительно наш мост (защита от переиспользованных PID). */
function isBridgeProcess(pid: number): boolean {
  try {
    if (process.platform === "linux") {
      const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8")
      return cmd.includes("tg-bridge")
    }
    if (process.platform === "win32") {
      const res = spawnSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
        ],
        { encoding: "utf8", timeout: 5000, windowsHide: true },
      )
      const cmd = String(res.stdout || "")
      return cmd.includes("tg-bridge") && cmd.includes("index.js")
    }
    const res = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8", timeout: 3000 })
    return String(res.stdout || "").includes("tg-bridge")
  } catch {
    return false
  }
}

function nodeCandidates(): string[] {
  const list: string[] = []
  if (process.env.TG_BRIDGE_NODE) list.push(process.env.TG_BRIDGE_NODE)
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA
    if (local) list.push(path.join(local, "Programs", "nodejs", "node.exe"))
    if (process.env.ProgramFiles) list.push(path.join(process.env.ProgramFiles, "nodejs", "node.exe"))
    if (process.env["ProgramFiles(x86)"]) list.push(path.join(process.env["ProgramFiles(x86)"], "nodejs", "node.exe"))
  } else {
    list.push("/usr/local/bin/node", "/usr/bin/node", "/opt/homebrew/bin/node")
  }
  return list
}

function findNode(): string | null {
  for (const candidate of nodeCandidates()) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate
    } catch {}
  }
  // Последний шанс — node из PATH (сработает, если он есть)
  return "node"
}

/** Межпроцессная блокировка автозапуска: setup вызывается для каждой локации почти одновременно. */
function acquireAutoLock(): boolean {
  try {
    const fd = fs.openSync(LOCK_FILE, "wx")
    fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
    fs.closeSync(fd)
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") return false
    try {
      const st = fs.statSync(LOCK_FILE)
      if (Date.now() - st.mtimeMs > 10000) {
        fs.unlinkSync(LOCK_FILE)
        return acquireAutoLock()
      }
    } catch {}
    return false
  }
}

function releaseAutoLock(): void {
  try {
    fs.unlinkSync(LOCK_FILE)
  } catch {}
}

let inFlight: Promise<void> | null = null

async function ensureBridgeRunning(reason: string): Promise<void> {
  if (!fs.existsSync(ENTRY)) {
    logLine(`autostart: не найден ${ENTRY}`)
    return
  }
  const port = readPort()
  // 1. Мост уже отвечает?
  if (await checkHealth(port)) return
  // 2. Сериализуем одновременные setup из разных локаций/процессов
  if (!acquireAutoLock()) return
  try {
    // Повторная проверка под блокировкой
    if (await checkHealth(port)) return
    // 3. Есть живой PID-файл?
    const pid = readPid()
    if (pid && isAlive(pid)) {
      if (isBridgeProcess(pid)) {
        // Мост ещё стартует — не плодим дубликаты
        await new Promise((r) => setTimeout(r, 1200))
        if (await checkHealth(port)) return
        logLine(`autostart: процесс моста PID ${pid} уже запущен (порт ${port} ещё не отвечает)`)
        return
      }
      // PID переиспользован другим процессом — удаляем устаревший PID-файл
      try {
        const cur = readPid()
        if (cur === pid) fs.unlinkSync(PID_FILE)
        logLine(`autostart: удалён устаревший PID-файл (PID ${pid} не является мостом)`)
      } catch {}
    }
    if (await portInUse(port)) {
      logLine(`autostart: порт ${port} занят другим процессом — мост не запускаю`)
      return
    }
    const node = findNode()
    if (node !== "node" && !fs.existsSync(node)) {
      logLine(`autostart: Node.js не найден (${nodeCandidates().join(", ")})`)
      return
    }
    try {
      const child = spawn(node, [ENTRY], {
        cwd: BRIDGE_DIR,
        env: { ...process.env, TG_BRIDGE_AUTOSTART: "1" },
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      })
      child.on("error", (err) => logLine(`autostart: ошибка запуска: ${err?.message || err}`))
      child.unref()
      logLine(`autostart: мост запущен в фоне (PID ${child.pid ?? "?"}, порт ${port}; причина: ${reason})`)
      // Даём процессу время создать PID-файл, чтобы параллельные вызовы setup не плодили дубликаты
      await new Promise((r) => setTimeout(r, 700))
    } catch (err) {
      logLine(`autostart: не удалось запустить мост: ${(err as Error)?.message || err}`)
    }
  } finally {
    releaseAutoLock()
  }
}

export default Plugin.define({
  id: "tg-autostart",
  async setup(ctx) {
    if (inFlight) return inFlight
    const version = (ctx as any)?.app?.version ?? ""
    const dir = (ctx as any)?.location?.directory ?? ""
    inFlight = ensureBridgeRunning(`setup OpenCode ${version} (${dir})`)
      .catch((err) => logLine(`autostart: ошибка: ${err?.message || err}`))
      .finally(() => {
        inFlight = null
      })
    return inFlight
  },
})
