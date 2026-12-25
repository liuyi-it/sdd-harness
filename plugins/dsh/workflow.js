import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

const binary = fileURLToPath(new URL(process.platform === 'win32' ? './bin/sdd.exe' : './bin/sdd', import.meta.url))
const maxInput = 4 * 1024 * 1024

// 只映射已知阶段，绝不执行 CLI 建议文本或仓库提供的命令。
function commandFor({ state, data }) {
  switch (state) {
    case 'SPEC_WAITING_AGENT':
    case 'SPEC_WAITING_REVIEW': return [data.workflow.lastCommand === 'sdd change' ? 'change' : 'spec']
    case 'SPEC_READY':
    case 'PLAN_WAITING_AGENT': return ['plan']
    case 'PLAN_READY':
    case 'BUILD_WAITING_AGENT': return ['build', 'next']
    case 'BUILD_READY':
    case 'QUALITY_WAITING_FIX':
    case 'QUALITY_WAITING_REVIEW': return ['verify']
    default: return undefined
  }
}

function execute(argv, cwd, signal, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(argv[0], argv.slice(1), {
      cwd, signal, windowsHide: true, timeout: 60_000, maxBuffer: 16 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (signal.aborted) return reject(signal.reason)
      if (error?.code === 'ENOENT' || error?.code === 'EACCES') {
        return reject(new Error('无法启动 sdd，请检查项目目录、执行权限和插件是否已为本机平台构建。'))
      }
      // 质量阻断和审查未完成也有非零退出码，仍须保留报告和待处理行动。
      try {
        const result = JSON.parse(stdout)
        if (result.exitCode !== (error?.code ?? 0) || typeof result.ok !== 'boolean') throw new Error()
        resolve(result)
      } catch {
        reject(new Error(error?.killed ? 'sdd 执行超时或输出过大，请检查状态。' :
          `sdd 未返回有效结果，请检查插件及沙箱权限。${stderr.trim().slice(0, 400)}`))
      }
    })
    // 子进程在读取前退出时，优先保留 CLI 返回的具体错误。
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') reject(error) })
    child.stdin.end(input)
  })
}

function cli(ctx, { agent, signal, parent, host }) {
  const session = agent?.session
  if (!session || host || ctx.workingDirectory.host(session)) {
    throw new Error('SDD 只支持本地项目，请在目标项目根目录打开本地会话。')
  }
  const cwd = ctx.workingDirectory.get(session)
  if (!cwd || !isAbsolute(cwd)) throw new Error('请先打开目标项目根目录。')
  return async (args, input) => {
    signal.throwIfAborted()
    if (ctx.workingDirectory.get(session) !== cwd || ctx.workingDirectory.host(session)) {
      throw new Error('会话目录已变化，请重新检查项目进度。')
    }
    const policy = ctx.sandboxPolicy.resolve({ session, parent: parent?.token })
    if (policy.mode === 'read-only' && args[0] !== 'status') {
      throw new Error('当前会话只读。请在允许写入该项目的会话中继续。')
    }
    const argv = [binary, '--cwd', cwd, '--json', ...args]
    const command = policy.mode === 'danger-full-access' ? argv : (await ctx.sandbox.confine(argv, policy, signal)).argv
    signal.throwIfAborted()
    return execute(command, cwd, signal, input)
  }
}

// 同一阶段也能连续修订。让回传绑定到实际下发的行动，而不是只检查阶段名。
function replyTo(action) {
  return createHash('sha256').update(JSON.stringify(action)).digest('hex').slice(0, 16)
}

// 随包程序的 next 是终端命令，不能作为模型的恢复操作。
function diagnostic({ code, message }) {
  return { code, message }
}

function compact({ ok, state, changeId, data, actionRequired, warnings, error }, workspace = data?.workflow?.workspace) {
  const changes = data?.activeChanges?.map(({ changeId, title, phase }) => ({ changeId, title, phase }))
  return {
    ok, state, changeId, title: data?.selectedChange?.title, changes,
    tasks: data?.workflow?.tasks, taskStatus: data?.status,
    workspace: workspace && {
      worktreePath: workspace.worktreePath, branchName: workspace.branchName, baselineCommit: workspace.baselineCommit,
    },
    report: data?.report, warnings: warnings?.map(diagnostic), error: error && diagnostic(error),
    ...(actionRequired && { replyTo: replyTo(actionRequired), actionRequired }),
  }
}

