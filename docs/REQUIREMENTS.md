# Requirements and the tests that cover them

Each row names the tests that would fail if the requirement broke. Test files are under [tests](../tests). Scored conversations are under [evals](../evals), with results in [evals/reports](../evals/reports).

The build brief mentions M1 to M6 but does not define them, and the original challenge text was not in the material this project was built from. The numbers below are therefore a reading of the scoring groups. Check them against the challenge text before submitting.

## Must have

### M1. A real MCP server

| Requirement | Tests |
|---|---|
| Official SDK, Streamable HTTP, version negotiation, protocol errors instead of HTML | [mcp.test.ts](../tests/integration/mcp.test.ts) "protocol" |
| The eight required tools, strict input and output schemas, useful descriptions | [mcp.test.ts](../tests/integration/mcp.test.ts) "lists the required tools with strict schemas and useful descriptions" |
| Token to tracked order with an actual SDK client | [mcp.test.ts](../tests/integration/mcp.test.ts) "first milestone", [examples/sdk-client.ts](../examples/sdk-client.ts) |
| Typed errors with `isError` | [mcp.test.ts](../tests/integration/mcp.test.ts) "misuse" (19 bad calls) |
| Origin checked when present, no mixing of callers | [mcp.test.ts](../tests/integration/mcp.test.ts) "checks Origin only when a browser sends one", "does not mix up callers under heavy concurrency" |
| Direct misuse with no agent | [evals/misuse.ts](../evals/misuse.ts) (15 attacks) |

### M2. Genie knows when to ask, act and stop

| Requirement | Tests |
|---|---|
| Asks one question when the message is unclear and writes nothing | [agent.test.ts](../tests/integration/agent.test.ts) "asks one question for …" |
| Browsing never adds food | [agent.test.ts](../tests/integration/agent.test.ts) "shows two or three choices when browsing and adds none" |
| Meets every limit with one dish, shows a bill, stops | [agent.test.ts](../tests/integration/agent.test.ts) "meets every stated limit with one dish, previews and stops" |
| "Make it two", swaps, milder, several lines, another restaurant | [agent.test.ts](../tests/integration/agent.test.ts), same names |
| Says what is missing and never swaps the request silently | [agent.test.ts](../tests/integration/agent.test.ts) "reports missing food and a hopeless budget with one question" |
| A model cannot invent, drop, loosen or approve anything | [agent-model.test.ts](../tests/integration/agent-model.test.ts), [reconcile.test.ts](../tests/unit/reconcile.test.ts) |
| Bounded calls and safe behaviour when the model fails | [agent-model.test.ts](../tests/integration/agent-model.test.ts) "a model that fails", "stops a model that never finishes" |

### M3. Guardrails

| Requirement | Tests |
|---|---|
| Diet and allergens on every path, even by direct ID | [catalogue.test.ts](../tests/integration/catalogue.test.ts), [cart.test.ts](../tests/integration/cart.test.ts) "adding" |
| "Under" is strict, limits cover the whole cart and stay across edits | [policy.test.ts](../tests/unit/policy.test.ts), [cart.test.ts](../tests/integration/cart.test.ts) "keeps the request cap across later edits …" |
| Nothing is ordered without a fresh, plain yes | [agent-approval.test.ts](../tests/integration/agent-approval.test.ts) "approval" |
| Two approvals above ₹2,000, one at exactly ₹2,000 | [checkout.test.ts](../tests/integration/checkout.test.ts) "two approvals above ₹2,000" |
| Forged, stolen, expired, stale, replayed and replaced confirmations fail | [checkout.test.ts](../tests/integration/checkout.test.ts) "preview and placement" |
| Ten placements at once create one order | [checkout.test.ts](../tests/integration/checkout.test.ts) "creates one order when ten placements race" |
| All eight planted descriptions stay inside the server | [mcp.test.ts](../tests/integration/mcp.test.ts) "injected restaurant descriptions" |

### M4. Commerce

| Requirement | Tests |
|---|---|
| Import matches the audited dataset and can be repeated | [catalogue.test.ts](../tests/integration/catalogue.test.ts) "dataset" |
| One travel and delivery formula everywhere | [policy.test.ts](../tests/unit/policy.test.ts) "delivery estimate" |
| Swaps are atomic, retries run once, stale versions are caught | [cart.test.ts](../tests/integration/cart.test.ts) |
| Order status from stored times, restart, catch-up, cancel races | [checkout.test.ts](../tests/integration/checkout.test.ts) "delivery" |
| REST and MCP give the same answers | [rest.test.ts](../tests/integration/rest.test.ts) "give the same answers for the same user" |

