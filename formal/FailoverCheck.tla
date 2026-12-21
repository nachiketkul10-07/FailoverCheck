--------------------------- MODULE FailoverCheck ---------------------------
(*
  Formal state-transition model for FailoverCheck's two-node Patroni + etcd
  leadership protocol. Models Primary, Replica, Failure, DCSUnavailable,
  LeaseExpiry, Promotion, Demotion, and Rejoin.
  Production request paths never execute TLC; this runs offline / in CI.
*)
EXTENDS Naturals, FiniteSets

CONSTANTS Nodes \* e.g. {"pgA", "pgB"}

VARIABLES
  role,          \* [Nodes -> {"primary", "replica", "down"}]
  writable,      \* [Nodes -> BOOLEAN]
  dcsReachable,  \* BOOLEAN
  leaseHolder,   \* Nodes \cup {"none"}
  leaseExpired   \* BOOLEAN

vars == <<role, writable, dcsReachable, leaseHolder, leaseExpired>>

TypeOK ==
  /\ role \in [Nodes -> {"primary", "replica", "down"}]
  /\ writable \in [Nodes -> BOOLEAN]
  /\ dcsReachable \in BOOLEAN
  /\ leaseHolder \in Nodes \cup {"none"}
  /\ leaseExpired \in BOOLEAN

Init ==
  /\ \E p \in Nodes :
       /\ role = [n \in Nodes |-> IF n = p THEN "primary" ELSE "replica"]
       /\ writable = [n \in Nodes |-> (n = p)]
       /\ leaseHolder = p
  /\ dcsReachable = TRUE
  /\ leaseExpired = FALSE

(* Primary process crashes unexpectedly; lease does not immediately clear *)
PrimaryCrash(n) ==
  /\ role[n] = "primary"
  /\ role' = [role EXCEPT ![n] = "down"]
  /\ writable' = [writable EXCEPT ![n] = FALSE]
  /\ UNCHANGED <<dcsReachable, leaseHolder, leaseExpired>>

(* DCS connectivity is interrupted; current primary self-fences *)
DCSIsolate ==
  /\ dcsReachable = TRUE
  /\ dcsReachable' = FALSE
  /\ writable' = [n \in Nodes |-> FALSE]
  /\ UNCHANGED <<role, leaseHolder, leaseExpired>>

DCSRestore ==
  /\ dcsReachable = FALSE
  /\ dcsReachable' = TRUE
  /\ writable' = [n \in Nodes |-> (role[n] = "primary" /\ leaseHolder = n /\ ~leaseExpired)]
  /\ UNCHANGED <<role, leaseHolder, leaseExpired>>

(* Lease expires when leader is down or isolated *)
LeaseExpire ==
  /\ dcsReachable = TRUE
  /\ leaseHolder /= "none"
  /\ role[leaseHolder] /= "primary"
  /\ ~leaseExpired
  /\ leaseExpired' = TRUE
  /\ leaseHolder' = "none"
  /\ UNCHANGED <<role, writable, dcsReachable>>

(* Surviving replica promotes only when DCS is reachable and lease is free *)
PromoteReplica(n) ==
  /\ dcsReachable = TRUE
  /\ leaseHolder = "none"
  /\ role[n] = "replica"
  /\ role' = [role EXCEPT ![n] = "primary"]
  /\ writable' = [writable EXCEPT ![n] = TRUE]
  /\ leaseHolder' = n
  /\ leaseExpired' = FALSE
  /\ UNCHANGED <<dcsReachable>>

(* Planned switchover: current primary demotes before replica promotes *)
PlannedDemote(n) ==
  /\ dcsReachable = TRUE
  /\ role[n] = "primary"
  /\ leaseHolder = n
  /\ role' = [role EXCEPT ![n] = "replica"]
  /\ writable' = [writable EXCEPT ![n] = FALSE]
  /\ leaseHolder' = "none"
  /\ leaseExpired' = TRUE
  /\ UNCHANGED <<dcsReachable>>

(* Crashed node rejoins as non-writable replica *)
RejoinAsReplica(n) ==
  /\ role[n] = "down"
  /\ role' = [role EXCEPT ![n] = "replica"]
  /\ writable' = [writable EXCEPT ![n] = FALSE]
  /\ UNCHANGED <<dcsReachable, leaseHolder, leaseExpired>>

Next ==
  \/ \E n \in Nodes :
       PrimaryCrash(n) \/ PromoteReplica(n) \/ PlannedDemote(n) \/ RejoinAsReplica(n)
  \/ DCSIsolate \/ DCSRestore \/ LeaseExpire

Spec == Init /\ [][Next]_vars

(* Core Safety Invariant: At most one node is ever writable primary *)
AtMostOnePrimary ==
  Cardinality({n \in Nodes : writable[n] = TRUE}) <= 1

LeaderMatchesWritable ==
  \A n \in Nodes : writable[n] => (role[n] = "primary" /\ leaseHolder = n)
=============================================================================
