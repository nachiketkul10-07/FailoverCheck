FAILOVERCHECK

Implementation Plan

Milestones, ownership, tools, quality gates, risk controls, free deployment and release strategy

Document purpose

Milestones, ownership, tools, quality gates, risk controls, free deployment and release strategy. This document is one part of the six-document FailoverCheck baseline. The six documents are intended to be read together and maintained as a coordinated specification.

Document control

Contents

1. Delivery strategy and assumptions

2. Roles and tool ownership

3. Document dependencies and repository structure

4. Phased implementation roadmap

5. Development workflow

6. Testing and release gates

7. Deployment sequence

8. Risk register and contingency

9. Portfolio release checklist

1. Delivery strategy and assumptions

Deliver FailoverCheck as a sequence of verified vertical slices. Prove the database cluster and real failover before investing heavily in dashboard animation. At the same time, establish the design system early so the final interface is cohesive. The final public release is conditional on the Render Free resource feasibility gate and card-free frontend hosting setup.

1.1 Delivery principles

Prove real PostgreSQL replication and Patroni failover before building all product surfaces.

Freeze API and run-state contracts before parallel UI/backend integration.

Codex is the primary implementation agent for the complete repository; use design tools as accelerators, not authorities for behavior.

Every feature has acceptance evidence and tests.

A dashboard metric is not complete until its source and calculation are defined.

No paid resources, card entry or laptop hosting.

Deployment is a release gate, not a documentation-only task.

2. Roles and tool ownership

3. Document dependencies and repository structure

4. Phased implementation roadmap

5. Development workflow

Inspect current workspace, Git status and all existing files before edits.

Read the six documents and AGENTS.md before changing code.

Implement backend cluster and API in small coherent commits.

Use design tools for visual exploration; implement approved screens using shared tokens/components.

After each feature, run format, lint, unit and relevant integration tests.

Do not accept changes to API/state/schema without updating dependent docs and OpenAPI.

Capture screenshots at required viewport widths and review every route/state.

Maintain IMPLEMENTATION_STATUS.md with completed, failed, blocked and unverified items.

5.1 Codex tool behavior

Discover available frontend/design, browser, GitHub and deployment tools/skills before using them.

Use connected GitHub integration if available; otherwise use official git/CLI flows.

Use AWS Amplify integration or official browser flow if available. If onboarding asks for payment card, stop and use static-host fallback.

Use Render dashboard/CLI integration if available; do not create paid services.

Request user approval only for external sign-in, permission or account linking; continue after approval.

Do not promise background work; execute all available steps in the current session.

6. Testing and release gates

6.1 Test matrix

7. Deployment sequence

Verify all local and CI tests; create public GitHub repository.

Build and run the single-container image with resource profiling.

Create one Render Free web service with no disk, database, worker, scaling or add-on. Configure health check `/health/live` and bind to `0.0.0.0:$PORT`.

Verify startup and cluster readiness; gather actual cgroup metrics.

Run three consecutive remote failover tests through the Render API.

Connect GitHub frontend repository to AWS Amplify Basic; configure Vite build and `VITE_API_BASE_URL`.

If AWS asks for card/payment details, stop; deploy frontend to Cloudflare Pages Free instead.

Verify public frontend → actual Render backend → real Patroni failover.

Check provider plans/settings and ensure no paid overages/resources are enabled.

Publish public links and measured limitations.

8. Risk register and contingency

9. Portfolio release checklist

Public website URL works independently of developer laptop.

Public GitHub repository and CI badge/link are available.

Backend URL returns liveness and truthful status.

Recruiter can trigger actual remote failover without signing in.

Actual Patroni promotion, HAProxy routing and successful application write are evidenced.

Three consecutive remote failover runs pass.

Dashboard charts show actual measurements only.

All reports download and match event evidence.

Single-host lab, cold-start, ephemeral storage and service quota limitations are disclosed.

Amplify Basic or static fallback is confirmed; no card entered and no paid services created.

Screenshots cover desktop/mobile and major product routes.

No critical security, accessibility or visual defects remain.
