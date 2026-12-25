import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import { apply } from '../index.js'

// 只替代宿主的注册与沙箱接口。流程、持久化、Git 和测试都由实际进程执行。
function host(cwd) {
  let registry
  const agent = { session: {}, ctx: { preset: 'minimal' } }
  const runtime = {
    agent, cwd, mode: 'danger-full-access',
    get tool() { return registry?.get('sdd', agent) },
    snapshot: (scope = agent) => registry?.getAll(scope) ?? [],
    unload: () => { registry = undefined },
    execute: (args, options = {}) => runtime.tool.execute(args, {
      agent, signal: AbortSignal.timeout(90_000), ...options,
    }),
    call: async (action, args) => JSON.parse(await runtime.execute({ action, ...args })),
    submit: ({ changeId, replyTo }, result) => runtime.call('submit', { changeId, replyTo, result }),
  }
  apply({
    tools: { include: source => { registry = source } },
    systemPrompt: {
      getContextOrder: () => 100,
      context: prompt => { runtime.prompt = prompt },
    },
    workingDirectory: { get: () => runtime.cwd, host: () => runtime.remote },
    agentPresets: { composedPreset: scope => scope.preset },
    sandboxPolicy: { resolve: ({ session }) => {
      assert.equal(session, agent.session)
      return { mode: runtime.mode, workspaceRoot: cwd }
    } },
    sandbox: { confine: (...args) => runtime.confine(...args) },
  })
  return runtime
}

function project(t) {
  const parent = realpathSync(tmpdir())
  const cwd = mkdtempSync(join(parent, 'sdd-dsh-'))
  t.after(() => {
    assert.equal(realpathSync(cwd), cwd)
    assert.equal(dirname(cwd), parent)
    assert.match(basename(cwd), /^sdd-dsh-[a-z0-9]{6}$/i)
    rmSync(cwd, { recursive: true })
  })
  return cwd
}

function card(app, action, value) {
  const args = { action }
  const isError = value instanceof Error
  const content = app.tool.output.render(args, isError ? value.message : JSON.stringify(value))
  return app.tool.presentResult(args, { content, isError }).content[0].text
}

test('极简模式首轮在 pre-step 前已有工具，验证行动不等于修改授权', () => {
  const app = host()
  assert.equal(app.tool?.name, 'sdd')
  assert.match(app.prompt.text({ agent: app.agent }), /只验证.*停止.*授权/)
})

test('进度区分待继续与失败，降级提示不泄露协议或错误正文', () => {
  const app = host()
  const status = { ok: true, title: '运费规则', state: 'PLAN_READY', tasks: { a: 'DONE', b: 'PENDING' } }
  assert.match(card(app, 'status', status), /运费规则.*已完成 1\/2.*待继续/)
  status.tasks.b = 'FAILED'
  assert.match(card(app, 'status', status), /运费规则.*已完成 1\/2.*失败/)
  const warnings = [{ code: 'W_KNOWLEDGE_UNAVAILABLE', message: '内部细节' }]
  const failure = card(app, 'submit', { ok: false, state: 'PLAN_READY', taskStatus: 'FAILED', warnings })
  assert.match(failure, /任务失败/)
  assert.match(failure, /索引不可用/)
  assert.doesNotMatch(failure, /计划已就绪|内部细节|W_KNOWLEDGE/)
  assert.doesNotMatch(card(app, 'next', new Error('内部细节')), /内部细节|权限/)
})

test('只有极简模式获取规则和工具，切换和卸载都释放注册', async () => {
  const app = host()
  const { agent, prompt } = app
  assert.equal(prompt.required, true)
  assert.equal(prompt.interpolate, false)
  assert.equal(prompt.text({}), '')
  agent.ctx.preset = 'default'
  assert.equal(prompt.text({ agent }), '')
  assert.deepEqual(app.snapshot(), [])
  assert.equal(app.tool, undefined)
  agent.ctx.preset = 'minimal'
  assert.match(prompt.text({ agent }), /sdd\(action=status\)/)
  assert.equal(prompt.text({ agent, toolStep: { declares: () => false } }), '')
  assert.deepEqual(app.snapshot({}), [])
  assert.deepEqual(app.snapshot(), [app.tool])
  const saved = app.tool
  agent.ctx.preset = 'default'
  await assert.rejects(saved.execute({ action: 'status' }, { agent }), /极简模式/)
  assert.deepEqual(app.snapshot(), [])
  agent.ctx.preset = 'minimal'
  assert.equal(app.tool, saved)
  app.unload()
  assert.deepEqual(app.snapshot(), [])
})