const inputs = {
  status: ['changeId'], start: ['requirement'], revise: ['changeId', 'requirement'],
  next: ['changeId'], submit: ['changeId', 'replyTo', 'result'],
  retry: ['changeId', 'authorization'], recheck: ['changeId'], archive: ['changeId'],
}

export const parameters = {
  type: 'object', additionalProperties: false, required: ['action'],
  properties: {
    action: { type: 'string', enum: Object.keys(inputs) },
    changeId: { type: 'string', description: '从 status 或最近行动获取；除 status、start、next 外必填。' },
    requirement: { type: 'string', description: '仅 start / revise：用户的新需求或修订，保留仍有效的约束。' },
    replyTo: { type: 'string', description: '仅 submit：原样复制最新行动的 replyTo。' },
    result: { type: 'object', additionalProperties: true, description: '仅 submit：符合本次 resultSchema 的完整结果对象，不要转义为字符串。' },
    authorization: { type: 'string', description: '仅 retry：用户明确同意再修一轮的原话；没有授权必须先询问。' },
  },
}

function validate(args) {
  if (!args || typeof args.action !== 'string' || !Object.hasOwn(inputs, args.action)) throw new Error('请选择有效的 SDD 操作。')
  const keys = inputs[args.action]
  if (Object.keys(args).some(key => key !== 'action' && !keys.includes(key))) throw new Error('本次 SDD 操作包含无关参数。')
  for (const key of keys) {
    const value = args[key]
    if (value === undefined && (args.action === 'status' || args.action === 'next')) continue
    if (key === 'result') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请提交结果对象。')
    } else if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
      throw new Error(`请提供有效的 ${key}。`)
    }
  }
  if (args.requirement && [...args.requirement].length > 32768) throw new Error('请将需求精简到 32768 字符以内。')
}

export async function workflow(ctx, args, exec) {
  validate(args)
  const run = cli(ctx, exec)
  const { action, changeId, requirement, result } = args
  const status = await run(['status', ...(changeId ? [`--change=${changeId}`] : [])])
  if (!status.ok || action === 'status') return compact(status)
  if (action === 'start') {
    const init = status.state === 'NOT_INITIALIZED' ? await run(['init', '--timeout', '45']) : undefined
    if (init && !init.ok) return compact(init)
    const started = await run(['spec', '--', requirement])
    if (init?.warnings) started.warnings = [...init.warnings, ...(started.warnings ?? [])]
    return compact(started)
  }
  if (!status.changeId) return compact(status)
  const selected = [`--change=${status.changeId}`]
  const finish = response => compact(response, status.data?.workflow?.workspace)
  if (action === 'revise') return finish(await run(['change', ...selected, '--', requirement]))
  if (action === 'retry') {
    if (status.state !== 'QUALITY_BLOCKED') throw new Error('只有质量检查阻断且用户已明确授权时才能再修一轮。')
    return finish(await run(['verify', ...selected, '--continue']))
  }
  if (action === 'recheck') {
    if (status.state !== 'QUALITY_READY') throw new Error('只有已通过验证的变更可重新检查。')
    return finish(await run(['verify', ...selected]))
  }
  if (action === 'archive') {
    if (status.state !== 'QUALITY_READY') throw new Error('只有验证和审查均通过后才能归档。')
    return finish(await run(['archive', ...selected]))
  }
  const command = commandFor(status)
  if (action === 'next') return finish(command ? await run([...command, ...selected]) : status)
  if (!command || !status.state.includes('_WAITING_')) throw new Error('没有等待回传的行动，请重新检查进度。')
  const input = JSON.stringify(result)
  if (Buffer.byteLength(input) > maxInput) throw new Error('结果超过 4 MiB，请精简证据后重新提交。')
  const pending = await run([...command, ...selected])
  if (!pending.ok && !pending.actionRequired) return finish(pending)
  if (!pending.actionRequired || replyTo(pending.actionRequired) !== args.replyTo) {
    throw new Error('行动已变化，未写入旧结果。请用 next 恢复最新行动。')
  }
  const submit = command[0] === 'build' ? ['build', 'complete', '--task', pending.actionRequired.taskId] : command
  return finish(await run([...submit, ...selected, '--result-json', '-'], input))
}
