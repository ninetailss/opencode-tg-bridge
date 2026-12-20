// Шина SSE-событий для веб-клиентов (PWA/Telegram Mini App).
// Получает события OpenCode из общего цикла runEventLoop и рассылает подписчикам /api/events.
export class EventHub {
  constructor({ log } = {}) {
    this.clients = new Set();
    this.log = typeof log === 'function' ? log : () => {};
    this.heartbeatTimer = null;
    this.seq = 0;
  }

  get clientCount() {
    return this.clients.size;
  }

  addClient(req, res, { sessionID = null } = {}) {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    try {
      req.socket?.setNoDelay?.(true);
      req.socket?.setTimeout?.(0);
    } catch {}
    const client = {
      id: ++this.seq,
      res,
      sessionID: sessionID ? String(sessionID) : null,
      connectedAt: Date.now(),
      alive: true,
    };
    this.clients.add(client);
    try {
      res.write('retry: 2500\n\n: connected\n\n');
    } catch {}
    const cleanup = () => {
      if (!client.alive) return;
      client.alive = false;
      this.clients.delete(client);
      try {
        res.end();
      } catch {}
      if (!this.clients.size) this.stopHeartbeat();
    };
    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('error', cleanup);
    this.ensureHeartbeat();
    return client;
  }

  ensureHeartbeat() {
    if (this.heartbeatTimer) return;
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        try {
          client.res.write(': ping\n\n');
        } catch {
          this.clients.delete(client);
          client.alive = false;
        }
      }
      if (!this.clients.size) this.stopHeartbeat();
    }, 15000);
    this.heartbeatTimer.unref?.();
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  /** Рассылает событие OpenCode подходящим клиентам. Клиент с sessionID получает только свою сессию. */
  broadcast(ev) {
    if (!ev || typeof ev.type !== 'string' || !this.clients.size) return 0;
    const d = ev.data && typeof ev.data === 'object' ? ev.data : null;
    const sid = d ? (d.sessionID || (d.form && typeof d.form === 'object' ? d.form.sessionID : null)) : null;
    const targets = [];
    for (const client of this.clients) {
      if (client.sessionID && sid && client.sessionID !== String(sid)) continue;
      targets.push(client);
    }
    if (!targets.length) return 0;
    let payload;
    try {
      payload = `data: ${JSON.stringify(ev)}\n\n`;
    } catch {
      return 0;
    }
    let sent = 0;
    for (const client of targets) {
      try {
        client.res.write(payload);
        sent++;
      } catch {
        this.clients.delete(client);
        client.alive = false;
      }
    }
    return sent;
  }

  /** Шлёт событие конкретному клиенту (например, bridge.connected). */
  send(client, ev) {
    if (!client || !client.alive) return;
    try {
      client.res.write(`data: ${JSON.stringify(ev)}\n\n`);
    } catch {}
  }

  closeAll() {
    this.stopHeartbeat();
    for (const client of this.clients) {
      client.alive = false;
      try {
        client.res.end();
      } catch {}
    }
    this.clients.clear();
  }
}
