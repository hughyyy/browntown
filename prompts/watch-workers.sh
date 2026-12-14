#!/usr/bin/env bash
# Watch the six wave-1 workers. Prints only state transitions.
# Exit 0 = a worker left "working" (finished or blocked). Exit 2 = timeout, still working.
set -uo pipefail
deadline=$(( $(date +%s) + 285 ))
prev=""
while :; do
  cur=$(herdr agent list 2>/dev/null | python3 -c '
import json,sys
a=json.load(sys.stdin)["result"]["agents"]
want=["bt-auth","bt-chat-server","bt-realtime","bt-media","bt-stt","bt-shell"]
by={x.get("name"):x for x in a}
print("\n".join(f"{n}\t{by.get(n,{}).get(\"agent_status\",\"missing\")}\t{by.get(n,{}).get(\"terminal_title\",\"\")[:44]}" for n in want))
')
  stopped=$(printf '%s\n' "$cur" | awk -F'\t' '$2!="working"{print}')
  if [ -n "$stopped" ]; then
    echo "STOPPED:"
    printf '%s\n' "$stopped"
    exit 0
  fi
  if [ "$cur" != "$prev" ] && [ -n "$prev" ]; then
    echo "TRANSITION:"; printf '%s\n' "$cur"
  fi
  prev="$cur"
  if [ "$(date +%s)" -ge "$deadline" ]; then echo "still working (6/6)"; exit 2; fi
  sleep 20
done
