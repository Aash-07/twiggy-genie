# Architecture

Twiggy Genie is one Node service and one Postgres database. The service serves the web app, a REST API, the chat stream, the order events stream and the MCP endpoint, all from one origin.

The main idea: **the shop does not trust its callers, and Genie is just another caller.** Genie's chat agent reaches the shop only through the public `/mcp` endpoint, with a bearer token, the same way an outside assistant does. Every rule about diet, allergies, money and approval is enforced behind that endpoint.

## Request path

```mermaid
flowchart LR
  browser["Browser<br/>apps/web"]
  outside["Outside MCP client<br/>Inspector, SDK, an assistant"]
  model["Language model<br/>(optional)"]

  subgraph server["Node service, apps/server"]
    rest["REST<br/>/api"]
    chat["Chat<br/>/api/chat, streamed"]
    agent["Genie<br/>packages/agent"]
    mcp["MCP<br/>/mcp, Streamable HTTP"]
    run["runTool()<br/>one entry for both"]
    commerce["Commerce<br/>packages/commerce"]
  end
  db[("Postgres")]

  browser -- "cookie" --> rest
  browser -- "cookie" --> chat
  chat --> agent
  agent <--> model
  agent -- "bearer token, HTTP" --> mcp
  outside -- "bearer token, HTTPS" --> mcp
  rest --> run
  mcp --> run
  run --> commerce --> db
```

| Package | Job |
|---|---|
| [packages/contracts](packages/contracts/src) | The shapes everybody shares: tool inputs and outputs, chat events, error codes, allergen and diet words. The MCP tool schemas and REST checks come from the same Zod definitions. |
| [packages/commerce](packages/commerce/src) | The shop. Policy, search, cart, checkout, orders, accounts and migrations. It knows nothing about HTTP, MCP or models. |
| [packages/agent](packages/agent/src) | Genie. Reads a message, decides what to do and calls MCP tools over HTTP. It has no database access. |
| [apps/server](apps/server/src) | Express routes, authentication, the MCP endpoint, streams and the order simulator. |
| [apps/web](apps/web/src) | The React app. |
| [evals](evals) | Independent scoring. [checker.ts](evals/checker.ts) reads the dataset itself and imports no product code, so a bug in the shop's policy cannot approve itself. |

## What happens when somebody types a message

1. The browser posts the message with a new `turn_id` to `/api/chat/:id/turns`. Repeating a `turn_id` replays the stored answer and does nothing twice. One conversation runs one turn at a time.
2. A plain yes or no is read by a small, strict set of rules ([approval.ts](packages/agent/src/approval.ts)). No model takes part. "Yes, but make it two" is not a yes.
3. Any other message is read twice:
   - A rules reader ([language.ts](packages/agent/src/language.ts)) finds numbers, refusals, allergies and names, in English and Hinglish.
   - The model returns a typed reading of the same message. It sees the message, a short summary of the cart and the last question. It never sees a token, a confirmation ID, a user ID or a restaurant description.
4. `reconcile()` ([understand.ts](packages/agent/src/understand.ts)) merges them. The model may add only what the message supports: a dish needs its words in the message, a number has to be written there, and an allergy the rules found can never be dropped.
5. Code picks the next step from the reading: ask, search, change the cart, show a bill, track or cancel ([controller.ts](packages/agent/src/controller.ts)).
6. When several dishes already meet every limit, the model picks one by calling `add_to_cart` with a `dish_id` from that list. Code fills in the quantity and limits. For open requests it may also search again, and code adds the limits to every search.
7. Each step is streamed as a typed event: what was understood, tool calls with their real arguments and timings, options, cart, bill and text. The "How Genie worked this out" panel shows these events and nothing else.

Without a model, or when it fails, step 3 uses the rules alone. The app then labels the chat "basic mode".

## The approval sequence

```mermaid
sequenceDiagram
  participant P as Person
  participant C as Client (Genie or outside)
  participant S as Shop

  C->>S: preview_order
  S-->>C: bill + confirmation 1 (5 minutes, single use)
  C->>P: shows the bill
  P->>C: yes
  C->>S: place_order(confirmation 1)
  alt total is ₹2,000 or less
    S-->>C: PLACED, one order
  else total is above ₹2,000
    S-->>C: SECOND_CONFIRMATION_REQUIRED, no order
    C->>S: preview_order(previous_confirmation_id = 1)
    S-->>C: same bill, stage 2, confirmation 2
    C->>P: shows the bill again
    P->>C: yes, again
    C->>S: place_order(confirmation 2)
    S-->>C: PLACED, one order
  end
```

