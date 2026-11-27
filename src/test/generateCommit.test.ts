import * as assert from 'assert'
import * as sinon from 'sinon'
import * as vscode from 'vscode'
import { buildPrompt, cancelGeneration, generateCommit, isExcludedFile, stripCodeFences } from '../generateCommit'

const progressCalls: { opts: any; token: any }[] = []

const mockWindow: any = {
  showWarningMessage: sinon.fake.resolves(undefined),
  showErrorMessage: sinon.fake(),
  showInformationMessage: sinon.stub().resolves(undefined),
  withProgress: sinon.fake(async (opts: any, callback: any) => {
    const progress = { report: sinon.fake() }
    const token = { isCancellationRequested: false, onCancellationRequested: sinon.fake() }
    progressCalls.push({ opts, token })
    await callback(progress, token)
  }),
}

const defaultWorkspaceFolders = [
  {
    uri: {
      fsPath: '/fake/workspace',
    },
  },
]

const mockWorkspace: any = {
  workspaceFolders: defaultWorkspaceFolders,
  getConfiguration: sinon.fake.returns({
    get: sinon.fake.returns(undefined),
  }),
}

const inputBox = { value: '' }
const repository = { rootUri: { fsPath: '/fake/workspace' }, inputBox }

const mockExtensions: any = {
  getExtension: sinon.stub(),
}

const mockCommands: any = {
  executeCommand: sinon.stub().resolves(undefined),
}

const mockLm: any = {
  selectChatModels: sinon.stub(),
}

function mockModel(response: string, { maxInputTokens = 100_000, countTokens = async (text: string) => text.length } = {}) {
  return {
    maxInputTokens,
    countTokens: sinon.stub().callsFake(countTokens),
    sendRequest: sinon.stub().callsFake(async () => ({
      text: (async function* () {
        yield response
      })(),
    })),
  }
}

// Stubs cp.execFile so the name-only call returns `files` and the full diff call returns `diff`.
function stubGit(files: string[], diff = '', status = '') {
  const execFileStub = require('child_process').execFile as sinon.SinonStub
  execFileStub.callsFake((_cmd: string, args: string[], _opts: any, callback: any) => {
    if (args[0] === 'status') {
      return callback(null, status)
    }
    callback(null, args.includes('--name-only') ? files.map(file => `${file}\0`).join('') : diff)
  })
  return execFileStub
}

