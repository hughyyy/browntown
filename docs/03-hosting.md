# 03 — Hosting

The host as observed on **2026-12-14**. `[V]` = verified by reading the host or the
Linode API today; `[I]` = inference.

## 1. The instance

| Property | Value |
|----------|-------|
| Linode id / label | `108781199` / `ubuntu-ap-southeast` `[V]` |
| Type | `g6-dedicated-4` — 4 vCPU, 8 GB RAM, 160 GB disk, 5 TB transfer `[V]` |
| Region | `ap-southeast` (Sydney) `[V]` |
| Image | `linode/ubuntu24.04`, kernel `6.8.0-147-generic` `[V]` |
| Addresses | `172.105.177.160`, `2400:8907::2000:4cff:fe94:853b/128` `[V]` |
| Created / last resize | 2026-10-21 / 2026-11-09 (upsized from a smaller plan) `[V]` |
| Cloud Firewall | `slop` (id `216980010`), inbound DROP except TCP 22 and 443 `[V]` |
| Object Storage | none provisioned `[V]` |
| Volumes / VPC | none `[V]` |
| Backups | not visible on the instance record → believed disabled `[?]` — confirm in the dashboard |

Note the firewall: **port 80 is closed at the cloud edge**, so ACME HTTP-01 is
impossible and the existing edge already reflects that (DNS-01 and TLS-ALPN only).

## 2. Live capacity

Measured over SSH (`sichbilden-dev` → `root@172.105.177.160`) `[V]`:

| Metric | Value |
|--------|-------|
| Uptime | 34 days |
| Load average | 0.08 / 0.14 / 0.10 |
| Memory | 1.2 GiB used of 7.8 GiB; 6.5 GiB available; 495 MiB swap |
| Disk | 13 GB used of 157 GB (9%) |
| Listening (host) | 22 (sshd), 80/443 (docker-proxy → Traefik), 8787 (gaiacontrol-server, loopback) |

Seven compose projects already run, none of them resource-hungry at idle. A chat server
for ten people and a CPU Whisper worker fit comfortably; the constraint on this box is
disk and CPU bursts, not memory.

## 3. The edge, and the idiom to follow

`suite-edge-traefik-1` (`traefik:v3.7.16`) owns `:80` and `:443` `[V]`.

| Fact | Value |
|------|-------|
| Config file | `/opt/sichbilden/deploy-identity/deploy/edge/traefik.prod.yml` |
| Dynamic config | `/etc/traefik/dynamic/*.yml`, file provider with `watch: true` |
| Entrypoints | `web` (:80 → redirect), `websecure` (:443, default `certResolver: le`) |
| `le` resolver | Let's Encrypt **DNS-01 via Cloudflare**, wildcard-capable |
| `le-tls` resolver | TLS-ALPN-01, for zones the DNS token cannot write (e.g. `aptget.sh`) |
| Cloudflare-proxied apps | Cloudflare Origin Certificate mounted from `dynamic/certs/`, router uses `tls: {}` to opt out of ACME (see `ttb.yml`) |
| Docker provider | not enabled — the socket is never mounted; routes are files |
| Edge network | external bridge `suite-edge`; apps join it and publish no host ports |
| Existing zones | `timetobrown.men` (CF-proxied), `sichbilden.dev`, `aptget.sh` |

The working pattern, from `/opt/ttb/compose.yaml` and `dynamic/ttb.yml` `[V]`:

1. `/opt/browntown/compose.yaml`, `name: browntown`, image pinned by digest, `restart:
   unless-stopped`, healthcheck, log rotation, `networks: suite-edge` with an alias.
2. A route file in the edge's dynamic directory: router → `http://browntown-app:3000`,
   a security-headers middleware, `tls: {}` when using an Origin cert.
3. Content/data as bind mounts under `/opt/browntown/`, never in the image.
4. Deploy = `docker compose up -d` on the host after the image is present.

## 4. What BrownTown adds

