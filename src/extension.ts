import * as vscode from 'vscode'
import { cancelGeneration, generateCommit } from './generateCommit'
import { initSecrets, setOpenAIApiKey } from './openai'
import { selectModel } from './selectModel'

export function activate(context: vscode.ExtensionContext) {
  console.info('Congratulations, your extension "commit-gpt" is now active!')

  let disposableGenerateCommit = vscode.commands.registerCommand('commit-gpt.generateCommit', generateCommit)
  let disposableSelectModel = vscode.commands.registerCommand('commit-gpt.selectModel', selectModel)

  let disposableRegenerateCommit = vscode.commands.registerCommand(
    'commit-gpt.regenerateCommit',
    async (sourceControl?: { rootUri?: vscode.Uri }) => {
      const hint = await vscode.window.showInputBox({
        title: 'Commit GPT: Regenerate with Hint',
        prompt: 'Tell Commit GPT what to change (press Enter with no text to just regenerate)',
        placeHolder: 'e.g. make it shorter, mention ABC-123, focus on the API change',
        ignoreFocusOut: true,
      })
      if (hint === undefined) {
        return
      }
      return generateCommit(sourceControl, { hint })
    }
  )

  let disposableCancel = vscode.commands.registerCommand('commit-gpt.cancelGeneration', cancelGeneration)

  initSecrets(context.secrets)
  context.subscriptions.push(vscode.commands.registerCommand('commit-gpt.setOpenAIApiKey', setOpenAIApiKey))

  context.subscriptions.push(disposableCancel)
  context.subscriptions.push(disposableGenerateCommit)
  context.subscriptions.push(disposableRegenerateCommit)
  context.subscriptions.push(disposableSelectModel)
}

export function deactivate() {
  console.log('----------------> deactivate <----------------')
}