suite('generateCommit', function () {
  let sandbox: sinon.SinonSandbox

  setup(function () {
    sandbox = sinon.createSandbox()

    mockWindow.showWarningMessage.resetHistory()
    mockWindow.showErrorMessage.resetHistory()
    mockWindow.showInformationMessage.resetHistory()
    mockWindow.withProgress.resetHistory()
    progressCalls.length = 0
    mockCommands.executeCommand.resetHistory()
    mockWorkspace.workspaceFolders = defaultWorkspaceFolders
    inputBox.value = ''
    mockExtensions.getExtension.returns({
      isActive: true,
      exports: {
        getAPI: sinon.stub().returns({
          repositories: [repository],
          getRepository: sinon.stub().returns(repository),
        }),
      },
    })
    mockLm.selectChatModels.resolves([mockModel('feat(test): test commit message')])

    const languageModelChatMessage: any = {}
    languageModelChatMessage.User = (message: string) => message
    ;(vscode as any).LanguageModelChatMessage = languageModelChatMessage
    ;(vscode as any).LanguageModelError = Error

    sandbox.stub(vscode, 'window').get(() => mockWindow)
    sandbox.stub(vscode, 'workspace').get(() => mockWorkspace)
    sandbox.stub(vscode, 'extensions').get(() => mockExtensions)
    sandbox.stub(vscode, 'commands').get(() => mockCommands)
    sandbox.stub(vscode, 'lm').get(() => mockLm)

    sandbox.stub(require('child_process'), 'execFile')
  })

  teardown(function () {
    sandbox.restore()
  })

  test('should show warning when the git extension is unavailable', async function () {
    mockExtensions.getExtension.returns(undefined)

    await generateCommit()

    assert(mockWindow.showWarningMessage.calledWith('Commit GPT: no git repository found in the workspace.'))
  })

  test('should show warning when there are no git repositories', async function () {
    mockExtensions.getExtension.returns({
      isActive: true,
      exports: { getAPI: () => ({ repositories: [], getRepository: () => null }) },
    })

    await generateCommit()

    assert(mockWindow.showWarningMessage.calledWith('Commit GPT: no git repository found in the workspace.'))
  })

  test('should say so when there is nothing to commit at all', async function () {
    stubGit([])

    await generateCommit()

    assert(mockWindow.showInformationMessage.calledWith('Commit GPT: there are no changes to commit.'))
  })

  test('should only report unstaged changes and not stage or generate anything', async function () {
    const execFileStub = stubGit([], '', ' M src/app.ts\0')

    await generateCommit()

    assert(mockWindow.showInformationMessage.calledOnceWithMatch(/unstaged/))
    assert(!execFileStub.getCalls().some(call => call.args[1][0] === 'add'))
    assert(mockLm.selectChatModels.notCalled)
  })

  test('should not fall back to Copilot when the OpenAI provider is missing its key', async function () {
    stubGit(['src/app.ts'], '+added line')
    mockWorkspace.getConfiguration = sinon.fake.returns({
      get: (key: string) => (key === 'commit-gpt.provider' ? 'openai' : key === 'commit-gpt.openai.model' ? 'gpt-x' : undefined),
    })

    await generateCommit()

    assert(mockWindow.showErrorMessage.calledOnceWithMatch(/OpenAI provider needs an API key/))
    assert(mockLm.selectChatModels.notCalled)
    assert.strictEqual(inputBox.value, '')
    mockWorkspace.getConfiguration = sinon.fake.returns({ get: sinon.fake.returns(undefined) })
  })

  test('should cancel an in-flight generation and restore the input box', async function () {
    stubGit(['src/app.ts'], '+added line')
    inputBox.value = 'my draft'
    let started!: () => void
    const streaming = new Promise<void>(resolve => (started = resolve))
    const model: any = mockModel('')
    model.sendRequest = sinon.stub().callsFake(async (_m: any, _o: any, token: vscode.CancellationToken) => ({
      text: (async function* () {
        yield 'feat(app): '
        started()
        await new Promise<void>(resolve => token.onCancellationRequested(() => resolve()))
        throw new Error('cancelled')
      })(),
    }))
    mockLm.selectChatModels.resolves([model])

    const run = generateCommit()
    await streaming
    cancelGeneration()
    await run

    assert.strictEqual(inputBox.value, 'my draft')
    assert(mockWindow.showErrorMessage.notCalled)
    assert(mockCommands.executeCommand.calledWith('setContext', 'commit-gpt.generating', false))
  })

  test('should show a cancellable notification whose Cancel button stops the run', async function () {
    stubGit(['src/app.ts'], '+added line')
    inputBox.value = 'my draft'
    let started!: () => void
    const streaming = new Promise<void>(resolve => (started = resolve))
    const model: any = mockModel('')
    model.sendRequest = sinon.stub().callsFake(async (_m: any, _o: any, token: vscode.CancellationToken) => ({
      text: (async function* () {
        yield 'feat(app): '
        started()
        await new Promise<void>(resolve => token.onCancellationRequested(() => resolve()))
        throw new Error('cancelled')
      })(),
    }))
    mockLm.selectChatModels.resolves([model])

    const run = generateCommit()
    await streaming

    const notification = progressCalls.find(call => call.opts.location === vscode.ProgressLocation.Notification)!
    assert.strictEqual(notification.opts.cancellable, true)
    assert(progressCalls.some(call => call.opts.location === vscode.ProgressLocation.SourceControl))
    notification.token.onCancellationRequested.firstCall.args[0]()
    await run

    assert.strictEqual(inputBox.value, 'my draft')
    assert(mockWindow.showErrorMessage.notCalled)
  })

  test('should still generate when only lockfiles or generated files are staged', async function () {
    const execFileStub = stubGit(['package-lock.json', 'assets/logo.png'], '+bump')
    const model = mockModel('chore(deps): Update lockfile')
    mockLm.selectChatModels.resolves([model])

    await generateCommit()

    const diffCall = execFileStub.getCalls().find(call => !call.args[1].includes('--name-only'))!
    assert.deepStrictEqual(diffCall.args[1], ['diff', '--cached', '--', 'package-lock.json', 'assets/logo.png'])
    assert(model.sendRequest.calledOnce)
  })

  test('should reveal the Source Control view when run from the Command Palette', async function () {
    stubGit(['src/app.ts'], '+added line')

    await generateCommit()

    assert(mockCommands.executeCommand.calledWith('workbench.view.scm'))
  })

  test('should not leave a partial message behind when the request fails', async function () {
    stubGit(['src/app.ts'], '+added line')
    inputBox.value = 'my draft'
    const model: any = mockModel('')
    model.sendRequest = sinon.stub().callsFake(async () => ({
      text: (async function* () {
        yield 'feat(app): '
        throw new Error('boom')
      })(),
    }))
    mockLm.selectChatModels.resolves([model])

    await generateCommit()

    assert.strictEqual(inputBox.value, 'my draft')
    assert(mockWindow.showErrorMessage.calledWith('Commit GPT: boom'))
  })

  test('should run git in the repository root and diff only non-excluded files', async function () {
    const execFileStub = stubGit(['src/my file.ts', 'yarn.lock'], '+added line')

    await generateCommit()

    const diffCall = execFileStub.getCalls().find(call => !call.args[1].includes('--name-only'))!
    assert.deepStrictEqual(diffCall.args[1], ['diff', '--cached', '--', 'src/my file.ts'])
    assert.strictEqual(diffCall.args[2].cwd, '/fake/workspace')
  })

  test('should write the generated message to the SCM input box without code fences', async function () {
    stubGit(['src/app.ts'], '+added line')
    mockLm.selectChatModels.resolves([mockModel('```\nfeat(app): Add line\n```')])

    await generateCommit()

    assert.strictEqual(inputBox.value, 'feat(app): Add line')
    assert(mockWindow.showErrorMessage.notCalled)
  })

  test('should truncate a diff that exceeds the model input limit', async function () {
    stubGit(['src/app.ts'], 'x'.repeat(10_000))
    const model = mockModel('feat(app): Add line', { maxInputTokens: 5_000 })
    mockLm.selectChatModels.resolves([model])

    await generateCommit()

    const sentPrompt: string = model.sendRequest.firstCall.args[0][0]
    assert(sentPrompt.length <= 5_000 * 0.9)
    assert(sentPrompt.includes('[diff truncated]'))
    assert(mockWindow.showWarningMessage.calledWithMatch(/truncated/))
  })

  test('should stream fragments into the input box', async function () {
    stubGit(['src/app.ts'], '+added line')
    const seen: string[] = []
    const streamingBox = {
      get value() {
        return seen[seen.length - 1] ?? ''
      },
      set value(v: string) {
        seen.push(v)
      },
    }
    mockExtensions.getExtension.returns({
      isActive: true,
      exports: {
        getAPI: () => ({
          repositories: [{ ...repository, inputBox: streamingBox }],
          getRepository: () => ({ ...repository, inputBox: streamingBox }),
        }),
      },
    })
    const model: any = mockModel('')
    model.sendRequest = sinon.stub().callsFake(async () => ({
      text: (async function* () {
        yield 'feat(app): '
        yield 'Add line'
      })(),
    }))
    mockLm.selectChatModels.resolves([model])

    await generateCommit()

    assert(seen.includes('feat(app):'))
    assert.strictEqual(seen[seen.length - 1], 'feat(app): Add line')
  })

  test('should include the regenerate hint in the prompt', async function () {
    stubGit(['src/app.ts'], '+added line')
    const model = mockModel('feat(app): Add line')
    mockLm.selectChatModels.resolves([model])

    await generateCommit(undefined, { hint: 'mention ABC-123' })

    assert(model.sendRequest.firstCall.args[0][0].includes('mention ABC-123'))
  })
})

