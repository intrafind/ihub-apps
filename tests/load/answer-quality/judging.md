# Blind comparison of `current` and `passages`: rules

Fixed on 2026-12-29 before any answer of the 35B model existed. Do not change after the first answer has been read.

- **Question:** are the answers with `passages` (placement message, 24 / 0.4) as correct as with the settings iHub ships?
- **Margin:** 5 percentage points. `passages` is non-inferior when the lower end of the 95% interval of correct(passages) - correct(current) is above -5 points. If the upper end is below -5: worse. Otherwise: inconclusive, and we say so.
- **Questions:** 242 from `tests/load/answer-quality` (seed 23). 21 are left out because their known answer does not answer the question. They were chosen from question, chat and known answer alone; the list is in `judge.mjs`. Questions without both answers are left out and counted.
- **Judging:** two passes by separate readers. Pass 2 swaps the two answers and mixes the questions anew. Readers do not know the versions, and do not see each other's verdicts.
- **Correctness:** mean of both passes. Interval: bootstrap over articles and chats, 5,000 draws.
- **Preference:** counts only when both passes prefer the same answer. Secondary, no verdict on its own.
- **Automatic check:** German questions only; correct when the answer holds at least 70 % of the words of the known answer. Secondary. If its difference points clearly the other way than the readers', we report both and claim nothing.
- **Controls:** hidden pairs of the known answer and a foreign answer. If fewer than 90 % are judged right on either side, there is no verdict.
- **Limits:** development data; no tools, so the model cannot search again as it can in iHub; one server run at temperature 0. It does not replace the final check on GermanQuAD test and MTRAG.

<!-- rubric -->

You compare two answers to the same question about project documents. You do not know where they come from.

For each item give two marks and a preference:

- Correct (1) or not (0), for each answer on its own. 1: it states what the known answer states, or answers the question correctly from the source text, and contradicts neither. More correct detail is fine. A missing side detail of a long known answer is fine when the core is there. 0: wrong, core missing, "not in the documents", empty, or a wrong claim about what was asked. "[cut off]" alone is no error if the core is there.
- Preference: 1, 2 or =. Which one serves the user better: correct first, then complete, then clear? Length is no merit. Use = when you would not mind which one you got.

Judge from known answer and source text, not from your own knowledge. Do not guess which answer comes from which system.
Write one line per item and nothing else, for example: 12 | 1 0 | 1
