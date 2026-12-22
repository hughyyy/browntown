// Minimal host bridge for BrownTown mini-apps (docs/09-miniapps.md §6).
// Usage: const host = await connect(); await host.call("ctx"); host.on("session.updated", fn);
export async function connect() {
  const pending = new Map();
  const handlers = new Map();
  let nextId = 1;
  const ready = new Promise((resolve) => {
    const onReady = (e) => {
      if (e.source !== window.parent) return;
      const m = e.data;
      if (m && m.v === 1 && (m.kind === "event") && m.event === "host.ready") {
        window.removeEventListener("message", onReady);
        resolve();
      }
    };
    window.addEventListener("message", onReady);
  });
  window.addEventListener("message", (e) => {
    if (e.source !== window.parent) return;
    const m = e.data;
    if (!m || m.v !== 1) return;
    if (m.kind === "res" && pending.has(m.id)) {
      const { resolve, reject, timer } = pending.get(m.id);
      clearTimeout(timer);
      pending.delete(m.id);
      m.ok ? resolve(m.result) : reject(Object.assign(new Error(m.error?.message ?? "bridge error"), { code: m.error?.code }));
    } else if (m.kind === "event" && handlers.has(m.event)) {
      for (const fn of handlers.get(m.event)) fn(m.data);
    }
  });
  await ready;
  return {
    call(method, params) {
      const id = `r${nextId++}`;
      return new Promise((resolve, reject) => {
        const ms = method === "attach" ? 60000 : 5000;
        const timer = setTimeout(() => { pending.delete(id); reject(Object.assign(new Error("timeout"), { code: "timeout" })); }, ms);
        pending.set(id, { resolve, reject, timer });
        window.parent.postMessage({ v: 1, id, kind: "req", method, params }, "*");
      });
    },
    on(event, fn) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event).add(fn);
    },
  };
}