suite('buildPrompt', function () {
  test('defaults to conventional commits', function () {
    assert(buildPrompt('DIFF').includes('<type>(<scope>): <subject>'))
  })

  test('supports gitmoji and plain styles', function () {
    assert(buildPrompt('DIFF', { style: 'gitmoji' }).includes('gitmoji'))
    assert(!buildPrompt('DIFF', { style: 'plain' }).includes('<type>'))
  })

  test('fills {{diff}} in a custom prompt, taking precedence over style', function () {
    const prompt = buildPrompt('a $& b', { style: 'gitmoji', customPrompt: 'Msg for:\n{{diff}}' })
    assert.strictEqual(prompt, 'Msg for:\na $& b')
  })

  test('appends the diff when a custom prompt has no placeholder', function () {
    const prompt = buildPrompt('DIFF', { customPrompt: 'Be terse.' })
    assert(prompt.startsWith('Be terse.') && prompt.includes('DIFF'))
  })
})

suite('isExcludedFile', function () {
  test('excludes lockfiles, images, and generated files', function () {
    for (const file of [
      'package-lock.json',
      'yarn.lock',
      'a/b.png',
      'x.JPG',
      '.terraform.lock.hcl',
      'gen/gql.ts',
      'schema.graphql',
    ]) {
      assert(isExcludedFile(file), file)
    }
  })

  test('keeps ordinary source files whose names merely contain excluded words', function () {
    for (const file of ['src/gqlClient.ts', 'src/clock.ts', 'src/types.ts', 'docs/svg-guide.md', 'src/png.ts']) {
      assert(!isExcludedFile(file), file)
    }
  })
})

suite('stripCodeFences', function () {
  test('removes a wrapping fence with or without a language tag', function () {
    assert.strictEqual(stripCodeFences('```\nfix: A\n```'), 'fix: A')
    assert.strictEqual(stripCodeFences('```text\nfix: A\n\nbody\n```\n'), 'fix: A\n\nbody')
  })

  test('leaves unfenced text alone apart from trimming', function () {
    assert.strictEqual(stripCodeFences('  fix: A\n'), 'fix: A')
  })
})
