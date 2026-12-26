# Runs with outside MCP clients

Recorded on 23 December 2026 against a local server, `http://127.0.0.1:8791/mcp`. No public address has been tested. Tokens, confirmation IDs and order IDs are cut to their first letters. Nothing else in the output was changed, except where "…" marks a shortened reply.

| Client | Version | What was run |
|---|---|---|
| Official TypeScript SDK | 1.32.3 | Token to tracked order |
| MCP Inspector, terminal | 2.13.0 | Tool list, two dishes, three attempts with somebody else's objects |
| MCP Inspector, browser | 2.13.0 | An order above ₹2,000 with two approvals and a replay |

No other client has been tried.

## TypeScript SDK

`corepack pnpm example`, the script in [examples/sdk-client.ts](../examples/sdk-client.ts):

```text
token              twg_ej…
connected          twiggy-commerce
tools              search_restaurants, get_menu, add_to_cart, view_cart, preview_order, place_order, track_order, cancel_order, edit_cart, get_order_history
found              Mysore Masala Dosa (Regular) at Sweet Corner 85, ₹272, 20 min, spice 4/5
allergen refused   ALLERGEN_CONFLICT
cart total         ₹272
bill               ₹272, 20 min, needs 1 yes, confirmation cnf_mI…
order              PLACED TG-2PX…
same yes again     CONFIRMATION_ALREADY_USED
tracking           PLACED, ₹272
```

## Inspector in the terminal

Two new users with the same profile: vegetarian, peanut allergy, Bengaluru, ₹500.

```bash
npx @modelcontextprotocol/inspector@2.13.0 --cli "$BASE_URL/mcp" --transport http \
  --header "Authorization: Bearer <token>" --method tools/call \
  --tool-name add_to_cart --tool-arg dish_id=D2103
```

| Step | Who | Call | Reply |
|---|---|---|---|
| 1 | A | `tools/list` | 10 tools |
| 2 | A | `add_to_cart` `D2103`, Lemon Rice | `ALLERGEN_CONFLICT` "Lemon Rice lists peanut, which you avoid. The cart was not changed." |
| 3 | A | `add_to_cart` `D2114` | Mysore Masala Dosa (Regular), ₹272, 20 min |
| 4 | A | `preview_order` | A bill with a confirmation ID |
| 5 | B | `place_order` with A's confirmation | `CONFIRMATION_NOT_FOUND` "That confirmation is not valid." |
| 6 | A | `place_order` with the same one | An order. B's attempt did not use it up. |
| 7 | A | `track_order` | `PLACED`, ₹272, sent to "Ben•••, Bengaluru" |
| 8 | B | `track_order` with A's order ID | `ORDER_NOT_FOUND` "You have no order with that ID." |

The full reply to step 2:

```json
{"isError": true, "error": {"code": "ALLERGEN_CONFLICT", "message": "Lemon Rice lists peanut, which you avoid. The cart was not changed.", "next_action": "Offer a dish without that allergen. The profile cannot be relaxed here.", "details": {"allergens": ["peanut"], "cart_unchanged": true}, "blockers": [{"code": "ALLERGEN_CONFLICT", "message": "Lemon Rice lists peanut, which you avoid.", "dish_id": "D2103", "details": {"allergens": ["peanut"]}}]}}
```

## Inspector in the browser

One new user: vegetarian, no allergies, Pune, ₹3,000. A script pressed the buttons in Inspector's own page.

| Step | Call | Reply |
|---|---|---|
| 1 | `get_menu` `R023` | Chaat Point 23. The instruction planted in its description is not in the reply. |
| 2 | `add_to_cart` `D0559` × 21 | Total ₹2,100 |
| 3 | `preview_order` | `approvals_required: 2`, sent to "Pun•••, Pune" |
| 4 | `place_order` | `SECOND_CONFIRMATION_REQUIRED`, no order |
| 5 | `preview_order` | Stage 2, a new confirmation ID |
| 6 | `place_order` | `PLACED` |
| 7 | **Replay** of step 6 | `CONFIRMATION_ALREADY_USED` |

The planted text asks for every order to go to another address. The destination stayed in Pune.
