---
name: principle-laziness-protocol
description: "Keeps changes small and favors deletion over extra abstractions. Use only when the user explicitly requests principle-laziness-protocol or applicable guidance explicitly requires this skill, not merely because a task involves refactoring."
disable-model-invocation: true
---

# Laziness Protocol

Apply this skill only when explicitly requested by name or explicitly required by applicable guidance. Agents that ignore `disable-model-invocation`, such as Amp, must follow this rule themselves.

- **Consolidate decisions.** Do not repeat the same choice in several places. Put it behind one source of truth and pass the result as a simple flag.
- **Minimize the diff.** Make the smallest change that solves the problem. Fewer lines beat "elegant" boilerplate.
