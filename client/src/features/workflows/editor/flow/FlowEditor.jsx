// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  ReactFlowProvider,
  EdgeChangeset,
  useReactFlow
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { useAnnounce } from '../../../../shared/announce/AnnouncerProvider';
import { stepKindLabel, stepTitle } from '../../steps/stepLabels';
import BranchNote from '../steps/BranchNote';
import { putInArm } from '../steps/branchNotes';
import StepForm from '../steps/StepForm';
import { AddStepMenu } from '../steps/StepListEditor';
import { SMALL_BUTTON_CLASS } from '../steps/stepFields';
import {
  ADDABLE_KINDS,
  BODY_KINDS,
  addStep,
  duplicateStep,
  listOf,
  missingFieldsOf,
  removeStep,
  updateStep
} from '../steps/stepListModel';
import { missingActionInputs } from '../steps/stepCatalog';
import { valueChoicesFor } from '../steps/stepValues';
import {
  NODE_HEIGHT,
  NODE_WIDTH,
  connect,
  disconnect,
  disconnectAll,
  flowOf,
  placeStep,
  runsAfterChoices,
  withFullLayout
} from './flowModel';

/** No step has a problem yet: one object, so the nodes are not rebuilt on every render. */
const NO_PROBLEMS = Object.freeze({});

/** The flow editor never re-chains `after`: the connections are as drawn. */
const AS_DRAWN = { chain: false };

