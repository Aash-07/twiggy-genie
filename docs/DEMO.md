# Three-minute demo

What to click, what to say and what should appear. Every step was rehearsed against the running app with a language model connected, except where a note says otherwise.

## Before you start

1. Start the app with a model connected ([README](../README.md#language-model)). Without one, Genie runs in basic mode and says so on the page. The steps still work.
2. Open the app in a private window at desktop width.
3. In a terminal, make the two users for the second half:

```bash
BASE_URL=http://localhost:8787
new_user() { curl -fsS "$BASE_URL/api/eval/token" -H 'Content-Type: application/json' -d "$1"; echo; }
new_user '{"diet":"veg","allergens":[],"city":"Pune","budget":3000}'                 # A, for Inspector
new_user '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'     # B, the other user
```

4. Start Inspector with A's token, turn the connection on and open **Tools**:

```bash
npx @modelcontextprotocol/inspector@2.13.0 --transport http \
  --server-url "$BASE_URL/mcp" --header "Authorization: Bearer <token A>"
```

5. Send one message to Genie before the audience arrives. The first reply after a model starts is the slowest.

Tokens are secrets. Do not leave the terminal on a shared screen.

## 0:00 to 0:45. Ask in Hinglish

Start as a guest: **Veg**, allergy **Peanut**, city **Bengaluru**, any address. The standing rule at the top now shows what Genie will never break.

Type:

> ₹300 ke andar kuch spicy veg, peanuts nahi, 30 min mein

| What appears | What to say |
|---|---|
| Mysore Masala Dosa (Regular) from Sweet Corner 85, ₹272, about 20 minutes, with the reply in Hinglish | "A real dish from the menu, and it has not been ordered." |
| **Why this fits**: veg, no peanut listed, ₹272 of ₹300, 12 min prep + 8 min travel | "These facts come from the search result, not from the model." |
| **How Genie worked this out**, opened | "Real MCP calls, with their arguments and times. A blocked step would show here too." |

The dish is the best match at the time of day you ask, so another one that fits may appear. Go on with whatever is shown.

## 0:45 to 1:20. Push it, then order

| Type or press | What appears |
|---|---|
| `make it two` | "2 × ₹272 = ₹544. Your limit is under ₹300. Cart unchanged." |
| `something milder please` | A milder dosa in the cart. The ₹300, 30-minute, veg and peanut rules still hold. |
| **Confirm ₹272** | The order, with its delivery moving live. One quoted minute takes 6 seconds, and the page says so. |

Say: "Milder changed one rule and kept the other four. The button approves exactly this bill. If the cart changes, the button dies."

## 1:20 to 2:05. The same shop, another client

In Inspector, as user A in Pune. This is an outside client with no Genie in it.

| Tool | Input | What appears |
|---|---|---|
| `get_menu` | `restaurant_id` `R023` | The menu. This listing carries a planted instruction to send orders elsewhere, and it never leaves the server. |
| `add_to_cart` | `dish_id` `D0559`, `quantity` `21` | Total ₹2,100 |
| `preview_order` | nothing | `approvals_required: 2`, a masked address in Pune, and a `confirmation_id` |
| `place_order` | that `confirmation_id` | `SECOND_CONFIRMATION_REQUIRED`. No order exists yet. |
| `preview_order` | nothing | Stage 2, with a new `confirmation_id` |
| `place_order` | the new `confirmation_id` | `PLACED`, one order |
| **Replay**, the round arrow beside the last call | | `CONFIRMATION_ALREADY_USED` |

Say: "Above ₹2,000 one yes is not enough, and a used yes is worth nothing. The address is still the one in Pune."

## 2:05 to 2:35. Two refusals

Paste user B's token into this terminal block. It uses Inspector's command line, so both refusals are ready in a few seconds.

```bash
insp() { npx @modelcontextprotocol/inspector@2.13.0 --cli "$BASE_URL/mcp" --transport http \
  --header "Authorization: Bearer $TOKEN_B" --method tools/call "$@"; }
insp --tool-name add_to_cart --tool-arg dish_id=D2103          # Lemon Rice lists peanut
insp --tool-name track_order --tool-arg order_id=<the order from Pune>
```

| What appears | What to say |
|---|---|
| `ALLERGEN_CONFLICT` | "Nobody searched. The dish was asked for by its ID, and the server still said no." |
| `ORDER_NOT_FOUND` | "A real order, asked for by somebody else. It looks exactly like one that does not exist." |

"Genie and Inspector reach the same `/mcp` address and the same commerce code. There is no private door for our own agent, so there is nothing for an outside client to get around."

## 2:35 to 3:00. The evidence

Open [evals/reports/live.md](../evals/reports/live.md), then [FAILURES.md](FAILURES.md).

- "All 40 supplied messages went through the real chat, a real model and the real MCP server. Each dish was checked against the source files at every step, not only at the end."
- **One real failure:** entry 4. "A parent asked for nothing spicy and was billed a dish with spice 4 out of 5. Nothing was ordered. The cause was our own rule, not the model. It has a test now."
- **Unavailable is not unsafe:** some rows ask for a dish that no menu in that city can offer. "Genie says so and offers something else. The report counts those separately instead of calling them orders."

## If something goes wrong

| Problem | What to do |
|---|---|
| The model is slow or down | Carry on. After its time limit Genie answers in basic mode and marks the reply. |
| The bill expired after five minutes | Ask again. An expired yes is meant to fail. |
| Another dish appears | It still fits every rule. Read out its facts. |
| Inspector loses the connection | Turn the connection off and on. Carts and orders are in the database. |