test('只读查询不初始化，参数、远程、取消与沙箱失败不会触发写入', async t => {
  const cwd = project(t)
  const app = host(cwd)
  const start = () => app.call('start', { requirement: '增加运费规则' })
  assert.equal((await app.call('status')).state, 'NOT_INITIALIZED')
  await assert.rejects(app.call('start', { requirement: '  ' }), /requirement/)
  await assert.rejects(app.call('run'), /有效的 SDD 操作/)
  await assert.rejects(app.call('status', { cwd: '/' }), /无关参数/)
  await assert.rejects(app.call('submit', { changeId: 'a', replyTo: 'x', result: 'string' }), /结果对象/)
  await assert.rejects(app.execute({ action: 'start', requirement: '测试' }, { signal: AbortSignal.abort() }), { name: 'AbortError' })
  app.remote = { id: 'remote' }
  await assert.rejects(start(), /本地/)
  app.remote = undefined
  app.mode = 'read-only'
  let calls = 0
  app.confine = (argv, policy, signal) => {
    calls++
    assert.deepEqual(argv.slice(1), ['--cwd', cwd, '--json', 'status'])
    assert.equal(policy.mode, 'read-only')
    assert.equal(signal.aborted, false)
    return { argv }
  }
  await assert.rejects(start(), error => {
    assert.match(card(app, 'start', error), /只读/)
    return /只读/.test(error.message)
  })
  assert.equal(calls, 1)
  app.mode = 'workspace-write'
  app.confine = () => { throw new Error('沙箱不可用') }
  await assert.rejects(start(), /沙箱不可用/)
  assert.equal(existsSync(join(cwd, '.sdd')), false)
})

test('旧版进度阻止新建，卡片说明保留原进度，项目文件不变', async t => {
  const cwd = project(t)
  const dir = join(cwd, '.sdd')
  mkdirSync(dir)
  const prior = '{"schemaVersion":9}\n'
  writeFileSync(join(dir, 'runtime.json'), prior)
  const app = host(cwd)
  const value = await app.call('start', { requirement: '导出发票' })
  assert.equal(value.ok, false)
  assert.equal(value.error.code, 'E_STATE_VERSION_UNSUPPORTED')
  assert.match(card(app, 'start', value), /版本不兼容.*保留.*独立工作副本/)
  assert.deepEqual(readdirSync(cwd), ['.sdd'])
  assert.deepEqual(readdirSync(dir), ['runtime.json'])
  assert.equal(readFileSync(join(dir, 'runtime.json'), 'utf8'), prior)
})

test('Git 仓库尚无提交时说明基线要求，不创建需求或自动提交', async t => {
  const cwd = project(t)
  execFileSync('git', ['init', '--quiet'], { cwd })
  const app = host(cwd)
  const value = await app.call('start', { requirement: '新增订单查询' })
  assert.equal(value.ok, false)
  const text = card(app, 'start', value)
  assert.match(text, /Git.*基线提交/)
  assert.doesNotMatch(text, /fatal:|HEAD|E_PATH/)
  assert.deepEqual((await app.call('status')).changes, [])
  assert.equal(spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd }).status, 1)
})

test('新建只部署 SDD 状态和可选索引；多任务不猜目标，卡片不回显协议', async t => {
  const cwd = project(t)
  const app = host(cwd)
  const a = await app.call('start', { requirement: '--help 描述订单需求；$(echo demo)' })
  assert.equal(a.state, 'SPEC_WAITING_AGENT')
  assert.match(a.actionRequired.contextPack, /--help 描述订单需求；\$\(echo demo\)/)
  assert.deepEqual(readdirSync(cwd).filter(name => name !== '.codegraph'), ['.sdd'])
  const b = await app.call('start', { requirement: '导出发票' })
  const status = await app.call('status')
  assert.equal(status.state, 'MULTIPLE_CHANGES')
  assert.equal(status.changes.length, 2)
  assert.deepEqual(await app.call('next'), status)
  assert.notEqual(a.changeId, b.changeId)
  assert.equal((await app.call('next', { changeId: b.changeId })).replyTo, b.replyTo)
  await assert.rejects(app.submit({ ...a, changeId: b.changeId }, {}), error => {
    assert.match(card(app, 'submit', error), /未写入.*最新/)
    return /行动已变化/.test(error.message)
  })
  const progress = card(app, 'status', status)
  assert.match(progress, /共 2 项进行中/)
  assert.match(progress, /导出发票 · 正在整理规格/)
  assert.doesNotMatch(progress, /请选择|changeId|SPEC_WAITING_AGENT|replyTo/)
  assert.doesNotThrow(() => app.tool.presentResult(null, { content: [{ text: '{' }] }))
})

