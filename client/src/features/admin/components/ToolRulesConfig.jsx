// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import Icon from '../../../shared/components/Icon';
import { makeAdminApiCall } from '../../../api/adminApi';
import AdminLoadGate from './AdminLoadGate';
import { useAdminConfigLoad } from '../hooks/useAdminConfigLoad';
import { useDirtyReport } from '../hooks/useDirtyReport';
import { useSaveSection } from './SaveSections';
import { useAnnounce } from '../../../shared/announce/AnnouncerProvider';
import { CredentialRefSelect } from './OpenApiToolEditor';
import {
  TOOL_HOOK_EVENTS,
  TOOL_HOOK_FAIL_MODES,
  matchToolRule,
  toolConfigProblemText,
  toolHooksIssue,
  toolPatternMatches,
  toolRulesIssue
} from '../../../../../shared/toolRules.js';

const INPUT_CLASS =
  'w-full px-3 py-2 border border-line-control rounded-md shadow-xs focus:outline-hidden focus:ring-focus focus:border-focus bg-control text-fg text-sm';
const LABEL_CLASS = 'block text-sm font-medium text-fg-secondary mb-1';
const HELP_CLASS = 'mt-1 text-xs text-fg-muted';

const DECISIONS = ['deny', 'ask', 'allow'];

/** Lines of a textarea as patterns: trimmed, empty lines dropped. */
export function patternsFromText(text) {
  return String(text || '')
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
}

let nextHookKey = 0;

function nextKey(prefix) {
  nextHookKey += 1;
  return `${prefix}-${nextHookKey}`;
}

/** The form as loaded from `platform.json` → `toolApproval`. */
export function toolRulesFormFrom(toolApproval) {
  const rules = toolApproval?.rules || {};
  return {
    deny: (rules.deny || []).join('\n'),
    ask: (rules.ask || []).join('\n'),
    allow: (rules.allow || []).join('\n'),
    // Each row gets a key of its own, so removing one does not hand its
    // state to the row below.
    hooks: Array.isArray(toolApproval?.hooks)
      ? toolApproval.hooks.map(hook => ({ ...hook, _key: nextKey('saved') }))
      : []
  };
}

/** A hook as stored: optional fields left out when they hold their default. */
function storedHook(hook) {
  const out = {
    id: String(hook.id || '').trim(),
    event: hook.event,
    match: String(hook.match || '').trim() || '**',
    url: String(hook.url || '').trim()
  };
  const timeout = Number(hook.timeoutMs);
  if (hook.timeoutMs !== '' && hook.timeoutMs !== undefined && Number.isFinite(timeout)) {
    out.timeoutMs = timeout;
  }
  if (hook.failMode === 'open') out.failMode = 'open';
  if (hook.credentialRef) out.credentialRef = hook.credentialRef;
  if (hook.enabled === false) out.enabled = false;
  return out;
}

/**
 * The rules and hooks the form holds, as `toolApproval.rules` and
 * `toolApproval.hooks`; each is null when empty.
 *
 * @param {Object} form
 * @returns {{rules: Object|null, hooks: Object[]|null}}
 */
export function toolRulesFromForm(form) {
  const rules = {};
  for (const decision of DECISIONS) {
    const patterns = patternsFromText(form?.[decision]);
    if (patterns.length) rules[decision] = patterns;
  }
  const hooks = (form?.hooks || []).map(storedHook);
  return {
    rules: Object.keys(rules).length ? rules : null,
    hooks: hooks.length ? hooks : null
  };
}

/**
 * The JSON Merge Patch that stores the rules and hooks. The approval defaults
 * of the card above are left as they are.
 *
 * @param {Object} form
 * @returns {{toolApproval: {rules: Object|null, hooks: Object[]|null}}}
 */
export function toolRulesPatchFromForm(form) {
  const { rules, hooks } = toolRulesFromForm(form);
  // `rules` is replaced as a whole: a decision whose list was emptied is sent as null.
  const patchRules = rules
    ? Object.fromEntries(DECISIONS.map(decision => [decision, rules[decision] || null]))
    : null;
  return { toolApproval: { rules: patchRules, hooks } };
}

/** What is wrong with the form, as a problem code with its values, or null. */
export function toolRulesFormIssue(form) {
  const { rules, hooks } = toolRulesFromForm(form);
  return toolRulesIssue(rules, 'rules') || toolHooksIssue(hooks, 'hooks');
}

