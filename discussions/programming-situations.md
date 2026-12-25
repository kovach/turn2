December 24, 2026 · Turn revision `37cf607`

> **Prompt**
>
> how can you explain/justify the semantic features? what do you think are the core goals of this language’s designer, if you consider it as a work in progress?

<a id="contents"></a>

**Table of contents**

1. [What is the fundamental problem?](#section-1)
2. [The situation, rather than the procedure, as the unit of organization](#section-2)
3. [Why intervals?](#section-3)
4. [Why a partial order rather than a sequence?](#section-4)
5. [Why three assertion operators?](#section-5)
6. [Why matching changes the current context](#section-6)
7. [Why facts are persistent and state is derived](#section-7)
8. [Why interaction is a language primitive](#section-8)
9. [Why exceptions are not conventional exceptions](#section-9)
10. [Why Spirit Island is such a good research problem](#section-10)
11. [What I think the designer's core goals are](#section-11)
12. [The major unresolved design tensions](#section-12)
13. [My strongest interpretation of the project](#section-13)
14. [Related work: who gets to change what happens?](#related-work)

**Response from astra-6.3**

I think the most interesting way to understand Turn is to take seriously the distinction, mentioned in the README, between **programming algorithms and programming situations**.

If I were reconstructing the designer's intentions from the language itself, I would say that Turn is an attempt to discover what programming would look like if its fundamental subject matter were *what happens, under what circumstances, and with what consequences*, rather than *what operations a machine should perform*.

Spirit Island is an exceptionally good test case for this ambition, but I don't think a board game programming language is the ultimate objective.

<a id="section-1"></a>

## 1. What is the fundamental problem?

Consider a few ordinary statements:

- During a player's turn, they may move one of their pieces.
- Whenever a piece enters a forest, it loses one health.
- While it is raining, forests do not cause damage.
- If the piece is destroyed, its owner must choose a replacement.
- After all players have taken their turns, the round ends.

These are perfectly comprehensible descriptions of a system. They specify a great deal about its behavior. But they don't constitute an algorithm.

In particular, they don't specify:

- Which part of the system owns the behavior.
- Which conditions should be checked first.
- How information should be communicated between rules.
- How to maintain the current state.
- How to suspend and resume execution during interaction.
- Where to insert the exception concerning rain.
- How to represent the passage of time.

A conventional programmer has to supply all of this. Much of the resulting program is concerned with distinctions that were entirely absent from the original description.

I think the designer is asking:

> How much of that additional structure is actually necessary to express the meaning of the system, and how much is an artifact of our programming languages?

Turn is an attempt to reduce that distance.

This explains most of its unusual semantic features.

---

<a id="section-2"></a>

## 2. The situation, rather than the procedure, as the unit of organization

One of the most consequential design decisions is that an episode is represented in essentially the same way as any other relational fact.

```turn
~game
```

```turn
game, ~>setup, ~play
```

```turn
setup, +player alice
setup, +player bob
```

There is no single definition of `setup` that exhaustively describes what setup does.

Instead, `setup` is a situation about which any number of rules can say things.

Another part of the program can contribute:

```turn
setup, +weather sunny
```

And yet another:

```turn
setup, ~deal-cards
```

The original rule doesn't have to anticipate either addition.

This strikes me as a very deliberate departure from procedural abstraction.

In procedural programming, the usual question is:

> What does this procedure do?

In Turn, the corresponding question is:

> What happens during an occurrence of this kind of situation?

The difference is subtle but substantial. The latter question admits answers distributed throughout the entire program.

### Why this matters

In the real world, phenomena are routinely subject to multiple independent descriptions.

A particular event might simultaneously be:

- A movement.
- An expenditure of energy.
- A violation of a rule.
- An entry into a particular region.
- An opportunity for another participant to intervene.

It would be unnatural to require the definition of movement to contain all the consequences that other parts of the world attach to movement.

Turn allows a phenomenon to be described independently of many of its consequences.

**I suspect this is one of the most fundamental goals of the language: open-ended composition of descriptions.**

---

<a id="section-3"></a>

## 3. Why intervals?

The temporal model is probably the most distinctive part of Turn.

At first glance, representing every tuple with an interval in a dynamically constructed partial order seems like an extraordinary amount of machinery for a rules language.

But consider what would be lost if episodes were instantaneous events.

Suppose we have:

```turn
turn, ~attack
```

We might want to describe:

- What happens when an attack begins.
- What conditions hold throughout the attack.
- What can happen during damage calculation.
- What happens after the attack.
- What happens during the turn, but outside the attack.
- What other rules modify the attack.

An instantaneous event doesn't naturally provide places for all these things to happen. We would have to introduce additional events, callbacks, flags, phases, or control structures.

An interval provides those places intrinsically.

An attack is not an instruction to execute some code. It is an extent of activity within which other activity can occur.

### Time as a medium for composition

I think this is particularly important:

**Time in Turn isn't principally a quantity being simulated. It is a means of organizing and composing meaning.**

The language doesn't need to know whether an attack takes three seconds or five minutes.

It needs to know that:

- The attack happens inside a turn.
- Damage calculation happens inside the attack.
- Some decision precedes the damage.
- Some effect persists beyond the attack.
- A modifier ceases to apply when the turn ends.

These are qualitative temporal relationships.

Intervals give the designer a common mechanism for expressing all of them.

They also explain why temporal scope is not simply lexical scope. An independently written rule can discover that an attack is taking place and contribute something inside it, without being textually nested inside the definition that introduced the attack.

In that respect, Turn's temporal model is doing some of the work ordinarily divided among:

- Control flow.
- Dynamic scope.
- Event dispatch.
- Object lifetime.
- Synchronization.
- State visibility.

That is a rather ambitious unification.

---

<a id="section-4"></a>

## 4. Why a partial order rather than a sequence?

I suspect the designer wants to avoid introducing distinctions that aren't justified by the description of the situation.

Consider:

```turn
setup, +player alice
setup, +player bob
```

Which player was created first?

There is no reason for the language to answer that question. The rules have not specified an ordering.

A conventional evaluator will, of course, execute one operation before the other. But that is a fact about the evaluator, not necessarily a fact about the modeled world.

Turn attempts to keep those things separate.

This is more than a concurrency feature. It is a commitment to **underspecification**.

A program should be allowed to say only what it means.

If the order matters, the program can express it:

```turn
game, ~>setup, ~play
```

If it doesn't, perhaps there should be no order.

### The deeper difficulty

This also explains why the question of incomparable moments is so important to the design.

Suppose two independently derived facts persist indefinitely. Can a rule reason about both?

There are several possible interpretations:

1. Only if the existing temporal structure already supplies a suitable common context.
2. Yes, by constructing a context that follows both.
3. Yes, because persistent facts should have a different kind of semantics from episodes.
4. Yes, but only when an enclosing episode reaches an appropriate boundary.

The default v2 semantics and the experimental lattice mode explore different answers.

I wouldn't regard this merely as an implementation difficulty. It exposes an unresolved philosophical question:

> Does reasoning about two independently established facts itself justify constructing a situation in which both are available?

The answer affects what it means to compose descriptions without specifying an execution order.

---

<a id="section-5"></a>

## 5. Why three assertion operators?

The distinction between `+`, `^`, and `~` makes considerably more sense if we interpret them as different kinds of statements about the world, rather than different storage operations.

| Operator | Conceptual meaning |
|---|---|
| `+` | Establish something whose occurrence or existence remains part of history. |
| `^` | Establish something relative to the current situation. |
| `~` | Introduce a new situation with its own extent. |

For example:

```turn
turn, +spent-energy alice 2
```

This records something that happened.

```turn
turn, ^active-player alice
```

This establishes a contextual property.

```turn
turn, ~attack alice
```

This introduces a new occurrence of activity.

The differences correspond to distinctions people make quite naturally:

- Alice spent two energy.
- Alice is currently the active player.
- Alice is performing an attack.

There is a historical fact, a contextual condition, and an episode.

The particularly nice thing about the implementation is that these are not completely separate ontological categories. They share an underlying representation, and their differences are largely expressed through temporal relationships.

That permits considerable reuse of the same reasoning machinery.

I think the designer is searching for a **small set of semantic primitives from which a rich vocabulary of situations can emerge**.

---

<a id="section-6"></a>

## 6. Why matching changes the current context

This is one of the features that initially seems most peculiar from a conventional logic programming perspective.

```turn
game, turn, attack, ...
```

Matching these predicates is not simply discovering whether some propositions are true. It progressively establishes *the situation in which the rest of the rule is interpreted*.

One might read it as:

> Within a game, within a turn, during an attack ...

The running anchor is an implicit contextual parameter.

A rule such as:

```turn
attack A, defender A P, ^threatened P
```

can establish a condition in the appropriate temporal context without the author explicitly passing start and end times, calculating intersections, or specifying when to retract the condition.

That is a strong abstraction.

It also offers an explanation for parentheses:

```turn
turn, (actor P), ...
```

Here the author wants to obtain information by consulting another condition, without adopting its temporal extent as the context for everything that follows.

So the distinction is roughly:

- **Match and enter the context.**
- **Consult the context and return.**

This is not ordinary conjunction. It resembles a language of contextual interpretation.

I think the language's relationship to situation semantics is most apparent here. Without claiming that Turn implements any particular formal theory of situation semantics, it takes seriously the idea that information is supported by particular situations and that the context of interpretation matters.

The same relation can be relevant in different ways depending on *where and when one is standing*.

---

<a id="section-7"></a>

## 7. Why facts are persistent and state is derived

The following example from `si/game/si-game.t` is especially revealing:

```turn
#acc at : e (@last location)

move It To, +moved It To
moved It To / at It To
```

This is a very different conception of state from:

```javascript
piece.location = destination;
```

The imperative statement destroys one representation of the present and replaces it with another.

The Turn program records something that occurred, then defines what it means for a piece to be at a location in terms of those occurrences.

The distinction is between:

- **What has happened.**
- **What follows from what has happened.**

I think this is central to the designer's ambitions.

Suppose we introduce:

- A rule about the number of movements a piece has made.
- A prohibition against returning to a previously visited location.
- A power that reverses a previous movement.
- An effect triggered by entering a particular location.
- A visualization of the piece's journey.

A history of movement is useful to all these descriptions. A mutable location field isn't sufficient by itself.

### State as an interpretation of history

The accumulator system generalizes this idea:

```turn
#acc damage : entity @sum
```

```turn
#acc at : entity (@last location)
```

```turn
#acc occupied : location
```

These are different ways of interpreting established information.

A value such as current damage is not necessarily an independently existing, mutable object. It is a conclusion drawn from the history available at a particular moment.

That is an attractive conceptual foundation for an understandable computer. The system can potentially explain not just what a value is, but why it is that value.

### Why snapshots and temporal stratification matter

Once the language permits questions concerning absence, totals, latest values, and alternatives, ordinary additive inference is insufficient.

Consider:

> If there are no enemies here, place a settlement.

When is it legitimate to conclude that there are no enemies?

Not simply when the evaluator hasn't happened to derive an enemy yet.

The moment must be sufficiently complete for the absence to be meaningful.

I interpret the scheduler's settlement mechanism as an attempt to give such judgments a principled foundation:

**First establish the information belonging to a moment. Then permit conclusions that depend on its completeness. Put the consequences of those conclusions later.**

This is a way of reconciling an open-ended world of contributing rules with the need to make definite decisions.

It also explains why retroactive assertions are such an important semantic problem. They threaten the distinction between observation and consequence that makes this reconciliation possible.

---

<a id="section-8"></a>

## 8. Why interaction is a language primitive

I find the choice mechanism particularly interesting.

```turn
?C
!eligible C
```

A conventional programming language would tend to conceptualize this as a function call:

```javascript
const choice = await player.choose(eligibleOptions);
```

But Turn distinguishes several things that this function call tends to combine:

1. The existence of a decision.
2. The identity of that decision.
3. The constraints on its possible answers.
4. Who is responsible for resolving it.
5. The answer eventually given.
6. The consequences of the answer.

The choice exists as something that other rules can refer to before it is resolved.

That is a powerful idea.

For example, one part of the system might establish the need for a decision, another might describe what counts as a legal answer, and a third might restrict those answers under exceptional circumstances.

No single part needs to own the entire decision-making process.

The distinction between:

```turn
?C
```

and:

```turn
is C V
```

is therefore not accidental complexity. A question and its answer are different phenomena.

### A more general conception of computation

A conventional algorithm is often presented as a mapping from inputs to outputs.

But a game isn't really like that.

Neither is a conversation, a collaborative design process, a negotiation, or an ongoing relationship between a person and a computer.

Such activities have histories. They generate questions whose existence and possible answers depend on previous interactions. They involve multiple sources of agency.

Turn treats that sort of interaction as part of the subject matter of a program, not as an external complication to be handled by a user-interface framework.

I suspect this is one reason that the designer considers existing programming languages fundamentally biased toward algorithms.

---

<a id="section-9"></a>

## 9. Why exceptions are not conventional exceptions

The exception mechanism may be the clearest evidence of what the designer is trying to achieve.

Consider this actual example from the Spirit Island implementation:

```turn
build-step N, card-at N build C,
  card-matches C L, has-invaders L,
  ~build L
```

And elsewhere:

```turn
build-step N, has-disease L,
  { build L => ~remove-one L disease }
```

The second rule expresses:

> When a build would occur in a land with disease, remove one disease instead.

Notice what is absent from the original build rule.

It contains no knowledge of disease.

That is absolutely essential to the character of a game like Spirit Island. The base rules describe what ordinarily happens; cards, powers, tokens, adversaries, scenarios, and expansions modify what ordinarily happens.

In natural language, we can introduce a new rule without rewriting every sentence to which it applies.

In conventional programming, doing this reliably often requires an elaborate architecture of hooks, interceptors, replacement effects, priority systems, and event objects.

Turn is trying to make this a general semantic operation.

Another actual example:

```turn
explore-step N,
  fear-active avoid-the-dahan N,
  count L dahan D,
  ge D 2,
  { explore L => }
```

This expresses a contextual prohibition.

The author doesn't need to enumerate all the reasons an exploration might occur.

### The deeper ambition: rules about rules

I think this exposes a fundamental requirement that distinguishes Turn from an ordinary production-rule language.

The world is not merely described by a collection of rules. **Some of the phenomena in the world modify which other rules take effect.**

A game card can change the game.

A law can modify the application of another law.

An agreement can create an obligation that would not otherwise exist.

An exceptional circumstance can suspend an ordinary expectation.

The ability to express these things locally is tremendously important if the language is to support descriptions that evolve over time.

It also creates difficult questions that I would expect to remain active areas of design:

- What happens when two replacement effects apply?
- Can a replacement itself be replaced?
- Who determines the order of conflicting exceptions?
- When has an event become sufficiently established that it can no longer be prevented?
- Can another rule refer to the fact that something *would have happened* but was prevented?

Those are not merely implementation details. They are questions about the ontology of the language.

---

<a id="section-10"></a>

## 10. Why Spirit Island is such a good research problem

I think Spirit Island is doing something quite important for this project.

It prevents the designer from settling for an elegant formalism that works only on problems conveniently chosen to fit the formalism.

A simple board game can be modeled in almost any general-purpose programming language without much difficulty.

Spirit Island places simultaneous demands on the language:

- Persistent identity.
- Spatial and relational structure.
- Nested activities.
- Multiple participants.
- Shared and independent decisions.
- Temporary modifications.
- Historical conditions.
- Resource accounting.
- Conditional prohibitions.
- Replacement effects.
- Repeated and recursive consequences.
- Combinations of rules not anticipated by the author of any individual rule.

Most importantly, these features interact.

One could certainly implement all of this in TypeScript. The research question is whether the implementation can retain the conceptual organization of the original description.

For example, can one add a new card by writing something recognizably like the text on the card, rather than by understanding the entire architecture of the simulator?

That suggests a much stronger criterion of success than simply being able to execute a game correctly.

> **Can the structure of the program resemble the structure of the knowledge that the program expresses?**

That, to me, is one of Turn's most promising design criteria.

---

<a id="section-11"></a>

## 11. What I think the designer's core goals are

The README explicitly identifies situation semantics, the natural formalization of Spirit Island, and a larger ambition concerning personal computing.

My interpretation is that these aspirations fit together into something like the following hierarchy.

### Goal 1: A language for describing phenomena rather than prescribing execution

Allow the programmer to describe objects, occurrences, relationships, circumstances, and consequences.

The machinery responsible for discovering and realizing their implications should be supplied by the language wherever possible.

### Goal 2: Compositionality without centralized ownership

Allow independently authored descriptions to contribute to the behavior of the same situation.

A new rule should not require the author to find and modify every existing rule with which it interacts.

Ideally, the effort required to express a new idea should be proportional to the complexity of the idea, rather than to the complexity of the existing program.

### Goal 3: Semantic economy

Find a relatively small set of concepts capable of explaining a large variety of phenomena.

The use of interval-bearing tuples for facts, activities, contextual properties, and episodes is a strong indication of this goal.

I don't think the designer wants to accumulate a separate language feature for every board game mechanic.

The objective is to discover the underlying common structure.

### Goal 4: Preserve meaningful distinctions and eliminate accidental ones

Distinguish:

- A question from its answer.
- An occurrence from its consequences.
- A historical observation from a current condition.
- A situation from the activities inside it.
- A proposed occurrence from an occurrence that survives intervention.
- A temporal dependency from an arbitrary evaluation order.

Conversely, avoid requiring distinctions such as which class owns a behavior, which callback runs first, or which mutable object stores a derived value unless those distinctions matter to the modeled system.

### Goal 5: Make computation inspectable and intelligible

This is where the language connects most strongly to the broader personal computing aspiration.

The timeline, rule browser, provenance machinery, interactive choices, and source links seem to me to be part of the same intellectual project as the language itself.

A person ought to be able to ask:

- Why did this happen?
- Why didn't this happen?
- What made that decision available?
- What other possibilities existed?
- When did this become true?
- Which rule is responsible for this condition?
- What would happen if I changed that rule?

A conventional debugger can sometimes help answer these questions, but its native vocabulary is usually stack frames, memory, variables, and instructions.

Turn has the opportunity to answer them in the vocabulary of the modeled world.

### Goal 6: Make formalization a tool for thinking

I suspect this is the ultimate objective.

A person should be able to take an informal understanding of some system, express it with increasing precision, interact with it, discover unexpected consequences, and revise their understanding.

The program becomes an external representation of a theory about something.

Execution becomes a way of investigating that theory.

In that conception, programming is not exclusively a means of producing software. It is an intellectual activity more comparable to constructing a mathematical model, writing an argument, or conducting an experiment.

---

<a id="section-12"></a>

## 12. The major unresolved design tensions

Considering Turn as a work in progress, I would be reluctant to treat every unusual behavior as a defect. Several of them are manifestations of genuinely difficult competing goals.

| Tension | Fundamental question |
|---|---|
| Declarative description vs. sequencing | How much procedural structure is intrinsic to the phenomenon being described? |
| Open-ended inference vs. completeness | When is enough known to justify a negative conclusion or a decision? |
| Partial order vs. ordinary conjunction | When may independently established information be combined? |
| Local rules vs. global coherence | How can independently reasonable rules produce a consistent whole? |
| Additive history vs. intervention | How can something be prevented without making established history unstable? |
| Temporal context vs. information access | When does learning something require entering the situation that supports it? |
| Semantic generality vs. learnability | Can a small collection of powerful primitives correspond to intuitions ordinary users can develop? |
| Executability vs. underspecification | What should happen when the description admits several valid histories? |

I think the project's success will depend more on finding satisfying answers to these questions than on adding expressive power. It already possesses a considerable amount of expressive power.

In particular, I would resist optimizing prematurely for resemblance to familiar programming languages. Some of Turn's unfamiliarity follows directly from its attempt to work with a different set of fundamental concepts.

At the same time, I would distinguish unfamiliarity from unpredictability. A new conceptual model can be unfamiliar but internally simple and reliable.

---

<a id="section-13"></a>

## 13. My strongest interpretation of the project

There is a progression of abstractions that I find useful here:

| Programming perspective | Primary question |
|---|---|
| Imperative | What should the machine do next? |
| Functional | What value follows from these values? |
| Logic | What follows from these propositions? |
| Object-oriented | What behavior belongs to this object? |
| Turn | **What happens in this situation?** |

These are necessarily simplifications, but they highlight the distinctive ambition of Turn.

The answer to its question may include facts, activities, decisions, participants, exceptions, changes of context, and further situations. It may depend on information contributed by many independent sources. It may remain incomplete until someone participates.

If I had to articulate the research hypothesis behind the language, I would put it this way:

> **A sufficiently good representation of situations, their relationships, and the rules governing their development can serve simultaneously as a description of a system, an executable model of that system, and a medium for understanding and modifying it.**

That would explain why the project is concerned with natural language semantics, why it needs a sufficiently complicated board game, why interaction cannot be relegated to an external interface, why the temporal model matters so much, and why the personal computer is the larger ambition.

The really interesting possibility is not simply that Turn might become a good language in which to implement Spirit Island.

It is that it might become a language in which a person can **express an understanding of something complicated, set that understanding in motion, and learn from what happens.**

---

<a id="related-work"></a>

## 14. Related work: who gets to change what happens?

> **Follow-up prompt**
>
> do a web search for related work. some things to look into: sussman additive programming, automated reasoning over time intervals, open authorial principal, situation semantics, basic formal ontology. add findings to doc after this prompt

**Research response from astra-6.3**

[Additive programming](#additive) · [Elaboration tolerance](#elaboration-tolerance) · [Open authorship](#authorship) · [Intervals](#intervals) · [Situation semantics](#support) · [Basic Formal Ontology](#ontology) · [Ceptre](#ceptre)

The [Disease rule](#section-9) changed how I read the rest of Turn. One author explains when Invaders build. Another can say that in a particular land, on this occasion, something else happens instead. The first author's rule stays intact. The building it would have produced never appears.

That example separates three ideas I treated too casually in the original essay: **adding to a program, adding to a history, and adding to what we can conclude**. Turn can do the first, preserve the second within a run, and still reverse a conclusion we would have reached without the new rule. The following comparisons are with v2; they are not claims about which works influenced its designer.

<a id="additive"></a>

### Additive programming: what can I leave alone?

In [*Software Design for Flexibility*](https://mitpress.mit.edu/9780262045490/software-design-for-flexibility/), Chris Hanson and Gerald Jay Sussman ask how to accommodate unforeseen requirements by adding code rather than revising working definitions. Alexey Radul and Sussman give that idea a concrete computational form in the [propagator model](https://groups.csail.mit.edu/mac/users/gjs/propagators/). Several independent mechanisms can contribute partial information to a shared cell. A new way to find a value can coexist with the old way.

Consider two ways to determine that a land is reachable: by road and by river. Adding the river rule should let us reach more places. But if we want to count reachable lands, a land reached both ways should count once. If we want to count routes, those two derivations matter.

Turn gives the author a place to make this decision. A boolean `#acc` keyed by land records presence. An aggregate can instead count contributions. A useful question to ask at every extension point is **what counts as the same information?** Two proofs of access need not be two destinations, while two independently inflicted points of damage really can add up to two.

<a id="elaboration-tolerance"></a>

### McCarthy’s elaboration tolerance: what did the original model leave out?

John McCarthy’s [*Elaboration Tolerance*](https://www-formal.stanford.edu/jmc/elaboration.pdf) suggests a way to test the ambition behind Turn. Give someone a working description of a problem, then change the story by one sentence. **How much of the description must they now understand and rewrite?** McCarthy especially valued cases where the new sentence could simply be added, but treated tolerance as a matter of degree.

His [river-crossing examples](https://www-formal.stanford.edu/jmc/elaboration/node10.html) show why the choice of representation matters. For the original puzzle it suffices to track how many missionaries and cannibals are on one bank and where the boat is. Now suppose the largest missionary must ride alone. The counts no longer tell us whether that particular person has crossed. A detail the original solution could safely discard has become decisive.

The Spirit Island model in `si/game/si-game.t` makes the opposite tradeoff. It gives each piece an identity, records its moves, derives its location, and only then counts pieces by kind and land. Imagine adding this rule:

> When an Explorer returns to the land where it first appeared, remove it from play.

Two lands can have identical Explorer counts, yet only one contains a returning Explorer. A counts-only model would need a new account of movement. In Turn, a later author can record the starting land when a piece enters play and recognize that same piece on a later move. The rules that use counts to decide what to build need never learn about homecomings.

Now change one word in the story: *prevent* the return. A rule that notices the arrival is too late. The author needs to intercept the proposed move, and must decide whether the player should even be offered that destination. The same representation tolerates one elaboration more easily than the other.

That gives me a practical test for Turn: keep a collection of small, previously unseen amendments to a game. For each, record which existing rules had to change, which distinctions the model had already preserved, and whether two amendments still work when combined. This would test the language separately from the ingenuity of someone who already knew every card when they designed the base game.

<a id="authorship"></a>

### The Open Authorial Principle: what can a later author replace?

Antranig Basman, Clayton Lewis, and Colin Clark propose a stronger test in [*The Open Authorial Principle*](https://doi.org/10.1145/3276954.3276963) ([author PDF](https://ponder.org.uk/papers/onward-2016.pdf)). A later author should be able to add an expression that replaces the effect of an earlier author's expression. Their concern extends beyond maintainability to who can adapt software and which parts they can address.

The distinction is visible in two possible extensions to the game:

- **After a build, record who built.** A new rule can observe `build L` and use `>build L` to act after it ends.
- **Instead of a build, remove a disease token.** Matching the completed build is too late. Other rules may already have reacted to it.

V2's `{ build L => ~remove-one L disease }` intercepts the proposed tuple before ordinary readers see it. There is no need to undo a city, retract the log entry, and hunt down every consequence of either. This is a particularly direct example of the principle.

It also reveals a limit. Suppose a later author wants to change only the comparison of town and city counts inside one build rule. The exception mechanism addresses an emitted relation in context, not an arbitrary comparison buried in a rule. **Naming an intermediate result gives a future author something to address.** Which decisions deserve names is a language-design question as much as a matter of style.

<a id="intervals"></a>

### Automated interval reasoning: is an order unknown, or unnecessary?

James Allen's [*Maintaining Knowledge about Temporal Intervals*](https://doi.org/10.1145/182.358434) ([PDF](https://cse.unl.edu/~choueiry/Documents/Allen-CACM1983.pdf)) distinguishes thirteen basic relations between proper intervals. A reasoner can retain several possibilities for a pair and eliminate some by composing constraints through a third interval. For example, if damage occurs during an attack and the attack ends before cleanup begins, damage must precede cleanup. No clock readings are needed.

Allen's distinction between *meets* and *overlaps* helps explain a subtlety in Turn. If one episode ends exactly when another starts, their shared boundary can be significant without giving a third episode room to occur inside both. V2 likewise distinguishes observing a point from constructing activity inside a window of positive width.

But the two systems ask different questions. In Allen's setting, two events may have a definite order we haven't discovered. In Turn, two independent rules can introduce starts for which the program has **no reason to choose an order**. Running one rule first on the CPU shouldn't settle that question.

```turn
+p a
+p b
p X, p Y, +pair X Y
```

Default v2 produces only the self-pairs. It cannot select a later start from two incomparable starts. The experimental `--lattice` mode can construct a common successor without deciding which came first. This is a third option besides guessing an order and refusing the join: **make the consequence depend on both causes**. That seems especially natural for persistent facts. It would be a mistake to infer from it that any two short-lived episodes overlap.

<a id="support"></a>

### Situation semantics: whose information is complete?

Jon Barwise and John Perry's [*Situations and Attitudes*](https://web.stanford.edu/group/cslipublications/cslipublications/site/1575861933.shtml) develops a semantics of natural language. Keith Devlin's [account of situation theory](https://web.stanford.edu/~kdevlin/Papers/HHL_SituationTheory.pdf) explains the underlying distinction between a situation and the information it supports. A situation can be partial: it may support neither a claim nor its opposite.

There is a surprisingly close programming precedent. Erkan Tın and Varol Akman's [*Situated Nonmonotonic Temporal Reasoning with BABY-SIT*](TINSNT.pdf) describes an executable situation-theoretic environment and uses it to model how conclusions about a changing world persist or fail. Here is how I would test that distinction in Turn.

Suppose Alice holds the ace. Bob has not seen it. The dealer knows exactly where it is. All three perspectives coexist at the **same moment**. Narrowing a time interval cannot distinguish them.

In v2, `not seen bob ace` can test the absence of a row in a settled `#acc` relation. It does not establish that Bob knows Alice lacks the ace. The scheduler can finish computing Bob's observations without making Bob omniscient. For a hidden-information game I would represent observations and the actual deal separately, then ask whether an offered choice accidentally reveals something the player could not know. Even the absence of a menu option can give away a card.

<a id="ontology"></a>

### Basic Formal Ontology: what exactly lasts?

[Basic Formal Ontology's formal definitions](https://github.com/BFO-ontology/BFO-2020/blob/master/21838-2/owl/bfo-core.ttl) distinguish **continuants**, such as physical objects that retain identity through change, from **occurrents**, including processes that unfold over time. Its [formal relations](https://github.com/BFO-ontology/BFO-2020) distinguish participating in a process from being part of one.

That vocabulary exposes an ambiguity in my earlier claim that everything in Turn lives on an interval. Consider a wooden piece moved twice:

| What are we talking about? | What does time tell us? |
|---|---|
| The piece | It is the same participant in both moves. |
| The first move | It has a beginning and an end. |
| `+moved P forest` | The record remains available after the move ends. |
| `at P forest` | The derived location can cease to hold after the next move. |

The duration of the record is neither the duration of the movement nor the duration of the stay. So `+` does not mean “continuant,” and `~` is not an ontological type declaration. BFO is useful here as a check on our explanations: **a uniform tuple representation need not imply a uniform account of what the tuples describe**. A timeline could help by labeling a span as an activity, the availability of evidence, or the period for which a conclusion holds.

<a id="ceptre"></a>

### Ceptre: what prevents the same resource being used twice?

Chris Martens's [*Ceptre: A Language for Modeling Generative Interactive Systems*](https://www.cs.cmu.edu/~iliano/projects/ripple/inc/dl/aiide15.pdf) offers a useful comparison from game programming itself. Its linear-logic rules can consume resources and produce replacements. Stages organize when rules run and when a person selects a transition.

Suppose two actions each require the player's last coin. In Ceptre, if both consume the same single coin resource, whichever fires first leaves no coin for the other. In Turn, two independent rules that merely read a balance of one at the same moment have both observed something true. Neither read reserves the coin.

This gives a concrete design test for Turn's choice mechanism. If both actions are individually legal but the pair is not, can the author express that restriction once, across both decisions? A joint choice or an explicit order of spending can resolve the problem, but they describe different games. The author should be able to see which game they wrote.

### A test for the next version

I'd ask three people to extend the same tiny game independently. One adds a record of every build. Another adds Disease. A third lets a player spend a scarce resource to prevent a build. Then combine their rules without editing the originals.

If Disease already prevents the build, does the player get asked to spend? Does the log record an attempt, a completed build, or both? Can the player see why the option disappeared? Can the third author change that answer without replacing the whole build system?

Those questions bring the research together. Deciding *when* the build happens, *what* the name `build` denotes, *who* knows about it, and *which author* can change it all affect the same small example. I would judge Turn by whether the authors can locate their disagreement in the rules of the game rather than in the order in which the evaluator happened to run them.

[Back to contents](#contents)
