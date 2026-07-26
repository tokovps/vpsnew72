# Audit Render Web Service Native Node.js

Paket ini disiapkan khusus untuk Render Web Service dan tidak menggunakan Docker.

## Perubahan

- `Dockerfile` dihapus.
- `.dockerignore` dihapus.
- `render.yaml` tetap memakai `runtime: node`.
- Smoke test memastikan Dockerfile tidak ada dan blueprint tidak memakai runtime Docker.
- Build command memakai npm secara native.
- Start command memakai `npm start`.
- Health check menggunakan `/health`.

## Pengaturan Render

- Service Type: Web Service
- Runtime: Node
- Build Command: `npm ci --omit=dev --no-audit --no-fund && npm run build:render`
- Start Command: `npm start`
- Health Check Path: `/health`