| Item | Value |
|------|-------|
| Compose project | `/opt/browntown` (`app` + `stt`), joins `suite-edge` |
| Data | `/opt/browntown/data` — `browntown.db`, `media/`, `logs/` |
| Source | GitHub `main` (private repo, read-only deploy key on the host). `browntown-deploy.timer` checks every two minutes; a changed commit runs `bin/deploy-from-main.sh` → `git reset --hard` tracked files only → `deploy.sh` (tags images with the sha, builds, restarts). `deploy/push.sh` remains as a manual fallback and never deletes host files (`deploy/.env`, `data/` excluded) |
| Route | `/etc/traefik/dynamic/browntown.yml`, modelled on `ttb.yml`: CF-only IP allowlist + security headers + `tls: {}` |
| Certificate | Cloudflare Origin Certificate at `dynamic/certs/browntown.pem` / `.key` (0600) |
| Health | `/healthz` polled by the compose healthcheck and by a workstation cron (`D-19`) |
| Backup | nightly `sqlite3 .backup` + media rsync, pulled from the workstation, age-encrypted (`D-16`) |

## 5. Activation steps (manual, in the Cloudflare dashboard)

1. `browntown.timetobrown.men` → A `172.105.177.160` and AAAA
   `2400:8907::2000:4cff:fe94:853b`, **proxied**.
2. Cloudflare → SSL/TLS → Origin Server → create an Origin Certificate for
   `browntown.timetobrown.men`, install as `dynamic/certs/browntown.{pem,key}`.
3. Set the zone's SSL mode to Full (strict) if it is not already, since `ttb` already
   relies on that.
4. Add the route file; Traefik reloads on write.

Cloudflare's proxy terminates idle WebSockets, so the client heartbeat is 25 s. Uploads
stay under 25 MB, well inside the proxy's request limit.

## 6. Cost

Incremental cost of BrownTown on this host: **$0**. CPU, memory, disk and transfer are
already paid for; media lives on the local disk (`D-24`); the hostname is a subdomain of a
zone already proxied by Cloudflare (`D-15`); Klipy's key is free (`D-27`). The only new
spend would be a hosted transcription engine if one is ever swapped in (`D-25`).

## 7. Deployed state (2026-12-14, before DNS)

Verified on the host with the hostname still unproxied:

| Check | Result |
|-------|--------|
| `browntown-app:a9123a1` built | yes — build stage moved to `node:24-bookworm` because better-sqlite3 has no prebuild for this ABI and node-gyp needs python3/make/g++ |
| app container | healthy, `/healthz` → `{"ok":true,"db":"ok","version":"a9123a1"}` |
| SPA | `/` → 200 `text/html` |
| `browntown-stt:a9123a1` | built, running, downloading `faster-whisper-small` into the `stt-models` volume |
| data | `/opt/browntown/data` (bind), owned 1000:1000 — a root-owned bind mount made SQLite answer `SQLITE_CANTOPEN` on the first attempt |
| admin | `create-admin.js --handle bernie --admin` minted a single-use invite for the real origin |
| route | installed in the edge's watched directory (`/opt/sichbilden/deploy-identity/deploy/edge/dynamic/browntown.yml` + `browntown-tls.yml`) |
| DNS | `browntown.timetobrown.men` A → `172.105.177.160`, AAAA → `2400:8907::2000:4cff:fe94:853b`, both proxied (zone SSL was already Full strict) |
| certificate | Cloudflare Origin CA via the API (valid to 2041-12-10), key generated on the host at `dynamic/certs/browntown.key` (0600) |
| public smoke | `/healthz` 200 JSON, `/` 200 HTML, hashed JS 377 kB, manifest and `sw.js` 200, `wss://…/ws` upgraded and delivered `hello` + `presence.changed` |
| session smoke | invite accepted over TLS, conversation created, message sent and paged back, throwaway account and its group removed |
| backups | `deploy/backup-pull.sh` ran for real: 176 kB snapshot pulled and read back; scheduled by a user timer at 03:17 with `Persistent=true` |
| probe | `deploy/health-probe.sh` on a 5-minute user timer; alerts only after two failures when `ALERT_WEBHOOK` is set |

The Cloudflare side was done through the authenticated Cloudflare MCP: proxied records created,
an Origin CA certificate issued from a CSR generated on the host, and the route installed in the
edge's real dynamic directory (`/opt/sichbilden/deploy-identity/deploy/edge/dynamic` — not
`/etc/traefik/dynamic`, which is the host path and is not what the container mounts).

Remaining operator items: `KLIPY_API_KEY` in `deploy/.env` (search stays disabled without it),
an `ALERT_WEBHOOK` for the probe, and `age` if encrypted-at-rest backups on this workstation are
wanted — the script warns and leaves the snapshot plaintext until a recipient key exists.
