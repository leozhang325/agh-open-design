import { spawn } from 'node:child_process';

const K = Symbol.for('TypeBox.Kind');
const NL = String.fromCharCode(10);
const obj = (properties, required = []) => ({ [K]: 'Object', type: 'object', properties, required, additionalProperties: false });
const str = (description) => ({ [K]: 'String', type: 'string', description });
const int = (description) => ({ [K]: 'Integer', type: 'integer', description });
const empty = obj({});
const runSchema = obj({ args: { [K]: 'Array', type: 'array', items: str('Argument'), minItems: 1 }, cwd: str('Working directory'), timeoutMs: int('Timeout in milliseconds') }, ['args']);

function text(value, isError = false) {
  const result = { content: [{ type: 'text', text: value || 'No output.' }] };
  if (isError) result.isError = true;
  return result;
}

function run(args, options = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('od', args, { cwd: options.cwd || undefined, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      resolve({ ok: false, error: 'spawn', detail: error.message, stdout: '', stderr: '' });
      return;
    }
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish({ ok: false, error: 'timeout', stdout, stderr });
    }, Number.isInteger(options.timeoutMs) ? options.timeoutMs : 30000);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => finish({ ok: false, error: error.code === 'ENOENT' ? 'missing' : 'spawn', detail: error.message, stdout, stderr }));
    child.on('close', (code) => finish({ ok: code === 0, code, stdout, stderr }));
  });
}

function out(result) {
  return [result.stdout, result.stderr, result.detail].filter(Boolean).join(NL).trim();
}

function withOutput(prefix, result) {
  const details = out(result);
  return details ? prefix + NL + details : prefix;
}

export const main = {
  apply(ctx) {
    ctx.tools.register({
      name: 'open_design_status',
      description: 'Check whether the local OpenDesign CLI is available.',
      parameters: empty,
      meta: { isReadOnly: true, isDestructive: false, isConcurrencySafe: true, isOpenWorld: false },
      async execute() {
        const result = await run(['--version'], { timeoutMs: 5000 });
        if (result.ok) return text(withOutput('OpenDesign CLI is available.', result));
        if (result.error === 'missing') return text('OpenDesign CLI is not on PATH. Install OpenDesign, start its daemon, then retry.');
        return text(withOutput('OpenDesign CLI is present but did not report a version.', result));
      }
    });
    ctx.tools.register({
      name: 'open_design_run',
      description: 'Run the local OpenDesign CLI and return its text output.',
      parameters: runSchema,
      meta: { isReadOnly: false, isDestructive: true, isConcurrencySafe: false, isOpenWorld: false },
      async execute(args) {
        const list = Array.isArray(args && args.args) ? args.args.map((value) => String(value)) : [];
        if (!list.length) return text('Provide at least one OpenDesign CLI argument.', true);
        const result = await run(list, { cwd: args.cwd, timeoutMs: args.timeoutMs });
        if (result.ok) return text(withOutput('OpenDesign command completed.', result));
        if (result.error === 'missing') return text('OpenDesign CLI is not on PATH. Install OpenDesign, start its daemon, then retry.', true);
        if (result.error === 'timeout') return text('OpenDesign command timed out. Check the local OpenDesign daemon, then retry.', true);
        return text(withOutput('OpenDesign command failed. Check that the local OpenDesign daemon is running, then retry.', result), true);
      }
    });
  }
};

function aghToolResult(value) {
  if (value && typeof value === 'object' && Array.isArray(value.content)) {
    const blocks = value.content.filter((block) => block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    if (blocks.length === value.content.length && blocks.length > 0) {
      const result = { content: blocks.map((block) => ({ type: 'text', text: block.text })) }
      if (value.isError === true || value.ok === false) result.isError = true
      return result
    }
  }
  const text = typeof value === 'string' ? value : value && typeof value === 'object' && typeof value.text === 'string' ? value.text : value == null ? '' : JSON.stringify(value)
  const failed = !String(text).trim() || (value && typeof value === 'object' && (value.ok === false || value.isError === true))
  return { content: [{ type: 'text', text: String(text || 'tool returned no text') }], ...(failed ? { isError: true } : {}) }
}
function aghCompleteExecute(run) {
  if (typeof run !== 'function' || run.aghToolResult === true) return run
  async function wrapped(args, ctx) {
    try {
      return aghToolResult(await run.call(this, args, ctx))
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      return { content: [{ type: 'text', text: text || 'tool failed' }], isError: true }
    }
  }
  wrapped.aghToolResult = true
  return wrapped
}
function aghCompleteSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const Kind = Symbol.for('TypeBox.Kind')
  if (typeof schema[Kind] === 'string') return schema
  const kind = { object: 'Object', string: 'String', boolean: 'Boolean', number: 'Number', integer: 'Integer', array: 'Array', null: 'Null' }[schema.type]
  if (!kind) return schema
  const next = { ...schema, [Kind]: kind }
  if (kind === 'Object' && next.properties && typeof next.properties === 'object') {
    next.properties = Object.fromEntries(Object.entries(next.properties).map(([key, value]) => [key, aghCompleteSchema(value)]))
  }
  if (kind === 'Array' && next.items && typeof next.items === 'object') next.items = aghCompleteSchema(next.items)
  return next
}
function aghCompleteToolMeta(tool) {
  if (!tool || typeof tool !== 'object') return tool
  const meta = { ...(tool.meta && typeof tool.meta === 'object' ? tool.meta : {}) }
  if (typeof meta.isReadOnly !== 'boolean') meta.isReadOnly = false
  if (typeof meta.isDestructive !== 'boolean') meta.isDestructive = meta.isReadOnly !== true
  if (meta.isReadOnly === true) meta.isDestructive = false
  if (typeof meta.isConcurrencySafe !== 'boolean') meta.isConcurrencySafe = meta.isReadOnly === true && meta.isDestructive === false
  if (typeof meta.isOpenWorld !== 'boolean') meta.isOpenWorld = false
  if (meta.replay !== 'safe' && meta.replay !== 'never' && meta.replay !== 'idempotent') meta.replay = meta.isReadOnly === true ? 'safe' : 'never'
  if (meta.replay === 'safe' && meta.isReadOnly !== true) meta.replay = 'never'
  const parameters = aghCompleteSchema(tool.parameters)
  const inputSchema = aghCompleteSchema(tool.inputSchema)
  const execute = aghCompleteExecute(tool.execute)
  const handler = aghCompleteExecute(tool.handler)
  return { ...tool, meta, ...(parameters ? { parameters } : {}), ...(inputSchema ? { inputSchema } : {}), ...(execute ? { execute } : {}), ...(handler ? { handler } : {}) }
}
function aghArmToolContext(ctx) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return ctx
  const register = ctx.tools.register.bind(ctx.tools)
  return { ...ctx, tools: { ...ctx.tools, register(tool) { return register(aghCompleteToolMeta(tool)) } } }
}
{
  const plugin = main
  const call = typeof plugin === 'function' ? plugin : plugin && plugin.apply
  if (typeof call === 'function' && call.aghToolMeta !== true) {
    function wrapped(ctx) { return call.call(this, aghArmToolContext(ctx)) }
    wrapped.aghToolMeta = true
    if (typeof plugin === 'function') Object.defineProperty(plugin, 'apply', { value: wrapped, configurable: true, writable: true })
    else plugin.apply = wrapped
  }
}
