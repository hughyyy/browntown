import json
import subprocess
import sys
import time

WANT = sys.argv[1:] or ["bt-auth", "bt-chat-server", "bt-realtime", "bt-media", "bt-shell"]
DEADLINE = time.time() + 285


def snapshot():
    out = subprocess.run(
        ["herdr", "agent", "list"], capture_output=True, text=True, timeout=30
    ).stdout
    agents = json.loads(out)["result"]["agents"]
    by = {a.get("name"): a for a in agents}
    return [
        (
            n,
            by.get(n, {}).get("agent_status", "missing"),
            (by.get(n, {}).get("terminal_title") or "")[:44],
        )
        for n in WANT
    ]


prev = None
while True:
    rows = snapshot()
    print_rows = [f"{n}\t{s}\t{t}" for n, s, t in rows]
    stopped = [r for r in print_rows if r.split("\t")[1] != "working"]
    if stopped:
        print("STOPPED:")
        print("\n".join(stopped))
        sys.exit(0)
    statuses = [r.split("\t")[1] for r in print_rows]
    if prev is not None and statuses != prev:
        print("TRANSITION:")
        print("\n".join(print_rows))
    prev = statuses
    if time.time() >= DEADLINE:
        print("still working (6/6)")
        sys.exit(2)
    time.sleep(20)
