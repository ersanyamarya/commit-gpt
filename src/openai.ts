import * as vscode from 'vscode'

export const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
const SECRET_KEY = 'commit-gpt.openaiApiKey'

export interface OpenAISettings {
  baseUrl: string
  model: string
  apiKey: string | undefined
}

export class OpenAIError extends Error {}

let secrets: vscode.SecretStorage | undefined

export function initSecrets(storage: vscode.SecretStorage) {
  secrets = storage
}

export async function getOpenAIApiKey() {
  return (await secrets?.get(SECRET_KEY)) || undefined
}

export async function setOpenAIApiKey() {
  const value = await vscode.window.showInputBox({
    title: 'Commit GPT: OpenAI API Key',
    prompt: 'Stored in VS Code Secret Storage. Leave empty and press Enter to remove the saved key.',
    password: true,
    ignoreFocusOut: true,
  })
  if (value === undefined) {
    return
  }
  if (value.trim()) {
    await secrets?.store(SECRET_KEY, value.trim())
    vscode.window.setStatusBarMessage('Commit GPT: OpenAI API key saved', 4000)
  } else {
    await secrets?.delete(SECRET_KEY)
    vscode.window.setStatusBarMessage('Commit GPT: OpenAI API key removed', 4000)
  }
}

export function readOpenAISettings(config: vscode.WorkspaceConfiguration) {
  return {
    baseUrl: (config.get<string>('commit-gpt.openai.baseUrl') || DEFAULT_OPENAI_BASE_URL).trim().replace(/\/+$/, ''),
    model: (config.get<string>('commit-gpt.openai.model') || '').trim(),
    maxInputTokens: config.get<number>('commit-gpt.openai.maxInputTokens') || 100_000,
  }
}

// The official endpoint always needs a key; self-hosted OpenAI-compatible servers (Ollama, LM Studio) often don't.
export function requiresApiKey(baseUrl: string) {
  try {
    return new URL(baseUrl).hostname === 'api.openai.com'
  } catch {
    return true
  }
}

// OpenAI exposes no token counter here, so use the usual ~4 characters per token estimate.
export const estimateTokens = (text: string) => Math.ceil(text.length / 4)

async function describeFailure(response: Response) {
  const body = await response.text().catch(() => '')
  let detail = body.slice(0, 300)
  try {
    detail = JSON.parse(body)?.error?.message ?? detail
  } catch {
    // not JSON: keep the raw text
  }
  return `OpenAI request failed (${response.status} ${response.statusText})${detail ? `: ${detail}` : ''}`
}

// Streams the assistant's reply from an OpenAI-compatible /chat/completions endpoint.
export async function* streamOpenAIChat(
  settings: OpenAISettings,
  prompt: string,
  token: vscode.CancellationToken
): AsyncGenerator<string> {
  const controller = new AbortController()
  const subscription = token.onCancellationRequested(() => controller.abort())
  try {
    if (token.isCancellationRequested) {
      controller.abort()
    }
    /* eslint-disable @typescript-eslint/naming-convention -- HTTP header names */
    const response = await fetch(`${settings.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: settings.model,
        stream: true,
        messages: [{ role: 'user', content: prompt }],
      }),
      signal: controller.signal,
    })
    /* eslint-enable @typescript-eslint/naming-convention */
    if (!response.ok) {
      throw new OpenAIError(await describeFailure(response))
    }
    if (!response.body) {
      throw new OpenAIError('OpenAI response had no body.')
    }

    const decoder = new TextDecoder()
    let buffer = ''
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const text = parseSseLine(line)
        if (text === null) {
          return
        }
        if (text) {
          yield text
        }
      }
    }
    const tail = parseSseLine(buffer)
    if (tail) {
      yield tail
    }
  } finally {
    subscription.dispose()
  }
}

// Returns the text delta, '' for lines to skip, or null on the end-of-stream marker.
export function parseSseLine(line: string): string | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('data:')) {
    return ''
  }
  const data = trimmed.slice(5).trim()
  if (data === '[DONE]') {
    return null
  }
  try {
    return JSON.parse(data)?.choices?.[0]?.delta?.content ?? ''
  } catch {
    return ''
  }
}