/** A step on the canvas: its title, its kind, and what is still missing. */
const StepNode = memo(function StepNode({ data, selected }) {
  const { t, i18n } = useTranslation();
  const { step, problems = 0, unfilled = 0 } = data;
  const title = stepTitle(t, step, i18n.language);
  const kind = stepKindLabel(t, step.kind);
  const missing = missingFieldsOf(step).length + problems + unfilled;
  return (
    <div
      className={`rounded-control border bg-surface px-3 py-2 text-left shadow-sm ${
        selected ? 'border-focus ring-2 ring-focus' : 'border-line'
      }`}
      style={{ width: NODE_WIDTH, minHeight: NODE_HEIGHT }}
    >
      {step.kind !== 'start' && <Handle type="target" position={Position.Top} />}
      <p className="truncate text-sm font-medium text-fg">{title}</p>
      {title !== kind && <p className="truncate text-xs text-fg-muted">{kind}</p>}
      {missing > 0 && (
        <p className="text-xs text-warning">
          {t('workflows.flowEditor.missing', 'Needs attention')}
        </p>
      )}
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
});

/** A For each: a frame that holds its body steps. */
const ForEachFrame = memo(function ForEachFrame({ data, selected }) {
  const { t, i18n } = useTranslation();
  const { step } = data;
  return (
    <div
      className={`h-full w-full rounded-control border-2 border-dashed bg-subtle px-3 py-2 ${
        selected ? 'border-focus' : 'border-line-control'
      }`}
    >
      <Handle type="target" position={Position.Top} />
      <p className="truncate text-sm font-medium text-fg">{stepTitle(t, step, i18n.language)}</p>
      <p className="text-xs text-fg-muted">
        {t('workflows.stepEditor.forEachBody', 'For each item, run:')}
      </p>
      <Handle type="source" position={Position.Bottom} />
    </div>
  );
});

const nodeTypes = { step: StepNode, forEachFrame: ForEachFrame };

/** The label and look of a connection, by why it is there. */
function edgeLook(t, edge) {
  const kind = edge.data?.kind;
  const look = {
    ...edge,
    markerEnd: { type: MarkerType.ArrowClosed },
    focusable: true
  };
  if (kind === 'arm') {
    look.label =
      edge.data.arm === 'true'
        ? t('workflows.flowEditor.armTrue', 'Yes')
        : t('workflows.flowEditor.armFalse', 'No');
  }
  if (kind === 'either') {
    look.label = t('workflows.flowEditor.armEither', 'Yes or No');
    look.style = { strokeDasharray: '2 4' };
  }
  if (kind === 'reads') look.style = { strokeDasharray: '6 4' };
  if (kind === 'start') look.style = { opacity: 0.5 };
  return look;
}

/**
 * The side panel of the selected step: its form, the steps it runs after, and
 * Duplicate and Remove.
 */
function StepPanel({
  workflow,
  step,
  onChange,
  onConnect,
  onDisconnect,
  apply,
  nameOf,
  approverGroups = null,
  catalog = undefined
}) {
  const { t } = useTranslation();
  const choices = runsAfterChoices(workflow, step.id);
  const isStart = step.kind === 'start';
  return (
    <aside
      aria-labelledby="flow-panel-heading"
      className="w-full space-y-4 overflow-y-auto border-l border-line bg-surface p-3 lg:w-96"
      data-testid="flow-panel"
    >
      <h3 id="flow-panel-heading" className="text-base font-semibold text-fg">
        {nameOf(step)}
      </h3>
      {!isStart && (
        <fieldset className="space-y-1" data-testid="flow-runs-after">
          <legend className="text-sm font-medium text-fg">
            {t('workflows.flowEditor.runsAfter', 'Runs after')}
          </legend>
          {choices.length === 0 && (
            <p className="text-xs text-fg-muted">
              {t('workflows.flowEditor.runsAfterNone', 'Only Start comes before this step.')}
            </p>
          )}
          {choices.map(choice => (
            <label key={choice.id} className="flex items-center gap-2 text-sm text-fg">
              <input
                type="checkbox"
                checked={choice.connected}
                disabled={choice.fixed}
                onChange={event =>
                  event.target.checked
                    ? onConnect(choice.id, step.id)
                    : onDisconnect(choice.id, step.id)
                }
              />
              <span>{nameOf(workflow.steps.find(entry => entry.id === choice.id))}</span>
              {choice.fixed && (
                <span className="text-xs text-fg-muted">
                  {t('workflows.flowEditor.usesResult', '(uses its result)')}
                </span>
              )}
            </label>
          ))}
        </fieldset>
      )}
      {!isStart && (
        <BranchNote
          steps={workflow.steps}
          step={step}
          nameOf={nameOf}
          onPick={(branch, arm) =>
            apply({ workflow: putInArm(workflow, step.id, branch, arm, AS_DRAWN) })
          }
        />
      )}
      <StepForm
        key={step.id}
        step={step}
        workflow={workflow}
        choices={valueChoicesFor(workflow, step.id)}
        onChange={next => onChange(updateStep(workflow, step.id, next, AS_DRAWN))}
        approverGroups={approverGroups}
        catalog={catalog}
      />
      {!isStart && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={SMALL_BUTTON_CLASS}
            onClick={() =>
              apply(
                duplicateStep(workflow, step.id, AS_DRAWN),
                t('workflows.stepEditor.announce.duplicated', 'Duplicated “{{step}}”', {
                  step: nameOf(step)
                })
              )
            }
          >
            {t('workflows.stepEditor.duplicate', 'Duplicate')}
          </button>
          <button
            type="button"
            className={SMALL_BUTTON_CLASS}
            onClick={() =>
              apply(
                removeStep(workflow, step.id, AS_DRAWN),
                t('workflows.stepEditor.announce.removed', 'Removed “{{step}}”', {
                  step: nameOf(step)
                })
              )
            }
          >
            {t('workflows.stepEditor.remove', 'Remove')}
          </button>
        </div>
      )}
    </aside>
  );
}

/**
 * The visual flow editor of a version 2 workflow, for admins (#3774, #3784):
 * the same definition as the step list, drawn as a canvas. Each step is a
 * node, each order a connection; a For each is a frame around its body.
 * Drawing a connection writes `after`, removing one removes it; a read and a
 * Branch arm change in the step's form. Positions go to the workflow's
 * `layout`, which only this editor reads.
 *
 * Keyboard: Tab reaches every node and connection; Enter selects; the arrow
 * keys move the selected node; Delete removes the selected connection; the
 * side panel's "Runs after" connects without dragging (WCAG 2.5.7).
 *
 * @param {Object} props
 * @param {Object} props.workflow - Normalised by `normalizeStepWorkflow`.
 * @param {(workflow: Object) => void} props.onChange
 * @param {Object<string, string[]>} [props.problems] - Step id → what the last save said about it.
 * @param {Object} [props.catalog] - The models and tools the forms offer (`useStepCatalog`).
 */
