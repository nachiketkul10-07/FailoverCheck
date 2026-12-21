# Deployment Guide ($0 Free Tier Only)

## 1. Backend: Render Free Docker Web Service
- **Plan**: Free (`render.yaml` sets `plan: free`, `runtime: docker`, `healthCheckPath: /health/live`).
- **No persistent disk**, **no managed database**, **no paid add-ons**.
- **Environment variables**:
  - `CORS_ALLOW_ORIGINS`: exact deployed frontend origin (e.g. `https://<app>.amplifyapp.com` or `https://<app>.pages.dev`)
  - `TRUST_PROXY_HEADERS`: `true`
  - `GITHUB_REPO_URL`: public GitHub repository URL

## 2. Frontend: AWS Amplify Basic (or Cloudflare Pages Free Fallback)
- **Plan**: AWS Amplify Basic ($0/month, overages disabled). If AWS requests a payment card, **stop** and deploy to **Cloudflare Pages Free** instead.
- **Root directory**: `frontend/` (`amplify.yml` included)
- **Build command**: `npm ci && npm run build` (or `npm install && npm run build`)
- **Output directory**: `dist`
- **Environment variable**: `VITE_API_BASE_URL` = exact deployed Render backend `https://...onrender.com` URL.
