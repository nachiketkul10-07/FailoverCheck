FAILOVERCHECK

Product Requirements Document (PRD)

Product vision, audience, feature scope, requirements, acceptance criteria and portfolio success measures

Document purpose

Product vision, audience, feature scope, requirements, acceptance criteria and portfolio success measures. This document is one part of the six-document FailoverCheck baseline. The six documents are intended to be read together and maintained as a coordinated specification.

Document control

Contents

1. Product context and vision

2. Users and jobs-to-be-done

3. Goals, non-goals and MVP boundary

4. Functional requirements

5. Non-functional requirements

6. UX and analytics quality requirements

7. Acceptance criteria and success measures

8. Risks, assumptions and open decisions

9. Glossary and document control

1. Product context and vision

FailoverCheck is a public, browser-accessible PostgreSQL reliability testing application. It lets a visitor trigger bounded failure scenarios against a remotely hosted, disposable two-node PostgreSQL laboratory managed by Patroni. It observes the application connection path, leader election, replica promotion, routing recovery and transaction outcomes, then presents measured evidence.

1.1 Problem statement

PostgreSQL high availability is not proven solely because a standby can be promoted. An application can continue using stale sessions, fail to reconnect, route writes to a read-only node or mishandle transactions whose commit outcome is uncertain. Developers need repeatable tests that exercise the application-facing database path and provide a clear recovery timeline.

1.2 Product principles

Real infrastructure before visual claims: every live test must control actual PostgreSQL and Patroni processes.

Evidence before conclusion: test results must link to observed events, measurements and verification queries.

Truthful states: unavailable, initializing, running, failed and completed are distinct states.

Safety by default: public users receive only bounded scenario controls, never shell, SQL or cluster-admin access.

Free-tier transparency: disclose cold starts, resource constraints, ephemeral data and single-host limitations.

Recruiter-first access: no account or installation is required to view the live playground.

A1 visual quality with purpose: motion and dashboards clarify operational state rather than decorate it.

2. Users and jobs-to-be-done

2.1 Jobs-to-be-done

When I open the playground, I want to know whether the backend and cluster are actually ready before starting a test.

When I trigger a primary failure, I want to see the real Patroni promotion and the moment application writes recover.

When a test fails, I want precise evidence and a safe cleanup path rather than a misleading success badge.

When I review the project, I want to inspect architecture, test methodology, limitations and downloadable results.

3. Goals, non-goals and MVP boundary

3.1 MVP in scope

Public landing page, service status and playground.

Actual remote two-process PostgreSQL topology with streaming replication, Patroni agents and etcd DCS, subject to resource gate.

HAProxy stable endpoint and controlled Toxiproxy network fault injection.

Primary crash/promotion scenario, planned switchover, stale connection recovery, network interruption and interrupted-transaction demonstration.

Bounded concurrent workload, request/latency metrics and cluster topology.

Live run timeline, run history within the active service boot, browser-local saved reports.

JSON, HTML and JUnit XML report export.

Public GitHub source repository and CI integration tests.

3.2 Explicit non-goals

A production-grade managed database service or paid multi-tenant SaaS.

Multi-region, multi-host, cross-zone or disaster-recovery guarantees.

Arbitrary customer database URLs, arbitrary SQL, arbitrary shell commands or user-supplied workloads.

Persistent long-term server-side history on Render Free.

Guaranteed always-on availability; Render Free cold starts and service restarts must be disclosed.

Exactly-once guarantees for arbitrary application business transactions.

A substitute for a customer’s own production resilience testing or SRE review.

4. Functional requirements

5. Non-functional requirements

6. UX and analytics quality requirements

The dashboard must use real cluster state and run measurements; before data exists, show a designed empty state rather than zero-filled invented history.

Charts must include units, time windows, axes, tooltips and source meaning.

Use animation for focus, continuity and state transition; avoid continuous decorative motion.

Show server wake-up/cluster initialization separately. API liveness is not cluster readiness.

Use explicit status labels such as Healthy, Initializing, Unavailable, Running, Failed, Completed and Capacity limited.

7. Acceptance criteria and success measures

7.1 Product success measures

Recruiter task completion: visitor can start a test and locate the report without instructions.

Evidence completeness: every run includes primary/replica observations, failover event, routing verification and final SQL check.

Reliability: three consecutive remote failover tests pass in the deployed free environment.

Frontend quality: design review score >=4.5/5 against the UI/UX scorecard with no critical usability defects.

Zero-cost compliance: no paid plan, no payment card and no billable external service enabled.

8. Risks, assumptions and open decisions

9. Glossary and document control