function FlowEditorInner({
  workflow,
  onChange,
  problems = NO_PROBLEMS,
  approverGroups = null,
  catalog = undefined
}) {
  const { t, i18n } = useTranslation();
  const announce = useAnnounce();
  const [selectedId, setSelectedId] = useState(null);
  const [refusal, setRefusal] = useState(null);
  const steps = useMemo(() => workflow.steps || [], [workflow.steps]);
  const nameOf = useCallback(
    step => (step ? stepTitle(t, step, i18n.language) : ''),
    [t, i18n.language]
  );
  const flow = useMemo(() => flowOf(workflow), [workflow]);
  const tools = catalog?.tools ?? null;
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  // React Flow keeps selection, drags and measured sizes in its nodes; the
  // workflow keeps the rest. When the workflow, its problems or the selection
  // change, the nodes are rebuilt from it during render.
  const [shown, setShown] = useState(null);
  if (
    !shown ||
    shown.flow !== flow ||
    shown.problems !== problems ||
    shown.tools !== tools ||
    shown.selectedId !== selectedId
  ) {
    setShown({ flow, problems, tools, selectedId });
    setNodes(previous => {
      const kept = new Map(previous.map(node => [node.id, node]));
      return flow.nodes.map(node => ({
        ...node,
        ariaLabel: nameOf(node.data.step),
        data: {
          ...node.data,
          problems: (problems[node.id] || []).length,
          unfilled: missingActionInputs(node.data.step, tools).length
        },
        selected: node.id === selectedId,
        ...(kept.get(node.id)?.measured ? { measured: kept.get(node.id).measured } : {})
      }));
    });
    setEdges(previous => {
      const selected = new Set(previous.filter(edge => edge.selected).map(edge => edge.id));
      const byId = new Map(steps.map(step => [step.id, step]));
      return flow.edges.map(edge => ({
        ...edgeLook(t, edge),
        ariaLabel: t('workflows.flowEditor.connection', '“{{to}}” runs after “{{from}}”', {
          from: nameOf(byId.get(edge.source)),
          to: nameOf(byId.get(edge.target))
        }),
        selected: selected.has(edge.id)
      }));
    });
  }

  // A step added or removed: show the whole flow again.
  const { fitView } = useReactFlow();
  const stepKey = steps.map(step => step.id).join(' ');
  useEffect(() => {
    const frame = requestAnimationFrame(() => fitView({ padding: 0.15, duration: 200 }));
    return () => cancelAnimationFrame(frame);
  }, [stepKey, fitView]);

  /** Applies a model change, or shows why it was refused. */
  const apply = useCallback(
    (result, message) => {
      if (result.error) {
        const params = Object.fromEntries(
          Object.entries(result.error.params || {}).map(([name, value]) => {
            const named = steps.find(step => step.id === value);
            return [name, named ? nameOf(named) : value];
          })
        );
        const text = t(
          `workflows.flowEditor.refusals.${result.error.key}`,
          t(`workflows.stepEditor.refusals.${result.error.key}`, result.error.fallback, params),
          params
        );
        setRefusal(text);
        announce(text);
        return false;
      }
      setRefusal(null);
      onChange(result.workflow);
      if (message) announce(message);
      return true;
    },
    [announce, nameOf, onChange, steps, t]
  );

  const onConnectSteps = useCallback(
    (source, target) =>
      apply(
        connect(workflow, source, target),
        t('workflows.flowEditor.announce.connected', '“{{to}}” now runs after “{{from}}”', {
          from: nameOf(steps.find(step => step.id === source)),
          to: nameOf(steps.find(step => step.id === target))
        })
      ),
    [apply, nameOf, steps, t, workflow]
  );
  const onDisconnectSteps = useCallback(
    (source, target) =>
      apply(
        disconnect(workflow, source, target),
        t('workflows.flowEditor.announce.disconnected', '“{{to}}” no longer waits for “{{from}}”', {
          from: nameOf(steps.find(step => step.id === source)),
          to: nameOf(steps.find(step => step.id === target))
        })
      ),
    [apply, nameOf, steps, t, workflow]
  );

  // React Flow hands over a changeset: apply it to the nodes it shows, keep a
  // finished move in the layout and follow the selection.
  const onNodesChange = useCallback(
    changeset => {
      setNodes(current => changeset.applyTo(current));
      const changes = changeset.toArray();
      // A drag that ended, or a move by the arrow keys, keeps the new place.
      const placed = changes.filter(
        change => change.type === 'position' && change.position && change.dragging !== true
      );
      if (placed.length) {
        let next = workflow.layout ? workflow : withFullLayout(workflow);
        for (const change of placed) next = placeStep(next, change.id, change.position);
        onChange(next);
      }
      const selection = changes.filter(change => change.type === 'select');
      if (selection.length) {
        const chosen = selection.find(change => change.selected);
        if (chosen) setSelectedId(chosen.id);
        else if (selection.some(change => change.id === selectedId)) setSelectedId(null);
      }
    },
    [onChange, selectedId, workflow]
  );

  // A connection leaves only through the model (see onBeforeDelete).
  const onEdgesChange = useCallback(changeset => {
    const kept = new EdgeChangeset(changeset.toArray().filter(change => change.type !== 'remove'));
    setEdges(current => kept.applyTo(current));
  }, []);

  // Deleting goes through the model: a connection only when it is drawn as
  // `after`; a step through Remove in its panel. Several selected connections
  // are removed together, or none of them.
  const onBeforeDelete = useCallback(
    async ({ edges: gone }) => {
      if (gone.length === 1) onDisconnectSteps(gone[0].source, gone[0].target);
      else if (gone.length > 1) {
        apply(
          disconnectAll(workflow, gone),
          t('workflows.flowEditor.announce.disconnectedMany', 'Removed {{count}} connections', {
            count: gone.length
          })
        );
      }
      return false;
    },
    [apply, onDisconnectSteps, t, workflow]
  );

  const selected = steps.find(step => step.id === selectedId) || null;
  const frame = selected?.kind === 'for-each' ? selected : null;

  const add = kind => {
    const parent = frame ? frame.id : null;
    const list = listOf(steps, parent);
    const last = list.at(-1);
    const result = addStep(workflow, kind, parent, AS_DRAWN);
    if (result.error) return apply(result);
    // A new step runs after the last step of its list, as in the step list.
    let next = result;
    if (last && last.kind !== 'start') {
      const linked = connect(result.workflow, last.id, result.id);
      if (!linked.error) next = { ...linked, id: result.id };
    }
    if (
      apply(
        next,
        t('workflows.stepEditor.announce.added', 'Added “{{step}}”', {
          step: stepKindLabel(t, kind)
        })
      )
    ) {
      setSelectedId(result.id);
    }
    return true;
  };

  return (
    <div className="flex flex-col gap-2" data-testid="flow-editor">
      <div className="flex flex-wrap items-start gap-2">
        <AddStepMenu
          id="flow-add-step"
          kinds={frame ? BODY_KINDS : ADDABLE_KINDS}
          label={
            frame
              ? t('workflows.stepEditor.addInside', 'Add a step inside “{{step}}”', {
                  step: nameOf(frame)
                })
              : t('workflows.stepEditor.addStep', 'Add step')
          }
          onAdd={add}
        />
      </div>
      <p className="text-sm text-fg-muted">
        {t(
          'workflows.flowEditor.intro',
          'Each box is a step; an arrow means the lower step runs after the upper one. Select a step to change it and the steps it runs after. A dashed arrow means the step uses that result.'
        )}
      </p>
      {refusal && (
        <p
          data-testid="flow-refusal"
          className="rounded-control bg-warning-subtle px-2 py-1 text-sm text-warning"
        >
          {refusal}
        </p>
      )}
      <div className="flex min-h-[32rem] flex-col overflow-hidden rounded-control border border-line lg:flex-row">
        <section
          className="h-[32rem] w-full min-w-0 lg:flex-1"
          aria-label={t('workflows.flowEditor.canvas', 'Steps of the workflow as a flow')}
        >
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={({ source, target }) => onConnectSteps(source, target)}
            onBeforeDelete={onBeforeDelete}
            onPaneClick={() => setSelectedId(null)}
            fitView
            minZoom={0.2}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={16} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </section>
        {selected && (
          <StepPanel
            workflow={workflow}
            step={selected}
            onChange={onChange}
            onConnect={onConnectSteps}
            onDisconnect={onDisconnectSteps}
            apply={apply}
            nameOf={nameOf}
            approverGroups={approverGroups}
            catalog={catalog}
          />
        )}
      </div>
    </div>
  );
}

/**
 * @param {Object} props - See {@link FlowEditorInner}.
 */
function FlowEditor(props) {
  return (
    <ReactFlowProvider>
      <FlowEditorInner {...props} />
    </ReactFlowProvider>
  );
}

export default FlowEditor;
