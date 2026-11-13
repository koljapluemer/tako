// Runs agent tool calls against the open document. Both the MCP bridge sockets and the in-page agent use it.
import type { OpenedDocument } from '../model';
import type { AgentQuery, CommandResult, DocumentCommand, DocumentSummary, TextReplacement } from '../worker-protocol';
import spec from './agent-spec.json';

export type ToolTrace = {
  browser_ms: number; swap_ms?: number; revision_before?: number; revision_after?: number;
  phases?: Record<string, number>; class_delta?: Record<string, number>;
};
export type ToolOutcome = { result?: unknown; error?: string; trace: ToolTrace };
type Edit = OpenedDocument & { command: CommandResult };
type Schema = { properties?: Record<string, { default?: unknown }>; required?: string[] };

export type ToolRunnerOptions = {
  document: () => DocumentSummary | null;
  changed: (opened: OpenedDocument, summary: string, ids: number[]) => Promise<void>;
  query: (query: AgentQuery) => Promise<unknown>;
  execute: (document: DocumentSummary, command: DocumentCommand, title?: string) => Promise<Edit>;
  revision: (action: 'undo' | 'redo', document: DocumentSummary) => Promise<Edit>;
  revise: (document: DocumentSummary, edit: { editId: string; values: Record<string, unknown>; replacements: TextReplacement[] }) => Promise<Edit>;
};

export type ToolRunner = {
  /** Runs one tool and reports its outcome, never throwing. */
  run: (name: string, args: Record<string, unknown>) => Promise<ToolOutcome>;
  /** Runs one tool, throwing on error. For tests and the dev hook. */
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>;
};

const queryMethods = new Set(['model_overview', 'find_elements', 'get_element', 'context_around', 'get_focus', 'list_materials', 'kit_help']);
const schemas = new Map<string, Schema>(spec.tools.map((tool) => [tool.name, tool.parameters as unknown as Schema]));

/** Fills schema defaults and checks required arguments, which the agent's tool schemas promise. */
export function prepareArgs(name: string, args: Record<string, unknown>): Record<string, unknown> {
  const schema = schemas.get(name);
  if (!schema) throw new Error(`unknown tool ${name}`);
  const prepared = { ...args };
  for (const [key, property] of Object.entries(schema.properties ?? {})) {
    if (prepared[key] == null && property.default !== undefined) prepared[key] = property.default;
  }
  const missing = (schema.required ?? []).filter((key) => prepared[key] == null);
  if (missing.length) throw new Error(`${name} is missing ${missing.join(', ')}`);
  return prepared;
}

/** Timing and class counts belong in the trace; the model would only pay tokens to read them. */
function splitTraceFields(result: unknown): { visible: unknown; traced: Pick<ToolTrace, 'phases' | 'class_delta'> } {
  if (!result || typeof result !== 'object' || !('timing' in result)) return { visible: result, traced: {} };
  const { timing, class_delta, ...visible } = result as { timing?: Record<string, number>; class_delta?: Record<string, number> };
  return { visible, traced: { phases: timing, class_delta } };
}

export function createToolRunner(options: ToolRunnerOptions): ToolRunner {
  const dispatch = async (name: string, args: Record<string, unknown>, timing: { swap_ms?: number }): Promise<unknown> => {
    if (queryMethods.has(name)) return options.query({ method: name, params: args } as AgentQuery);
    const document = options.document();
    if (!document) throw new Error('no browser project is open');
    const publish = async (changed: Edit) => {
      const swapping = performance.now();
      await options.changed(changed, changed.command.summary, changed.command.changed);
      timing.swap_ms = Math.round(performance.now() - swapping);
      return changed.command;
    };
    if (name === 'undo' || name === 'redo') return publish(await options.revision(name, document));
    const values = (args.params ?? {}) as Record<string, unknown>;
    if (name === 'revise_edit') {
      return publish(await options.revise(document, {
        editId: String(args.edit_id), values, replacements: (args.replacements ?? []) as TextReplacement[],
      }));
    }
    if (name === 'run_ifcopenshell' && args.commit === false) {
      return options.query({ method: 'inspect_with_script', params: { code: String(args.code), values } });
    }

    let command: DocumentCommand;
    const targets = (args.elements as string[] | undefined ?? [args.element as string]).filter(Boolean)
      .map((value) => value.startsWith('#') ? { expressID: Number(value.slice(1)) } : { globalId: value });
    if (name === 'run_ifcopenshell') {
      command = { kind: 'script', targets: [], params: { code: String(args.code), summary: String(args.summary), values } };
    } else if (name === 'set_name') {
      command = { kind: 'setName', targets, params: { name: String(args.name) } };
    } else if (name === 'set_attribute') {
      command = {
        kind: 'setAttribute', targets,
        params: { attribute: String(args.attribute), value: args.value as string | number | boolean | null },
      };
    } else if (name === 'set_property') {
      command = {
        kind: 'setProperty', targets,
        params: { pset: String(args.pset), name: String(args.name), value: args.value as string | number | boolean },
      };
    } else if (name === 'resize_door_or_window') {
      command = {
        kind: 'resizeFilling', targets,
        params: {
          width: args.width == null ? undefined : Number(args.width),
          height: args.height == null ? undefined : Number(args.height),
          anchor: 'center',
        },
      };
    } else if (name === 'move_elements') {
      command = {
        kind: 'moveElements', targets,
        params: { x: Number(args.x ?? 0), y: Number(args.y ?? 0), z: Number(args.z ?? 0) },
      };
    } else if (name === 'delete_elements') {
      command = { kind: 'deleteElements', targets, params: { confirmationToken: String(args.confirmation_token ?? '') } };
    } else {
      throw new Error(`unsupported browser tool ${name}`);
    }

    return publish(await options.execute(document, command, typeof args.title === 'string' ? args.title : undefined));
  };

  const run = async (name: string, args: Record<string, unknown>): Promise<ToolOutcome> => {
    const started = performance.now();
    const revision_before = options.document()?.revision;
    const timing: { swap_ms?: number } = {};
    const trace = (): ToolTrace => ({
      browser_ms: Math.round(performance.now() - started), ...timing, revision_before, revision_after: options.document()?.revision,
    });
    try {
      const { visible, traced } = splitTraceFields(await dispatch(name, prepareArgs(name, args), timing));
      return { result: visible, trace: { ...trace(), ...traced } };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error), trace: trace() };
    }
  };

  const call = async (name: string, args: Record<string, unknown>) => {
    const { result, error } = await run(name, args);
    if (error) throw new Error(error);
    return result;
  };
  return { run, call };
}
