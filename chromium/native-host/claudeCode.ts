/**
 * Claude through the Claude Code installed on this computer, signed in by its user. Flecha only
 * starts the command as it was installed and reads its answer: it never sees the sign-in.
 *
 * What it's given is text from web pages, so it runs with no tools, no settings, no MCP servers
 * and in an empty folder: whatever a page says, there is nothing it could do.
 */
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { ClaudeAsk } from './protocol';

export const SIGNED_OUT = 'Claude Code is signed out. In Terminal, run: claude auth login';

let found: Promise<string | undefined> | undefined;

/** The command. A browser started from the Dock doesn't have the terminal's PATH, so the usual places come first, then the shell is asked. */
export function claudeCommand(): Promise<string | undefined> {
  const usual = [path.join(os.homedir(), '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
  found ??= new Promise((resolve) => {
    const here = usual.find((p) => fs.existsSync(p));
    if (here) return resolve(here);
    if (process.platform === 'win32') return resolve(undefined);
    // -i too: version managers such as nvm set themselves up in the interactive part.
    execFile(process.env.SHELL || '/bin/zsh', ['-lic', 'command -v claude'], { timeout: 8000 }, (_err, stdout) => {
      const last = String(stdout).trim().split('\n').at(-1) ?? '';
      resolve(path.isAbsolute(last) && fs.existsSync(last) ? last : undefined);
    });
  });
  return found;
}

/** A conversation as the one message the command takes. */
export function asOneMessage(messages: ClaudeAsk['messages']): string {
  const said = messages.filter((m) => m.role !== 'system');
  if (said.length === 1) return said[0].content;
  const [first, ...rest] = said;
  const last = rest.pop()!;
  return `${first.content}\n\n<conversation_so_far>\n${rest.map((m) => `${m.role === 'user' ? 'Reader' : 'You'}: ${m.content}`).join('\n\n')}\n</conversation_so_far>\n\n${last.content}`;
}

export async function* askClaudeCode(ask: ClaudeAsk, signal: AbortSignal, command?: string): AsyncGenerator<string> {
  const claude = command ?? (await claudeCommand());
  if (!claude) throw new Error('Claude Code isn’t installed on this computer.');
  signal.throwIfAborted();
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'flecha-claude-'));
  const system = ask.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const child = spawn(
    claude,
    [
      '-p', '--model', ask.model, '--effort', 'low',
      '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
      '--output-format', 'stream-json', '--include-partial-messages', '--verbose',
      '--system-prompt', system || 'Answer the reader.',
      ...(ask.schema ? ['--json-schema', JSON.stringify(ask.schema)] : []),
    ],
    // Its own folder in the PATH: installed with npm, it's a script that needs the node beside it.
    // USER is how it finds its sign-in in the keychain; without it, it says it's signed out.
    { cwd: folder, env: { ...process.env, USER: process.env.USER || os.userInfo().username, PATH: [path.dirname(claude), process.env.PATH].filter(Boolean).join(path.delimiter) }, stdio: ['pipe', 'pipe', 'ignore'], signal, killSignal: 'SIGTERM' },
  );
  const failed = new Promise<never>((_, reject) => child.on('error', reject));
  failed.catch(() => undefined);
  child.stdin.on('error', () => undefined);
  child.stdin.end(asOneMessage(ask.messages));
  let answered = false;
  try {
    for await (const line of readline.createInterface({ input: child.stdout })) {
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type === 'stream_event' && !ask.schema && event.event?.delta?.type === 'text_delta') yield event.event.delta.text;
      if (event.type !== 'result') continue;
      answered = true;
      if (event.is_error) throw new Error(/authenticat|expired|log ?in/i.test(event.result ?? '') ? SIGNED_OUT : `Claude Code: ${event.result ?? event.subtype}`);
      if (ask.schema) yield event.structured_output ? JSON.stringify(event.structured_output) : String(event.result ?? '');
    }
    signal.throwIfAborted();
    if (!answered) throw await Promise.race([failed.catch((err) => err), new Promise((r) => setTimeout(r, 50, new Error('Claude Code stopped without answering.')))]);
  } finally {
    child.kill();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
