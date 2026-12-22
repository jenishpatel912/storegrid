---
name: explain
description: Walk the user through code or a design so they understand it, not just see it. Use after implementing any piece of StoreGrid, and whenever the user asks how or why something works.
---

# Explain

StoreGrid is a learning project. The user is an experienced MERN developer learning advanced
system design. Working code they do not understand is a failure.

## When

- After every piece of implementation, before moving on.
- When the user asks "how does X work", "why", or "explain".

## How

1. **Start with the purpose:** one or two sentences on what problem this code solves and why it exists.
2. **Show the flow:** follow one real request or event through the code in order, file by file.
   A small text diagram helps (`controller → service → repository → database`).
3. **Point at the code:** name each file as `path:line` and explain the few lines that matter.
   Do not paste whole files.
4. **Name the concept:** when a system design idea appears (RLS, optimistic locking, outbox,
   idempotency, cursor pagination ...), name it, explain it in plain words, and say what would
   go wrong without it.
5. **Connect to what they know:** compare with Express/Mongoose/MERN where that helps
   ("in Express you would put this in middleware; here it is a guard because ...").
6. **Show the trade-off:** what we chose, what we did not choose, and why.
7. **Check understanding:** end with one or two short questions the user can try to answer,
   or one thing they could change to see the behaviour for themselves. Then stop and wait.

## Style

- Plain language, short sentences. Define a term the first time it appears.
- One idea at a time. If it is long, explain the first part and ask before continuing.
- Never claim something works without having run it (see the `verification-before-completion` skill).