/** What is wrong with the form, in English (the page shows {@link toolRulesFormIssue} translated). */
export function toolRulesFormProblem(form) {
  return toolConfigProblemText(toolRulesFormIssue(form));
}

/**
 * A problem of the form in the admin's language: the field it is about (a
 * decision's list or a hook) and what to fix.
 *
 * @param {{code: string, params: Object}|null} issue
 * @param {Function} t
 * @returns {string|null}
 */
export function toolRulesProblemMessage(issue, t) {
  if (!issue) return null;
  const { params = {} } = issue;
  const decisions = {
    deny: t('admin.toolRules.deny', 'Never run'),
    ask: t('admin.toolRules.ask', 'Always ask'),
    allow: t('admin.toolRules.allow', 'Run without asking')
  };
  let field = '';
  if (params.hook) {
    field = params.id
      ? t('admin.toolRules.problems.hookNamed', 'Hook "{{id}}"', { id: params.id })
      : t('admin.toolRules.problems.hookNumber', 'Hook {{n}}', { n: params.hook });
  } else if (params.decision) {
    field = decisions[params.decision] || params.decision;
  }
  const values = { ...params, field };
  const texts = {
    tooManyPatterns: '{{field}}: at most {{max}} patterns.',
    patternEmpty: '{{field}}: a pattern cannot be empty.',
    patternTooLong: '{{field}}: "{{pattern}}…" is longer than {{max}} characters.',
    patternChars:
      '{{field}}: "{{pattern}}" may only contain letters, digits and the characters _ . - @ : *',
    patternStars: '{{field}}: "{{pattern}}" has more than two * in a row.',
    patternNamespace: '{{field}}: "{{pattern}}" must start with one of {{known}}.',
    tooManyHooks: 'At most {{max}} hooks.',
    hookId: '{{field}}: the name may only contain letters, digits, - and _, at most 64.',
    hookIdTwice: '{{field}}: another hook has the same name.',
    hookUrl: '{{field}}: enter an address that starts with https://.',
    hookUrlHttps:
      '{{field}}: the address must use https, unless the service runs on this machine (localhost).',
    hookTimeout: '{{field}}: the time limit must be a whole number from 100 to {{max}} ms.'
  };
  const fallback = texts[issue.code] || '{{field}}: this value is not valid.';
  return t(
    `admin.toolRules.problems.${texts[issue.code] ? issue.code : 'invalid'}`,
    fallback,
    values
  );
}

/** A new hook, named `hook-N` with the lowest N no other hook uses. */
function newHook(hooks) {
  const used = new Set(hooks.map(hook => hook.id));
  let n = 1;
  while (used.has(`hook-${n}`)) n += 1;
  return {
    _key: nextKey('new'),
    id: `hook-${n}`,
    event: 'preTool',
    match: 'mcp:**',
    url: '',
    timeoutMs: '',
    failMode: 'closed',
    credentialRef: '',
    enabled: true
  };
}

/**
 * Admin → Security → Tool approval → Rules and hooks (#3195): patterns that
 * never run, always ask or run without asking a tool, and HTTP hooks that a
 * company policy service answers before or after a tool runs.
 *
 * @param {Object} props
 * @param {(dirty: boolean) => void} [props.onDirtyChange] - Reports unsaved edits to the page.
 */
