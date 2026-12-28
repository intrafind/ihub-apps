// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * The adversarial reviewer of the shipped workflows "Checked task" and
 * "Planned research" read "Answer with `verdict` …": Qwen3.6 on vLLM took
 * `verdict` for a tool and called it. The sentence now asks for the verdict in
 * the text; the step's schema still shapes it. Only a review step whose text
 * still holds the old sentence changes: an admin's own wording stays.
 */
export const version = '298';
export const description = 'reviewer_verdict_not_a_tool';

export const OLD_SENTENCE =
  'Answer with `verdict` "pass" only when you found no gap that matters. Otherwise answer "fail" and list every gap in `gaps`, each as';
export const NEW_SENTENCE =
  'End your answer with your verdict, written as text: pass only when you found no gap that matters, otherwise fail, followed by every gap, each as';

// V295/V297 moved both under their old ids; a changed copy may keep the 5.8 id.
const WORKFLOWS = [
  'workflows/claude-style-agent.json',
  'workflows/claude-style-agent-phased.json',
  'workflows/checked-task.json',
  'workflows/planned-research.json'
];

export async function up(ctx) {
  for (const file of WORKFLOWS) {
    if (!(await ctx.fileExists(file))) continue;
    const workflow = await ctx.readJson(file);
    let changed = 0;
    for (const step of workflow.steps || []) {
      if (typeof step.system === 'string' && step.system.includes(OLD_SENTENCE)) {
        step.system = step.system.replace(OLD_SENTENCE, NEW_SENTENCE);
        changed += 1;
      }
    }
    if (changed > 0) {
      await ctx.writeJson(file, workflow);
      ctx.log(`Reworded the reviewer's verdict sentence in ${file}`);
    }
  }
}
