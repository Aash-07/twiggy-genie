# Where AI was used

## Building the project

- The code was built with Claude Code, working from the brief in [BRIEF.md](BRIEF.md).
- Claude (chat) was used afterwards to review the project against the public contest rules and to add `render.yaml` and this page.

## Inside the product

- A language model reads what the person wrote. It only proposes.
- Code decides: `reconcile()` keeps only what the message supports, and the server checks diet, allergens, budget, opening and price.
- Only `approve()` in `packages/agent/src/orders.ts` can place an order.
- With no model, or when it fails, a rules reader takes over and the page says so.

## Where AI got it wrong

Details, causes and regression tests are in [FAILURES.md](FAILURES.md). Examples:

- The model invented a dish, cuisine and restaurant that nobody asked for.
- "Nothing spicy" for a child was billed as a spicy dish.
- "Add a medu vada too" added a second dosa.

## What was measured

Live evaluations used a small local model (Qwen2.5 3B). See the README for results and limits.

## What I checked myself

I set up and ran the project locally using Docker Compose. I manually tested the food recommendation and simulated ordering flow, including dietary preferences, allergen exclusions, budget limits, cart preview and order tracking.

I manually checked the Light and Dark theme selector in the application.

Claude Code assisted with implementing the theme switcher and executed the theme-specific lint, typecheck, frontend build, unit tests and browser checks. I reviewed the reported results and checked the implementation in my local project.

After the theme changes were included in my project, I personally ran the complete automated test suite (546 tests), lint, TypeScript checks, frontend production build and Docker production build. All completed successfully.

I used ChatGPT and Claude for development guidance, implementation assistance, troubleshooting and project reviews. I am responsible for understanding the functionality included in my submission and being able to explain its implementation.
