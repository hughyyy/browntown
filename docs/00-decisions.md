# 00 — Decisions

Two lists: what is settled, and what is still open. An open item is answered in the
decision log first, then the affected docs are updated in the same commit.

Settled decisions carry the source: **user** (stated in the brief), **env** (fact of the
host or workspace), **proposal** (recommended, awaiting confirmation).

## Settled

| ID | Decision | Source |
|----|----------|--------|
| D-01 | Product is a private, self-hosted chat replacing one WhatsApp group. | user |
| D-02 | Scale ceiling: ≤10 registered users. Optimise for correctness and security, not concurrency. | user |
| D-03 | Conversation kinds: DM, group, channel. Channels are visible to all registered users. | user |
| D-04 | Message payloads: text + emoji, images, GIFs, voice notes. | user |
| D-05 | Voice notes are transcribed automatically by the server. | user |
| D-06 | Transcript display is a reader preference with three modes: always under the bubble, revealed while listening, hidden until toggled. | user |
| D-07 | Profile: avatar, editable display name, status message, presence (`online`/`away`/`offline`). | user |
| D-08 | Users can search the directory and add people to groups. | user |
| D-09 | UI: clean and modern, several colour themes, each in light and dark. | user |
| D-10 | Hosting target: the existing Linode `108781199` (ap-southeast, 4 vCPU / 8 GB). | user + env |
| D-11 | Deployment follows the host's existing idiom: one compose project at `/opt/browntown`, no published host ports, routed by the existing Traefik edge via a file-provider route. | env |
| D-12 | Repo lives at `04-web-ui/browntown` in the workstation layout; lowercase kebab-case per `CONVENTIONS.md`. | env |
| D-13 | Server-rendered nothing: a TypeScript HTTP+WebSocket service plus a built SPA, one deployable unit. | proposal |
| D-14 | No end-to-end encryption in v1: TLS in transit, disk encryption at rest, server-side search and transcription. | proposal |

## Open

| ID | Question | Round |
|----|----------|-------|
| O-1 | Public hostname and TLS path (which zone, Cloudflare proxy vs direct, certificate source). | 1 |
| O-2 | Application stack and runtime (Node vs Bun, framework, SQLite driver). | 1 |
| O-3 | Auth model details (invite vs open registration, password policy, passkeys). | 1 |
| O-4 | Media storage location (host disk vs Object Storage). | 1 |
| O-5 | Transcription engine and where it runs (local CPU Whisper vs hosted API). | 1 |
| O-6 | Transcript defaults and the exact toggle behaviour. | 1 |
| O-7 | GIF sourcing (upload only, URL unfurl, third-party search provider). | 1 |
| O-8 | v1 chat-surface scope: typing, reactions, edit/delete, search, receipts. | 1 |
| O-9 | Channel posting model and who may create channels. | 1 |
| O-10 | Invite/onboarding identity: how a person proves who they are without email. | 2 |
| O-11 | Backup destination and retention, and whether Linode Backups is enabled. | 2 |
| O-12 | Client surface: PWA install, Web Push notifications, offline behaviour. | 2 |
| O-13 | Palette set and design-token source (`vuedemonde` reuse?). | 2 |
| O-14 | CI/CD: Forgejo runner vs manual pull, image build location, migration policy. | 3 |
| O-15 | Operability: log shipping, uptime check, alerting. | 3 |
| O-16 | Moderation and abuse: message deletion rules, retention after leave. | 3 |
