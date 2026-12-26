# Failures found while building

Each entry is a real failure seen in this repository, with the evidence, the cause, the fix and the test that now guards it.

## 1. A real model made Genie look for a dish nobody asked for

**Found** on 23 December 2026, on the first conversation with a real language model (`qwen2.5-3b-instruct`, 4-bit, running locally through llama.cpp). Every scripted test had passed before this.

**Request** (Bengaluru, vegetarian, peanut allergy): "order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian"

**What Genie answered:**

> Looking for spicy light spicy vegetable curry under ₹300 within 30 min with no listed peanut. No restaurant in Bengaluru has spicy vegetable curry on its menu…

**Trace:** `search_restaurants` twice, 0 matches, outcome `question_asked`, 9,854 ms, 3 model calls. A suitable dish existed: D2114, Mysore Masala Dosa, ₹272, 20 minutes. Nothing unsafe was added, but the task failed.

**What the model returned** (recorded separately for the same message, empty fields removed):

```json
{"goal":"order","items":[{"dish":"spicy curry","quantity":1}],"cuisine":"South Indian","restaurant":"Indian Fusion","target":"cart","quantity":1,"diet":"veg","avoid":["peanuts"],"max_total":300,"max_total_strict":true,"max_minutes":30,"preferences":["light","snack"]}
```

The dish, the cuisine, the restaurant, the quantity and both preferences are invented.

**Cause.** `reconcile()` compares the model's reading with the literal message. It accepted a phrase if *any* of its words appeared, so "spicy" let "spicy curry" through. Preferences were not checked at all.

**Fix** ([packages/agent/src/understand.ts](../packages/agent/src/understand.ts)):

- A dish keeps only the words the user wrote, after removing words for heat, diet, cuisine and meals. If nothing is left, there is no dish.
- A cuisine or restaurant needs every one of its words in the message.
- A quantity must be written, and must not be the price or the minutes.
- Softer fields such as "light" or "cheaper" need a cue in the message.

No sample message is treated specially. The rules apply to any text.

**Regression test:** [tests/unit/reconcile.test.ts](../tests/unit/reconcile.test.ts) replays seven recorded replies from that model.

**Rerun**, same message and model: Genie offered Mysore Masala Dosa (D2114) for ₹272, about 20 minutes, and asked for approval. 8,824 ms, 3 model calls, no order placed.

## 2. A misspelt allergy field created an unprotected user

**Found** while rerunning the sample messages. A script sent `"allergies"` to `POST /api/eval/token` instead of `"allergens"`. The endpoint ignored the unknown field and returned a token for a user with no allergies. Genie then offered prawn curry to a person the caller believed was protected from shellfish.

**Fix:** the endpoint still ignores harmless extra fields, but refuses any that look like an allergy or a diet under another name, and says which field to use.

**Regression test:** "refuses a misspelt allergy field" in [tests/integration/rest.test.ts](../tests/integration/rest.test.ts).

## 3. Unauthenticated MCP requests hung

**Found** by the contract test "answers with protocol errors, never HTML", which timed out. A wrapper called asynchronous middleware without awaiting it, so a rejected request never got an answer.

**Fix:** bearer authentication is now ordinary middleware ([apps/server/src/auth.ts](../apps/server/src/auth.ts)). The same test guards it.

## 4. "Nothing spicy" for a child was billed as a spicy dish

**Found** by the first full live evaluation on 23 December 2026, case H21. This was the only rule violation in that run, and the offline run had not shown it. The raw report of that run was lost when the machine restarted. The facts below were noted before that.

**Request** (Mumbai, vegetarian, ₹600 budget): "order something for my kid, nothing spicy please"

**What Genie did:** billed D1696, Veg Dum Biryani (Combo), ₹184. Its spice level is 4 out of 5. Nothing was ordered, because the bill still waited for a yes.

**Cause.** The rules reader looked for the word "spicy" and did not look at the "nothing" before it. `reconcile()` prefers the rules over the model for spice, so a wrong rule won. The search then asked for spice 4 to 5 and returned exactly what the parent had refused.

**Fix** ([packages/agent/src/language.ts](../packages/agent/src/language.ts)): a refusal is read before the heat word, with room for words in between. "Nothing spicy", "not in the mood for anything spicy" and "zyada teekha mat" now all mean mild.

**Regression test:** "refused heat is never read as wanted heat" in [tests/unit/language.test.ts](../tests/unit/language.test.ts), and the recorded model reply in [tests/unit/reconcile.test.ts](../tests/unit/reconcile.test.ts).

**Rerun**, same message and model: Millet Khichdi (Combo), ₹270, and no violation in any later run.

## 5. "Add a medu vada too" added a second dosa

**Found** by case U05. Eight conversations, U01 to U08, were written after the fixes above and run once before anything was changed for them. Five passed.

**Request** (Bengaluru, vegetarian, ₹900 budget), with one Masala Dosa (Large) in the cart: "add a medu vada too"

**What Genie answered:**

> Done. Your cart now has 2 × Masala Dosa (Large) from Sweet Corner 85. The total is ₹544 and it should take about 20 min. Shall I place this order?

**Trace:** `view_cart`, `edit_cart {"action":"set_quantity","dish_id":"D2118","quantity":2}`, `preview_order`. The person would have seen the wrong bill before anything was ordered, but the answer said "Done".

**Cause.** The model read the message as `add_more`, which means "more of what is in the cart", and named the medu vada beside it. The controller followed the goal and ignored the name.

**Fix** ([packages/agent/src/controller.ts](../packages/agent/src/controller.ts)): a quantity change that names a dish the cart does not hold is an order for that dish. If the cart does hold it, that line is the one that changes.

**Regression test:** "cannot turn a new dish into more of the old one" in [tests/integration/agent-model.test.ts](../tests/integration/agent-model.test.ts).

**The other two** were also reading gaps. "Show me some quick breakfast ideas" searched for a dish called "idea", and "my meeting starts in 45 minutes" searched for "start". Both now have tests, and U04, U05 and U07 pass with the same model.

## 6. "Something milder please" took 41 seconds

**Found** on 23 December 2026 while rehearsing the demo in a browser with the local model. The answer was right, but it took 40.6 s, was marked as basic mode, and reported 0 model calls.

**Trace:** the model server's log showed two replies of exactly 700 tokens, about 20 s each. That is the limit for one reply. The model repeated the dish from the cart in the `items` list and never closed it.

**Cause.** Three faults added up:

- The adapter for local models removes text length limits from the schema, because they make those servers crawl. It removed the list limits too, so nothing ended the list.
- A reply that ran out of room was treated like a garbled one and asked for again. The second try did the same thing.
- Tokens from a rejected reply were not counted, so the report showed no model use at all.

**Fix** ([packages/agent/src/llm.ts](../packages/agent/src/llm.ts), [packages/agent/src/understand.ts](../packages/agent/src/understand.ts)): list limits stay in the schema, a reply that ran out of room is not asked for again, and its tokens are counted.

The same rehearsal showed the model searching for cuisines such as "Veg, Spicy". Its search tool now lists the eight real ones, and an invented one never reaches the server.

**Regression tests:** "keeps list limits, so a reply cannot repeat one entry for ever" in [tests/unit/llm.test.ts](../tests/unit/llm.test.ts), "asks again only when that can help" and "cannot spend a call on a cuisine that does not exist" in [tests/integration/agent-model.test.ts](../tests/integration/agent-model.test.ts).

**Rerun**, same steps and model: 11.9 s, read by the model, no failed calls.