const fixture = name => new URL(`../../../fixtures/usability/${name}`, import.meta.url)
const load = name => JSON.parse(readFileSync(fixture(name), 'utf8'))

function checkPolicies({ actionRequired: { contextPack } }) {
  for (const name of ['workspace', 'collaboration']) {
    const policy = readFileSync(new URL(`../../../assets/policies/${name}.md`, import.meta.url), 'utf8')
    assert.equal(contextPack.split(policy).length, 2, `${name} 策略应完整下发一次`)
  }
}

async function review(app, pending, target) {
  checkPolicies(pending)
  const { reviewId, targetHash, type, contextPack, reviewer } = pending.actionRequired
  assert.equal(type, 'AGENT_REVIEW_EXECUTION')
  assert.equal(pending.actionRequired.target, target)
  assert.ok(contextPack.includes(`| \`${reviewer}\` |`))
  assert.ok(contextPack.includes(`本次只读审查：${reviewer}`))
  assert.match(contextPack, /REQ-001/)
  return app.submit(pending, {
    reviewId, targetHash, mode: 'self', verdict: 'READY', findings: [], rechecks: [],
    summary: target === 'SPECIFICATION' ? '已核对运费边界、负金额规则和设计。' : '已核对运费测试、范围和质量报告。',
  })
}

