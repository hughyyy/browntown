// Starter mini-app: shows the channel members and a counter persisted with `storage`.
import { connect } from "./bridge.js";

const host = await connect();
const ctx = await host.call("ctx");
const session = await host.call("session");

document.getElementById("title").textContent = ctx.appId;
document.getElementById("who").textContent = ctx.viewer.displayName;
const root = document.getElementById("root");

const saved = await host.call("storage.get", { key: "count" });
let count = typeof saved.value === "number" ? saved.value : 0;

function render() {
  root.innerHTML = "";
  const p = document.createElement("p");
  p.textContent = `${ctx.members.length} member(s) in #${ctx.conversation.name} — pot ${session.pot} — count ${count}`;
  const b = document.createElement("button");
  b.textContent = "Increment";
  b.onclick = async () => {
    count += 1;
    await host.call("storage.set", { key: "count", value: count });
    render();
  };
  root.append(p, b);
}
render();