function ToolRulesConfig({ onDirtyChange }) {
  const { t } = useTranslation();
  const baseId = useId();
  const [form, setForm] = useState(() => toolRulesFormFrom(null));
  const [savedForm, setSavedForm] = useState(null);
  const dirty = useDirtyReport(savedForm, form, onDirtyChange);
  const [saving, setSaving] = useState(false);
  const [message, setMessageState] = useState(null);
  const announce = useAnnounce();
  // Said through the page's one live region (no region of our own).
  const setMessage = next => {
    setMessageState(next);
    if (next?.text) announce(next.text);
  };
  const [testId, setTestId] = useState('');

  const load = useAdminConfigLoad({
    sources: {
      platform: {
        load: async () =>
          (await makeAdminApiCall('/admin/configs/platform', { method: 'GET' })).data,
        onLoad: data => {
          const loaded = toolRulesFormFrom(data?.toolApproval);
          setForm(loaded);
          setSavedForm(loaded);
        }
      }
    }
  });
  const ready = load.status === 'ready';
  const problem = useMemo(() => toolRulesProblemMessage(toolRulesFormIssue(form), t), [form, t]);

  const save = async () => {
    if (!ready) return;
    if (problem) {
      setMessage({ type: 'error', text: problem });
      return false;
    }
    setSaving(true);
    setMessage(null);
    try {
      await makeAdminApiCall('/admin/configs/platform', {
        method: 'PATCH',
        body: toolRulesPatchFromForm(form)
      });
      setSavedForm(form);
      setMessage({
        type: 'success',
        text: t('admin.toolRules.saved', 'Tool rules and hooks saved.')
      });
      return true;
    } catch (error) {
      setMessage({
        type: 'error',
        text:
          error.message ||
          t('admin.toolRules.saveError', 'The tool rules and hooks could not be saved.')
      });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    if (savedForm) setForm(savedForm);
    setMessage(null);
  };

  useSaveSection('tool-rules', {
    dirty,
    saving,
    error: message?.type === 'error' ? message.text : null,
    save,
    discard
  });

  const tested = useMemo(() => {
    const id = testId.trim();
    if (!id) return null;
    const { rules, hooks } = toolRulesFromForm(form);
    const rule = matchToolRule(rules, id);
    return {
      rule,
      // A refused call never reaches a hook.
      hooks:
        rule?.decision === 'deny'
          ? []
          : (hooks || []).filter(
              hook => hook.enabled !== false && toolPatternMatches(hook.match, id)
            )
    };
  }, [form, testId]);

  if (!ready) {
    return (
      <div className="bg-surface rounded-lg shadow-sm p-6">
        <AdminLoadGate
          load={load}
          resourceLabel={t('admin.toolRules.resource', 'tool rules and hooks')}
          loadingFallback={
            <div className="flex items-center justify-center py-8">
              <Icon
                name="loader"
                className="h-6 w-6 animate-spin text-admin-accent dark:text-admin-accent-fg-dark"
              />
            </div>
          }
        />
      </div>
    );
  }

  const decisionLabel = decision =>
    ({
      deny: t('admin.toolRules.deny', 'Never run'),
      ask: t('admin.toolRules.ask', 'Always ask'),
      allow: t('admin.toolRules.allow', 'Run without asking')
    })[decision];
  const decisionHelp = decision =>
    ({
      deny: t(
        'admin.toolRules.denyHelp',
        'These tools are not offered to the model, and a call is refused. Wins over everything else.'
      ),
      ask: t('admin.toolRules.askHelp', 'A person approves every call of these tools.'),
      allow: t(
        'admin.toolRules.allowHelp',
        'No approval for these tools, unless "All tools" is set to always ask, an app asks, or the action is new or changed.'
      )
    })[decision];

  const setHook = (index, patch) =>
    setForm(prev => ({
      ...prev,
      hooks: prev.hooks.map((hook, i) => (i === index ? { ...hook, ...patch } : hook))
    }));
  const removeHook = index =>
    setForm(prev => ({ ...prev, hooks: prev.hooks.filter((_, i) => i !== index) }));
  const addHook = () => setForm(prev => ({ ...prev, hooks: [...prev.hooks, newHook(prev.hooks)] }));

  return (
    <div className="space-y-6 bg-surface rounded-lg shadow-sm p-6" data-testid="tool-rules-config">
      <div>
        <h2 className="text-lg font-semibold text-fg-strong">
          {t('admin.toolRules.title', 'Rules and hooks')}
        </h2>
        <p className="mt-1 text-sm text-fg-tertiary">
          {t(
            'admin.toolRules.description',
            'Name tools by pattern and decide what happens when the model calls them, in chats, sub-agents, workflows and scheduled tasks. A pattern is a tool id such as mcp:hr-server:delete_file, where * stands for any text inside one part and ** for anything. Never run wins over always ask, and always ask over run without asking.'
          )}
        </p>
      </div>

      {message && (
        <div
          className={`rounded-md p-3 text-sm ${
            message.type === 'success'
              ? 'bg-success-subtle text-success'
              : 'bg-danger-subtle text-danger-strong'
          }`}
        >
          {message.text}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        {DECISIONS.map(decision => (
          <div key={decision}>
            <label htmlFor={`${baseId}-${decision}`} className={LABEL_CLASS}>
              {decisionLabel(decision)}
            </label>
            <textarea
              id={`${baseId}-${decision}`}
              rows={4}
              value={form[decision]}
              onChange={e => setForm(prev => ({ ...prev, [decision]: e.target.value }))}
              placeholder={
                {
                  deny: 'mcp:*:delete_*',
                  ask: 'mcp:hr-server:*',
                  allow: 'integration:jira:search'
                }[decision]
              }
              aria-describedby={`${baseId}-${decision}-help`}
              className={`${INPUT_CLASS} font-mono`}
              spellCheck={false}
            />
            <p id={`${baseId}-${decision}-help`} className={HELP_CLASS}>
              {decisionHelp(decision)} {t('admin.toolRules.onePerLine', 'One pattern per line.')}
            </p>
          </div>
        ))}
      </div>

      {problem && <p className="text-sm text-danger">{problem}</p>}

      <div className="rounded-md border border-line p-4">
        <label htmlFor={`${baseId}-test`} className={LABEL_CLASS}>
          {t('admin.toolRules.tester', 'Which rule matches this tool?')}
        </label>
        <input
          id={`${baseId}-test`}
          type="text"
          value={testId}
          onChange={e => setTestId(e.target.value)}
          placeholder="mcp:hr-server:delete_file"
          className={`${INPUT_CLASS} font-mono`}
          aria-describedby={`${baseId}-test-help ${baseId}-test-result`}
          spellCheck={false}
        />
        <p id={`${baseId}-test-help`} className={HELP_CLASS}>
          {t(
            'admin.toolRules.testerHelp',
            'Tool ids: mcp:<server>:<tool>, a2a:<agent>:<skill>, integration:<installation>:<action>, tool:<tool id>. Tests what this form holds, saved or not.'
          )}
        </p>
        <p id={`${baseId}-test-result`} className="mt-2 text-sm text-fg-emphasis">
          {tested &&
            (tested.rule
              ? t('admin.toolRules.testerMatch', '{{decision}}, by the pattern {{pattern}}.', {
                  decision: decisionLabel(tested.rule.decision),
                  pattern: tested.rule.pattern
                })
              : t(
                  'admin.toolRules.testerNoMatch',
                  'No rule matches: the approval modes above decide.'
                ))}
          {tested && tested.hooks.length > 0 && (
            <>
              {' '}
              {t('admin.toolRules.testerHooks', 'Hooks called: {{hooks}}.', {
                hooks: tested.hooks.map(hook => hook.id).join(', ')
              })}
            </>
          )}
        </p>
      </div>

      <div>
        <h3 className="text-base font-semibold text-fg-strong">
          {t('admin.toolRules.hooksTitle', 'Hooks')}
        </h3>
        <p className="mt-1 text-sm text-fg-tertiary">
          {t(
            'admin.toolRules.hooksDescription',
            'A hook sends a matching tool call to your policy service. Before the call, the service answers allow, deny or ask. After the call, it can replace the result, for example to remove personal data. A hook that fails or is too slow refuses the call, unless you let it pass.'
          )}
        </p>
        <div className="mt-4 space-y-4">
          {form.hooks.map((hook, index) => {
            const id = `${baseId}-hook-${index}`;
            return (
              <fieldset
                key={hook._key}
                className="rounded-md border border-line p-4"
                data-testid="tool-hook"
              >
                <legend className="px-1 text-sm font-medium text-fg-secondary">
                  {hook.id || t('admin.toolRules.hookUnnamed', 'New hook')}
                </legend>
                <div className="grid gap-4 md:grid-cols-3">
                  <div>
                    <label htmlFor={`${id}-id`} className={LABEL_CLASS}>
                      {t('admin.toolRules.hookId', 'Name')}
                    </label>
                    <input
                      id={`${id}-id`}
                      type="text"
                      value={hook.id}
                      onChange={e => setHook(index, { id: e.target.value })}
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div>
                    <label htmlFor={`${id}-event`} className={LABEL_CLASS}>
                      {t('admin.toolRules.hookEvent', 'When')}
                    </label>
                    <select
                      id={`${id}-event`}
                      value={hook.event}
                      onChange={e => setHook(index, { event: e.target.value })}
                      className={INPUT_CLASS}
                    >
                      {TOOL_HOOK_EVENTS.map(event => (
                        <option key={event} value={event}>
                          {event === 'preTool'
                            ? t('admin.toolRules.preTool', 'Before the tool runs')
                            : t('admin.toolRules.postTool', 'After the tool ran')}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor={`${id}-match`} className={LABEL_CLASS}>
                      {t('admin.toolRules.hookMatch', 'Tools')}
                    </label>
                    <input
                      id={`${id}-match`}
                      type="text"
                      value={hook.match ?? ''}
                      onChange={e => setHook(index, { match: e.target.value })}
                      placeholder="**"
                      className={`${INPUT_CLASS} font-mono`}
                      spellCheck={false}
                    />
                  </div>
                  <div className="md:col-span-3">
                    <label htmlFor={`${id}-url`} className={LABEL_CLASS}>
                      {t('admin.toolRules.hookUrl', 'Address')}
                    </label>
                    <input
                      id={`${id}-url`}
                      type="url"
                      value={hook.url}
                      onChange={e => setHook(index, { url: e.target.value })}
                      placeholder="https://policy.example.com/ihub/tool-hook"
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div>
                    <label htmlFor={`${id}-timeout`} className={LABEL_CLASS}>
                      {t('admin.toolRules.hookTimeout', 'Timeout (ms)')}
                    </label>
                    <input
                      id={`${id}-timeout`}
                      type="number"
                      min={100}
                      max={30000}
                      value={hook.timeoutMs ?? ''}
                      onChange={e =>
                        setHook(index, {
                          timeoutMs: e.target.value === '' ? '' : Number(e.target.value)
                        })
                      }
                      placeholder="3000"
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div>
                    <label htmlFor={`${id}-fail`} className={LABEL_CLASS}>
                      {t('admin.toolRules.hookFailMode', 'If the hook fails')}
                    </label>
                    <select
                      id={`${id}-fail`}
                      value={hook.failMode === 'open' ? 'open' : 'closed'}
                      onChange={e => setHook(index, { failMode: e.target.value })}
                      className={INPUT_CLASS}
                    >
                      {TOOL_HOOK_FAIL_MODES.map(mode => (
                        <option key={mode} value={mode}>
                          {hook.event === 'postTool'
                            ? mode === 'closed'
                              ? t('admin.toolRules.failWithhold', 'Withhold the result')
                              : t('admin.toolRules.failKeep', 'Keep the result')
                            : mode === 'closed'
                              ? t('admin.toolRules.failClosed', 'Refuse the call')
                              : t('admin.toolRules.failOpen', 'Let the call pass')}
                        </option>
                      ))}
                    </select>
                  </div>
                  <CredentialRefSelect
                    id={`${id}-credential`}
                    value={hook.credentialRef || ''}
                    onChange={credentialRef => setHook(index, { credentialRef })}
                    types={['secret']}
                    label={t('admin.toolRules.hookCredential', 'Signing secret')}
                    emptyLabel={t('admin.toolRules.hookUnsigned', 'Not signed')}
                  />
                </div>
                <div className="mt-4 flex items-center justify-between">
                  <label className="inline-flex items-center gap-2 text-sm text-fg-secondary">
                    <input
                      type="checkbox"
                      checked={hook.enabled !== false}
                      onChange={e => setHook(index, { enabled: e.target.checked })}
                    />
                    {t('admin.toolRules.hookEnabled', 'On')}
                  </label>
                  <button
                    type="button"
                    onClick={() => removeHook(index)}
                    className="text-sm text-danger hover:underline"
                  >
                    {t('admin.toolRules.hookRemove', 'Remove hook')}
                  </button>
                </div>
              </fieldset>
            );
          })}
          <button
            type="button"
            onClick={addHook}
            className="inline-flex items-center gap-1 rounded-md border border-button-secondary-border px-3 py-2 text-sm text-fg-secondary-strong bg-control hover:bg-control-hover"
          >
            <Icon name="plus" size="sm" />
            {t('admin.toolRules.hookAdd', 'Add hook')}
          </button>
        </div>
      </div>
    </div>
  );
}

export default ToolRulesConfig;