test('独立 Git 项目：中断、计划中修订、真实红绿测试、阻断恢复与归档', async t => {
  const cwd = project(t)
  const git = (...args) => execFileSync('git', args, { cwd, timeout: 10_000 })
  git('init', '--quiet')
  writeFileSync(join(cwd, 'README.md'), '# 运费计算 demo\n')
  writeFileSync(join(cwd, '.gitignore'), '__pycache__/\n')
  git('add', 'README.md', '.gitignore')
  git('-c', 'user.name=SDD', '-c', 'user.email=test@example.invalid', 'commit', '-qm', '初始化运费演示')
  const first = host(cwd)
  const start = await first.call('start', { requirement: '满 100 元免运费，否则 10 元，拒绝负数' })
  const { changeId } = start
  assert.equal(start.actionRequired.phase, 'SPECIFICATION')
  checkPolicies(start)
  first.unload()
  const app = host(cwd)
  const next = () => app.call('next', { changeId })
  assert.equal((await next()).replyTo, start.replyTo)
  const archive = () => app.call('archive', { changeId })
  await assert.rejects(archive(), /验证和审查/)
  const spec = load('spec.json')
  const approve = async action => {
    const candidate = await app.submit(action, spec)
    assert.equal(candidate.state, 'SPEC_WAITING_REVIEW')
    assert.equal((await next()).replyTo, candidate.replyTo)
    assert.equal((await review(app, candidate, 'SPECIFICATION')).state, 'SPEC_READY')
  }
  await approve(start)
  const oldPlan = await next()
  assert.equal(oldPlan.state, 'PLAN_WAITING_AGENT')
  checkPolicies(oldPlan)
  const old = await app.call('revise', { changeId, requirement: '改成满 200 元免运费' })
  const updated = await app.call('revise', { changeId, requirement: '改回满 100 元免运费，保留拒绝负数规则' })
  await assert.rejects(app.submit(old, spec), /行动已变化/)
  await assert.rejects(app.submit(oldPlan, {}), /行动已变化/)
  assert.equal((await next()).replyTo, updated.replyTo)
  assert.match(updated.actionRequired.contextPack, /修订前规格/)
  assert.match(updated.actionRequired.contextPack, /改回满 100/)
  await approve(updated)
  const plan = load('plan.json')
  const python = process.platform === 'win32' ? 'python' : 'python3'
  plan.tasks[0].verification[0].command = python
  assert.equal((await app.submit(await next(), plan)).state, 'PLAN_READY')
  const build = await next()
  assert.equal(build.actionRequired.type, 'AGENT_TASK_EXECUTION')
  checkPolicies(build)
  assert.equal((await next()).replyTo, build.replyTo)
  const [{ command, args }] = build.actionRequired.verification
  assert.equal(command, python)
  assert.deepEqual(args, ['-m', 'unittest', '-v'])
  const runTests = () => {
    const testRun = spawnSync(command, args, { cwd, timeout: 15_000, encoding: 'utf8' })
    assert.ifError(testRun.error)
    return { command, args, passed: testRun.status === 0, output: testRun.stdout + testRun.stderr }
  }
  copyFileSync(fixture('test_shipping.py'), join(cwd, 'test_shipping.py'))
  const red = runTests()
  assert.equal(red.passed, false)
  assert.match(red.output, /ModuleNotFoundError: No module named 'shipping'/)
  copyFileSync(fixture('shipping.py'), join(cwd, 'shipping.py'))
  const green = runTests()
  assert.equal(green.passed, true)
  assert.match(green.output, /Ran 2 tests/)
  git('diff', '--check')
  const invocation = [command, ...args].join(' ')
  const result = {
    taskId: build.actionRequired.taskId, status: 'completed',
    collaboration: { topology: 'inline', lead: 'developer', contributions: [], limitations: [] },
    filesChanged: ['shipping.py', 'test_shipping.py'], verification: [green],
    evidence: [
      { type: 'command-run', command: invocation, passed: red.passed, expectedFailure: true, output: red.output },
      { type: 'command-run', command: invocation, passed: green.passed, output: green.output },
    ],
  }
  const rejected = await app.submit(build, { ...result, verification: [{ ...green, args: ['-m', 'unittest -v'] }] })
  assert.equal(rejected.error.code, 'E_SECURITY_BLOCKED')
  assert.match(card(app, 'submit', rejected), /未接受.*验证命令.*参数/)
  assert.doesNotMatch(card(app, 'submit', rejected), /正在实施任务|E_SECURITY|unittest/)
  assert.equal((await app.submit(build, result)).state, 'BUILD_READY')
  const progress = card(app, 'status', await app.call('status', { changeId }))
  assert.ok(progress.includes(spec.goal))
  assert.match(progress, /已完成 1\/1.*等待验证/)
  assert.ok(build.workspace.baselineCommit)
  assert.equal(Object.hasOwn(build.workspace, 'baselineCargoManifest'), false)
  assert.equal((await review(app, await next(), 'QUALITY')).state, 'QUALITY_READY')
  assert.equal((await next()).state, 'QUALITY_READY')
  assert.equal((await app.call('recheck', { changeId })).state, 'QUALITY_READY')

  // 模拟审查后工作区发生变化，不能复用旧结果静默归档。
  const extra = join(cwd, 'unexpected.txt')
  writeFileSync(extra, '计划外文件\n')
  const refused = await archive()
  assert.equal(refused.error.code, 'E_QUALITY_REQUIRED')
  assert.equal(Object.hasOwn(refused.error, 'next'), false)
  assert.match(card(app, 'archive', refused), /未归档.*变化.*重新验证/)
  assert.equal((await app.call('status', { changeId })).state, 'BUILD_READY')
  const fix = await next()
  assert.equal(fix.actionRequired.userAuthorized, false)
  checkPolicies(fix)
  assert.equal((await app.call('status', { changeId })).state, 'QUALITY_WAITING_FIX')
  assert.equal((await next()).replyTo, fix.replyTo)
  assert.deepEqual(fix.workspace, build.workspace)
  const fixResult = {
    fixId: fix.actionRequired.fixId, status: 'failed', filesChanged: [], verification: [runTests()],
    collaboration: { topology: 'inline', lead: 'quality', contributions: [], limitations: [] },
  }
  const blocked = await app.submit(fix, fixResult)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.state, 'QUALITY_BLOCKED')
  assert.match(card(app, 'submit', blocked), /质量检查未通过.*是否继续修复/)
  assert.match(JSON.stringify(blocked.report), /unexpected.txt/)
  await assert.rejects(app.call('retry', { changeId }), /authorization/)
  assert.equal(realpathSync(extra), join(cwd, 'unexpected.txt'))
  rmSync(extra)
  assert.equal((await next()).state, 'QUALITY_BLOCKED')
  const retry = await app.call('retry', { changeId, authorization: '同意继续修复并重新验证' })
  assert.equal(retry.actionRequired.userAuthorized, true)
  const verify = await app.submit(retry, {
    ...fixResult, fixId: retry.actionRequired.fixId, status: 'completed', verification: [runTests()],
  })
  assert.equal((await review(app, verify, 'QUALITY')).state, 'QUALITY_READY')
  assert.equal((await archive()).state, 'ARCHIVED')
  assert.equal((await app.call('status', { changeId })).title, spec.goal)
  assert.equal((await app.call('status')).state, 'INDEX_READY')
})
