--------------------------- MODULE SessionLog ---------------------------
(***************************************************************************)
(* How a page or a report reads the log of a Session that keeps changing  *)
(* (#6427). `readSessionLog` in packages/core/src/sessions/session-log.ts *)
(* no longer copies and validates the log. It borrows the log from DSH's  *)
(* `SessionQueryEngine.observeSession`, so this model holds both:          *)
(*   Tobs  takes one lease, reads the events and releases the lease.      *)
(*   DSH   (SessionObservationReader in dsh-session-query) prefers a live *)
(*         Session and keeps a few stored logs in a cache.                *)
(*                                                                         *)
(* Events are only ever appended, so a log is its length.                 *)
(* Each boolean constant is TRUE in the real code. FALSE removes that      *)
(* rule, so the broken configurations show what it buys.                   *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    Sessions,
    Readers,
    MaxEvents,
    Capacity,          \* stored logs the cache keeps (5 in DSH)
    ReleasesLease,     \* Tobs: `using` releases the lease
    PrefersLive,       \* DSH: an open Session is read from memory
    ChecksRevision,    \* DSH: a cached log is used only for the same revision
    StatBeforeRead     \* DSH: the revision is taken before the log is read

Closed == 0

VARIABLES
    stored,  \* events saved for each Session; also its revision
    live,    \* events of an open Session, or Closed
    cache,   \* stored logs, least recently used first
    leases,  \* leases that nobody released, by cached log
    reader   \* what each reader is doing

vars == <<stored, live, cache, leases, reader>>

Entry == [session : Sessions, revision : 1..MaxEvents, events : 1..MaxEvents]
Idle == [at |-> "idle"]

TypeOK ==
    /\ stored \in [Sessions -> 1..MaxEvents]
    /\ live \in [Sessions -> 0..MaxEvents]
    /\ \A i \in 1..Len(cache) : cache[i] \in Entry
    /\ leases \in [Entry -> 0..Cardinality(Readers)]
    /\ \A r \in Readers : reader[r].at \in {"idle", "stat", "read", "lease", "done"}

Init ==
    /\ stored = [s \in Sessions |-> 1]
    /\ live = [s \in Sessions |-> Closed]
    /\ cache = <<>>
    /\ leases = [e \in Entry |-> 0]
    /\ reader = [r \in Readers |-> Idle]

Now(s) == IF live[s] = Closed THEN stored[s] ELSE live[s]

-----------------------------------------------------------------------------
\* The Session itself: an Agent opens it, appends, saves and closes it.
Open(s) ==
    /\ live[s] = Closed
    /\ live' = [live EXCEPT ![s] = stored[s]]
    /\ UNCHANGED <<stored, cache, leases, reader>>

Append1(s) ==
    /\ live[s] # Closed
    /\ live[s] < MaxEvents
    /\ live' = [live EXCEPT ![s] = @ + 1]
    /\ UNCHANGED <<stored, cache, leases, reader>>

Save(s) ==
    /\ live[s] > stored[s]
    /\ stored' = [stored EXCEPT ![s] = live[s]]
    /\ UNCHANGED <<live, cache, leases, reader>>

Close(s) ==
    /\ live[s] = stored[s]
    /\ live' = [live EXCEPT ![s] = Closed]
    /\ UNCHANGED <<stored, cache, leases, reader>>

-----------------------------------------------------------------------------
\* The cache. An entry with a lease is never evicted.
Without(log, i) == SubSeq(log, 1, i - 1) \o SubSeq(log, i + 1, Len(log))
Position(s) == {i \in 1..Len(cache) : cache[i].session = s}
Dropped(s) == SelectSeq(cache, LAMBDA e : e.session # s)

RECURSIVE Evict(_, _, _)
Evict(log, held, keep) ==
    LET free == {i \in 1..Len(log) : held[log[i]] = 0 /\ log[i] \notin keep}
    IN IF Len(log) <= Capacity \/ free = {} THEN log
       ELSE Evict(Without(log, CHOOSE i \in free : \A j \in free : i <= j), held, keep)

Done(r, s, events, began) ==
    [reader EXCEPT ![r] = [at |-> "done", session |-> s, events |-> events, began |-> began]]

\* A live lease holds nothing: the events are the Session's own frozen objects.
FromLive(r, s, began) ==
    /\ reader' = Done(r, s, live[s], began)
    /\ UNCHANGED <<stored, live, cache, leases>>

Borrow(r, entry, log, began) ==
    /\ leases' = [leases EXCEPT ![entry] = @ + 1]
    /\ cache' = log
    /\ reader' = [reader EXCEPT ![r] = [at |-> "lease", entry |-> entry, began |-> began]]
    /\ UNCHANGED <<stored, live>>

Begin(r, s) ==
    /\ reader[r].at = "idle"
    /\ IF PrefersLive /\ live[s] # Closed
       THEN FromLive(r, s, Now(s))
       ELSE /\ reader' = [reader EXCEPT ![r] = [at |-> "stat", session |-> s, began |-> Now(s)]]
            /\ UNCHANGED <<stored, live, cache, leases>>

\* `stat` answered. The Session may have been opened while it ran.
Stat(r) ==
    /\ reader[r].at = "stat"
    /\ LET s == reader[r].session
           hits == {i \in Position(s) : ~ChecksRevision \/ cache[i].revision = stored[s]}
       IN IF PrefersLive /\ live[s] # Closed THEN FromLive(r, s, reader[r].began)
          ELSE IF hits # {}
          THEN LET i == CHOOSE i \in hits : TRUE
               IN Borrow(r, cache[i], Append(Without(cache, i), cache[i]), reader[r].began)
          ELSE /\ reader' = [reader EXCEPT ![r] =
                     [at |-> "read", session |-> s, began |-> reader[r].began,
                      revision |-> stored[s], events |-> stored[s]]]
               /\ UNCHANGED <<stored, live, cache, leases>>

\* The log arrives some time after the revision was taken.
Arrive(r) ==
    /\ reader[r].at = "read"
    /\ reader[r].events < stored[reader[r].session]
    /\ StatBeforeRead
    /\ reader' = [reader EXCEPT ![r].events = stored[reader[r].session]]
    /\ UNCHANGED <<stored, live, cache, leases>>

Prepare(r) ==
    /\ reader[r].at = "read"
    /\ LET s == reader[r].session
           entry == [session |-> s, events |-> reader[r].events,
                     revision |-> IF StatBeforeRead THEN reader[r].revision ELSE stored[s]]
           held == [leases EXCEPT ![entry] = @ + 1]
       IN IF PrefersLive /\ live[s] # Closed THEN FromLive(r, s, reader[r].began)
          ELSE Borrow(r, entry, Evict(Append(Dropped(s), entry), held, {entry}), reader[r].began)

\* `readSessionLog` takes the events and leaves the `using` block.
Release(r) ==
    /\ reader[r].at = "lease"
    /\ LET entry == reader[r].entry
           held == IF ReleasesLease THEN [leases EXCEPT ![entry] = @ - 1] ELSE leases
       IN /\ leases' = held
          /\ cache' = IF held[entry] = 0 THEN Evict(cache, held, {}) ELSE cache
          /\ reader' = Done(r, entry.session, entry.events, reader[r].began)
    /\ UNCHANGED <<stored, live>>

Again(r) ==
    /\ reader[r].at = "done"
    /\ reader' = [reader EXCEPT ![r] = Idle]
    /\ UNCHANGED <<stored, live, cache, leases>>

Next ==
    \/ \E s \in Sessions : Open(s) \/ Append1(s) \/ Save(s) \/ Close(s)
    \/ \E r \in Readers :
        \/ \E s \in Sessions : Begin(r, s)
        \/ Stat(r) \/ Arrive(r) \/ Prepare(r) \/ Release(r) \/ Again(r)

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* A read returns at least every event that was there when it began. Harm  *)
(* if broken: a page that reloads shows an older Session than before.      *)
NeverStale == \A r \in Readers : reader[r].at = "done" => reader[r].events >= reader[r].began

(* With no read running, the cache is back within its size and no lease is *)
(* left. Harm if broken: every large Session that was opened stays in      *)
(* memory until the Host restarts.                                         *)
NothingHeld ==
    (\A r \in Readers : reader[r].at # "lease") =>
        /\ Len(cache) <= Capacity
        /\ \A e \in Entry : leases[e] = 0
=============================================================================