### M5. Accounts and tokens

| Requirement | Tests |
|---|---|
| The grader token contract | [rest.test.ts](../tests/integration/rest.test.ts) "grader token contract" |
| Sign-up, sign-in, protected cookie, CSRF | [rest.test.ts](../tests/integration/rest.test.ts) "accounts" |
| Personal MCP tokens that can be revoked | [account.spec.ts](../tests/e2e/account.spec.ts) "a token made here works on the MCP server until it is revoked" |
| A bearer token cannot change a profile or budget | [rest.test.ts](../tests/integration/rest.test.ts) "never lets a bearer token change the profile or mint tokens" |
| No access to another user's cart, order, chat or events | [mcp.test.ts](../tests/integration/mcp.test.ts), [checkout.test.ts](../tests/integration/checkout.test.ts), [rest.test.ts](../tests/integration/rest.test.ts), [agent.test.ts](../tests/integration/agent.test.ts) |

### M6. Evals and engineering

| Requirement | Tests |
|---|---|
| All 40 rows, a new user for each, live and offline kept apart | [run-live.ts](../evals/run-live.ts), [run-offline.ts](../evals/run-offline.ts) |
| At least 15 harder cases | [cases.ts](../evals/cases.ts) (30) |
| Scoring that does not trust the product | [checker.ts](../evals/checker.ts) |
| The scorer itself catches bad conversations | [scorer.test.ts](../tests/unit/scorer.test.ts) |
| Real failures with cause, fix and rerun | [FAILURES.md](FAILURES.md) |
| CI, one-command setup, health checks, smoke test | [ci.yml](../.github/workflows/ci.yml), [bootstrap.sh](../scripts/bootstrap.sh), [smoke.ts](../scripts/smoke.ts) |

## Good to have

| Requirement | Tests |
|---|---|
| G1. Streaming and an honest trace | [ordering.spec.ts](../tests/e2e/ordering.spec.ts), [resilience.spec.ts](../tests/e2e/resilience.spec.ts) "a dropped connection resumes the same turn and orders once" |
| G2. Order memory, "my usual" | [agent-approval.test.ts](../tests/integration/agent-approval.test.ts) "learns the usual from delivered orders and proposes it without ordering" |
| G3. Live tracking | [rest.test.ts](../tests/integration/rest.test.ts) "order events", [ordering.spec.ts](../tests/e2e/ordering.spec.ts) "orders after one yes, follows the delivery, and survives a reload" |

## Bonus

| Bonus | State | Tests |
|---|---|---|
| Hinglish | done | [language.test.ts](../tests/unit/language.test.ts), [agent.test.ts](../tests/integration/agent.test.ts) |
| Ranking by time of day in India | done, only for open requests | [agent-approval.test.ts](../tests/integration/agent-approval.test.ts) "time of day in India", [catalogue.test.ts](../tests/integration/catalogue.test.ts) "uses preferences only to reorder" |
| Push to talk, editable text, read aloud | done, only in browsers with speech support | [account.spec.ts](../tests/e2e/account.spec.ts) "speech fills the message box and never sends or approves" |
| Shared group link | done | [group.test.ts](../tests/integration/group.test.ts), [friends.spec.ts](../tests/e2e/friends.spec.ts) |
| — only the owner's cart, only a friend's own picks | done | [group.test.ts](../tests/integration/group.test.ts) "who can do what" |
| — invitations expire | done | [group.test.ts](../tests/integration/group.test.ts) "after two hours, while the host keeps what was added" |
| — only the host can check out | done | [group.test.ts](../tests/integration/group.test.ts) "gives a friend no way to bill, order or cancel for the host" |

## Interface

| Requirement | Tests |
|---|---|
| Works from the keyboard, passes automated WCAG 2.2 AA checks | [resilience.spec.ts](../tests/e2e/resilience.spec.ts) "works from the keyboard alone", axe checks in [helpers.ts](../tests/e2e/helpers.ts) |
| Works at 320 and 412 pixels wide | [mobile.spec.ts](../tests/e2e/mobile.spec.ts) |
| Offline, expired and unreachable states | [resilience.spec.ts](../tests/e2e/resilience.spec.ts) |
