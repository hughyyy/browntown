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
| Image | `browntown-app:<git-sha>` built on the host or pulled from a registry (O-14) |
| Route | `/etc/traefik/dynamic/browntown.yml` |
| Certificate | depends on O-1: Cloudflare Origin cert (proxied) or `le` DNS-01 (direct) |
| Health | `/healthz` polled by the compose healthcheck |
| Backup | nightly SQLite `.backup` + media manifest off-box (O-11) |

## 5. Cost

Incremental cost of BrownTown on this host: **$0** — CPU, memory, disk and transfer are
already paid for, and 5 TB/month of transfer dwarfs a ten-person chat. Object Storage
(if chosen in O-4) starts at the smallest bucket tier; a new domain (O-1) is the only
likely new line item.
