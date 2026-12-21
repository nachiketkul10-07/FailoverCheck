FAILOVERCHECK

UI/UX Design Brief

Visual system, SaaS dashboard, screen specifications, interaction states, animation choreography and frontend quality gates

Document purpose

Visual system, SaaS dashboard, screen specifications, interaction states, animation choreography and frontend quality gates. This document is one part of the six-document FailoverCheck baseline. The six documents are intended to be read together and maintained as a coordinated specification.

Document control

Contents

1. Experience objectives and visual direction

2. Information architecture and application shell

3. Design tokens and component system

4. Dashboard and analytics specifications

5. Screen-by-screen specifications

6. Motion and animation system

7. Responsive behavior

8. Accessibility and interaction states

9. Visual QA and acceptance scorecard

10. Frontend implementation handoff

1. Experience objectives and visual direction

FailoverCheck should feel like a premium database reliability control room: technically credible, precise, fast to scan and visually memorable. The UI must communicate the difference between API availability, cluster readiness, primary role, replica health, active failure injection and verified recovery. The experience should be polished enough for a senior backend/platform engineering recruiter while remaining understandable to a visitor who has never used Patroni.

1.1 Visual language

Premium dark-first interface with an equally complete light theme.

Graphite/navy canvas; layered surfaces; electric blue for primary actions; teal for verified infrastructure state; amber for degraded/caution; red for failure.

High-quality typography with strong data hierarchy and tabular numerals for timings/counts.

Subtle 1px borders, restrained depth and selective highlight surfaces.

Technical diagrams and topology visuals should be crisp and readable, not ornamental.

No excessive glassmorphism, noisy gradients, neon glow overload, oversized cards or generic template aesthetics.

2. Information architecture and application shell

2.1 Desktop shell

Sidebar width 248 px expanded; 72 px collapsed icon rail.

Top bar height 64 px with breadcrumb, backend status, theme switch and concise external links.

Main content max-width 1440 px; 12-column grid; 24 px desktop gutters.

Global status ribbon must distinguish API and cluster status.

Page headers use title, concise description, primary action and contextual metadata.

Navigation retains accessible names and tooltips when collapsed.

3. Design tokens and component system

3.1 Core component inventory

4. Dashboard and analytics specifications

4.1 Main dashboard layout

4.2 KPI cards

Every KPI shows a label, value, unit, source context and timestamp.

Recovery time uses ms or s and is based on the defined failover measurement.

Failed requests is a count with denominator context where possible.

Replication lag displays the measured unit (bytes/time) and sample time.

If there are no runs, display “No runs yet” and a CTA; never show a fabricated zero trend.

Do not animate numeric values from zero on initial render; update values discreetly when new server data arrives.

4.3 Analytics charts

5. Screen-by-screen specifications

5.1 Playground composition

Scenario cards include title, what will fail, impact, expected observations, max duration and whether it is destructive.

Preflight checklist lists database roles, replica health, DCS, HAProxy, active-run lock and resource headroom.

Run confirmation names the exact scenario and warns that the isolated demo cluster will be modified/reset.

During run show event stream, progress phase, elapsed time, current roles and request outcomes in adjacent regions.

Terminal result has separate badges for infrastructure promotion, routing verification and application write recovery.

6. Motion and animation system

Motion must explain state change, preserve spatial context, confirm actions and create a polished sense of responsiveness. It must not conceal a failed event, delay control activation or imply that a database has recovered before the backend confirms it.

Figure 2. Motion durations and intended purposes. Durations are initial tokens and must be verified in the implementation.

Use Motion for React or CSS transitions; do not add a second animation framework without a need.

Animate topology promotion with a subtle path highlight and role badge transition only after server-confirmed leader change.

Never show a green successful write state before SQL verification returns.

Avoid looping/pulsing indicators except a restrained live connection marker; always pair with a text label.

Do not animate financial-style or critical metric values through artificial count-ups.

Respect `prefers-reduced-motion`; no nonessential animation should remain required to understand status.

7. Responsive behavior

Mandatory viewport QA: 360, 390, 430, 768, 1024, 1280, 1440 and 1920 CSS pixels; verify 200% browser zoom. No clipped controls, horizontal page overflow or unreadable chart labels.

8. Accessibility and interaction states

Target WCAG 2.2 AA practices; no claim of certification without full audit.

All controls are keyboard reachable with clear visible focus.

Status never relies on color alone; use text/icon and accessible labels.

Charts provide concise text summaries and accessible data-table alternatives.

Dialogs manage focus, support safe Escape/cancel and restore focus to trigger.

Live test events use polite status announcements; avoid announcing every high-frequency metric tick.

All form fields have labels, hints and specific validation messages.

Reduced-motion preference is respected globally.

9. Visual QA and acceptance scorecard

Release review target: >=4.5/5 overall, with no critical defect in the playground, status display, data readability, responsive behavior or keyboard flow. The target is a review threshold, not a promise of subjective perfection.

10. Frontend implementation handoff