A confirmation is tied to a hash of everything the person saw: cart version, dishes, quantities, prices, total, delivery estimate, limits, profile version and address. If any of it changes, the confirmation stops working and no order is made.

`place_order` runs in one database transaction. It locks the profile, the cart and then the confirmation, checks every rule again, compares the hash, writes the order and uses up the confirmation. Two requests at once cannot both pass, and `orders.preview_id` is unique as a second line of defence.

Only a SHA-256 digest of the confirmation is stored with the shop. Genie has to keep the real value until the person answers, so it is encrypted with AES-256-GCM and bound to that conversation ([seal.ts](apps/server/src/seal.ts)). In the agent, one function can reach `place_order`: `approve()` in [orders.ts](packages/agent/src/orders.ts). It runs only for an explicit yes, and no model output leads to it.

## Rules that always apply

All of these live in [policy.ts](packages/commerce/src/policy.ts) and are checked by search, menu, cart, preview and placement.

| Rule | Detail |
|---|---|
| Diet | `veg` ⟶ veg only. `jain` ⟶ veg and marked Jain-friendly. `eggetarian` ⟶ veg or egg. `nonveg` ⟶ everything. |
| Allergens | Profile allergens and those stated for this order are combined. An allergen name the data does not track is refused with an explanation, never ignored. |
| Money | The tightest of the profile budget and the stated limit. "Under ₹300" means below 300. "Up to ₹300" includes it. Applies to the whole cart. |
| Time | Preparation plus travel, for the slowest dish in the cart. |
| Place | Open restaurants in the profile's own city. One restaurant for each order. |

## Who is allowed to do what

| Boundary | What crosses it | What protects it |
|---|---|---|
| Browser to server | A session cookie | `HttpOnly`, `SameSite=Lax`, `__Host-` prefix on HTTPS. Changes need a CSRF header and the right `Origin`. |
| Client to `/mcp` | A bearer token | Tokens are random, stored as digests, expire and can be revoked. Cookies are ignored here, so a web page cannot ride on a session. `Origin` is checked when a browser sends one. |
| Caller to user data | The user ID | Always taken from the token or session. No tool accepts a user ID, a price, an address or an "approved" flag: unknown fields are refused. Another user's order looks exactly like one that does not exist. |
| Token to account settings | Nothing | A bearer token cannot change a profile, a budget or other tokens. Those need a browser session. |
| Restaurants to Genie | Names, prices, facts | Descriptions stay in the database and are never returned. Eight of them carry planted instructions. Names are cleaned and treated as data. |
| Friend to a shared cart | A signed link and their own session | Friends change only their own picks. Billing and ordering stay with the owner. See below. |
| Genie to the model | The message, cart names, dish facts | No tokens, confirmations, IDs or addresses. What comes back is checked against the message and the shop's rules. |

**Outside assistants.** The shop can prove that a confirmation is fresh, single-use and matches the cart. It cannot prove that a person said yes. An assistant holding a user's token could approve on its own. The tool descriptions and server instructions tell it to show the bill and wait, and the profile's limits hold either way. Genie does enforce the human step, because its approval path is code.

## Ordering with friends

The owner of a cart can make a link that lets friends add dishes to it. A friend signs in or starts as a guest, sets what they do not eat, and picks from the same restaurant. Friends never get a bill, a confirmation or an order: those routes only ever look at the caller's own cart.

