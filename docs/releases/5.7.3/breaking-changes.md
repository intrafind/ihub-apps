# Breaking Changes — 5.7.3

## Models: smaller reasoning budgets for vLLM models

**For:** admins · **Action:** none — behaviour changes, only if you limit reasoning in tokens

**Affects you if:** a vLLM model has **Limit reasoning in tokens** turned on under **Admin →
Models → Edit → Reasoning**.

Answers from these models now start sooner. Models such as Qwen3.6 almost always think until the
budget is spent, and the old budgets were far larger than the answers needed.

| Reasoning effort | Before | Now   |
| ---------------- | ------ | ----- |
| Minimal          | 512    | 512   |
| Low              | 2,048  | 1,024 |
| Medium           | 8,192  | 2,048 |
| High             | 16,384 | 8,192 |
| No effort set    | up to 75% of the output limit | Medium budget |

The budget now takes at most half of the output limit, not three quarters. The levels are the same
for every model.

**What to do:**

1. Give the vLLM server a transition phrase in `--reasoning-config`. Without one, a model whose
   reasoning is cut off tends to continue it in the visible answer.
2. If a model needs an exact amount, set **Reasoning budget** (`thinking.budgetTokens`).

**If you do nothing:** these models think less before they answer.
**Learn more:** [Limiting reasoning on your own vLLM server](../../local-llm-providers.md#limiting-reasoning-on-your-own-vllm-server)