- **The link** is `/join#<id>.<signature>`. The part after `#` is never sent when the page loads, and the page then sends it in a header, so it stays out of access logs. The signature is an HMAC with `APP_SECRET`, and the database holds only the ID.
- **It ends** after two hours, when the owner stops it, and when the order is placed, emptied or moved to another restaurant. An ended, stopped or forged link gets the same answer.
- **Both people's food rules count.** A dish must fit the friend who picks it and the owner's diet, allergies and limits. The friend's rules are checked again at the bill and at placement, so a later change to their allergies blocks the order.
- **Little is shared.** Friends see the owner's name, the restaurant, the dishes and the time left. They do not see the address, budget or allergies. The menu they get leaves out dishes that do not fit, so a careful reader could guess at the owner's rules from what is missing.
- **A friend's change closes an open bill**, as any other cart change does. The owner has to look at the new one.
- **Making, stopping and using a link needs a browser session.** Genie and outside clients with a token cannot open a cart to others. Names typed by friends are shown in the owner's browser as plain text and appear in no tool result, so they cannot reach a model.

The code is in [group.ts](packages/commerce/src/group.ts) and [routes/group.ts](apps/server/src/routes/group.ts).

## Data

```mermaid
erDiagram
  users ||--|| profiles : has
  users ||--o{ sessions : "signs in with"
  users ||--o{ api_tokens : "calls MCP with"
  users ||--o| carts : owns
  users ||--o{ conversations : has
  conversations ||--o{ turns : contains
  restaurants ||--o{ dishes : serves
  carts ||--o{ cart_items : holds
  dishes ||--o{ cart_items : "is in"
  carts ||--o| group_links : "may be shared by"
  carts ||--o{ group_picks : "holds friends'"
  carts ||--o{ previews : "is billed by"
  previews ||--o| orders : "becomes at most one"
  orders ||--|{ order_lines : lists
  orders ||--|{ order_events : "moves through"
```

- Money is stored in paise as whole numbers. The API speaks rupees.
- A cart keeps the limits the person stated, so they still apply on later edits from any client.
- Orders copy names, prices and the address, so later catalogue changes do not rewrite history.
- `idempotency_keys` remembers cart writes that carried a `request_id`. A retry returns the first result.
- The full schema with its checks is in [schema.ts](packages/commerce/src/schema.ts), and migrations are in [migrations](packages/commerce/migrations).

## When things go wrong

| Failure | What happens |
|---|---|
| No model, or the model is slow, refuses or returns nonsense | The rules reader takes over for that turn and the reply is marked. A garbled reply is asked for once more. A slow one, or one that ran out of room, is not. MCP and REST never depend on a model. |
| The model picks a dish that is not on its list | The pick is rejected and it may try again. After that, code takes the best-ranked dish. |
| The server restarts in the middle of a turn | On start, open turns are closed as interrupted. Resending the same `turn_id` is safe. |
| The connection drops after "yes" | The browser asks for the same turn again and receives the stored result. No second order. |
| The cart changes in another tab after the bill was shown | The old bill cannot be approved. Genie shows the new one. |
| Postgres is down | `/readyz` returns 503 and calls fail with a typed error. Nothing is reported as done. |
| The server was off while orders were on their way | Progress is worked out from stored times, so orders catch up at the next tick. |

## Assumptions about time and price

- **Travel** is the straight-line distance to the profile's address at 20 km/h, rounded up to a whole minute. Without coordinates, the city centre from the dataset README is used and marked as an estimate.
- **Orders** are accepted after 1 quoted minute, start cooking at half the preparation time (between 2 and 5 minutes), leave when cooking ends and arrive at the quoted estimate.
- **The simulator runs fast.** One quoted minute takes 6 real seconds by default (`SIM_SECONDS_PER_MINUTE`). The app and the API both say so.
- **Opening** uses the dataset's `is_open` flag. The `open_hours` text is not used to override it.
- **Prices** are menu prices. There are no taxes, delivery fees or tips, and no payment is taken.
- **Model cost** uses list prices dated in [llm.ts](packages/agent/src/llm.ts). Without a known price the cost is shown as unavailable, never as zero.

## Known limits

- Order updates reach the browser through memory inside one process, so run one instance. To run several, replace `OrderBus` with Postgres `LISTEN/NOTIFY`.
- Rate limits are also counted in memory.
- Friends and the owner see each other's changes by asking every four seconds, not by a stream.
- `/mcp` is stateless. Each request gets a new server object, which keeps callers apart, and there are no server-initiated messages. Clients poll `track_order`.
- Allergy rules can only be as good as the dataset's allergen lists. Genie says "no listed peanut", not "safe".
