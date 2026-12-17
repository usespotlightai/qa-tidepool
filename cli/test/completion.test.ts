import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { main } from '../src/main.js';
import { commands, type Command } from '../src/commands.js';
import { completionCommand } from '../src/commands/completion.js';
import { incidentSubcommands } from '../src/commands/incidents-subcommands.js';

const fake = (name: string, subcommands?: string[], summary = `the ${name} command`): Command => ({
  name,
  summary,
  usage: `tidepool ${name}`,
  ...(subcommands === undefined ? {} : { subcommands }),
  run: async () => 0,
});

const fakeRegistry = [fake('alpha', ['one', 'two']), fake('beta', undefined, "beta's summary"), fake('gamma-x', ['three']), completionCommand];

async function run(argv: string[], registry: Command[] = fakeRegistry, env: Record<string, string | undefined> = {}) {
  let out = '';
  let err = '';
  let fetches = 0;
  const code = await main(argv, env, {
    commands: registry,
    out: (s) => (out += s),
    err: (s) => (err += s),
    fetch: async () => {
      fetches++;
      return new Response('{}');
    },
  });
  return { code, out, err, fetches };
}

function hasBash(): boolean {
  try {
    execFileSync('bash', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Runs the bash script's completion function for the given words; the last word is the one being completed. */
function bashComplete(script: string, words: string[]): string[] {
  const quoted = words.map((w) => `'${w}'`).join(' ');
  const program = `${script}\nCOMP_WORDS=(${quoted}); COMP_CWORD=${words.length - 1}; _tidepool; printf '%s\\n' "\${COMPREPLY[@]}"`;
  return execFileSync('bash', ['-c', program], { encoding: 'utf8' }).split('\n').filter((l) => l !== '');
}

describe('tidepool completion', () => {
  it.each(['bash', 'zsh'])('%s prints every command and subcommand, with no URL and no request', async (shell) => {
    const r = await run(['completion', shell]);
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
    expect(r.fetches).toBe(0);
    for (const word of ['alpha', 'beta', 'gamma-x', 'completion', 'one two', 'three', 'bash zsh']) expect(r.out).toContain(word);
  });

  it('bash registers a completion function for tidepool', async () => {
    const r = await run(['completion', 'bash']);
    expect(r.out).toContain('complete -F _tidepool tidepool\n');
  });

  it('zsh is a compdef file that describes commands with their summaries, quoting apostrophes', async () => {
    const r = await run(['completion', 'zsh']);
    expect(r.out.startsWith('#compdef tidepool\n')).toBe(true);
    expect(r.out).toContain("'alpha:the alpha command'");
    expect(r.out).toContain(`'beta:beta'\\''s summary'`);
    expect(r.out).toContain('compdef _tidepool tidepool');
  });

  it('accepts global options around the shell', async () => {
    const r = await run(['--url', 'http://a', 'completion', '--tz', 'UTC', 'bash']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('complete -F _tidepool tidepool');
  });

  it.each([
    [['completion'], 'error: usage: tidepool completion <bash|zsh>\n'],
    [['completion', 'fish'], 'error: unsupported shell "fish"; use bash or zsh\nusage: tidepool completion <bash|zsh>\n'],
    [['completion', 'bash', 'zsh'], 'error: usage: tidepool completion <bash|zsh>\n'],
  ])('%j exits 2 with a usage error and prints nothing', async (argv, stderr) => {
    const r = await run(argv);
    expect(r.code).toBe(2);
    expect(r.err).toBe(stderr);
    expect(r.out).toBe('');
  });

  it('rejects an unknown option with exit 2', async () => {
    const r = await run(['completion', 'bash', '--json']);
    expect(r.code).toBe(2);
    expect(r.err).toMatch(/^error: .*--json/);
    expect(r.err).toContain('usage: tidepool completion <bash|zsh>');
    expect(r.out).toBe('');
  });

  it('refuses a command name it cannot put in a script', async () => {
    const r = await run(['completion', 'bash'], [fake('bad name'), completionCommand]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('cannot complete command name "bad name"');
    expect(r.out).toBe('');
  });

  describe('with the real registry', () => {
    it.each(['bash', 'zsh'])('%s includes every command and its subcommands', async (shell) => {
      const r = await run(['completion', shell], commands);
      expect(r.code).toBe(0);
      for (const c of commands) {
        expect(r.out).toContain(c.name);
        if (c.subcommands !== undefined) expect(r.out).toContain(c.subcommands.join(' '));
      }
    });

    it('takes incidents subcommands from incidentSubcommands', () => {
      expect(commands.find((c) => c.name === 'incidents')?.subcommands).toEqual(incidentSubcommands.map((s) => s.name));
    });

    it('lists the subcommands each command dispatches on', () => {
      const subs = Object.fromEntries(commands.filter((c) => c.subcommands !== undefined).map((c) => [c.name, c.subcommands]));
      expect(subs).toEqual({
        incidents: incidentSubcommands.map((s) => s.name),
        oncall: ['next', 'set'],
        postmortem: ['create', 'list'],
        maintenance: ['list', 'create', 'edit', 'cancel', 'overlaps'],
        webhooks: ['list', 'create', 'update', 'pause', 'resume', 'delete', 'deliveries', 'redeliver', 'ping'],
        channels: ['list', 'add', 'remove', 'rename'],
        export: ['incidents'],
        services: ['list', 'create', 'archive', 'unarchive', 'show', 'update'],
        'action-items': ['done', 'reopen'],
        completion: ['bash', 'zsh'],
      });
    });
  });

  describe.runIf(hasBash())('bash script', () => {
    it('is valid bash', async () => {
      const r = await run(['completion', 'bash'], commands);
      expect(() => execFileSync('bash', ['-n'], { input: r.out })).not.toThrow();
    });

    it('completes commands, then subcommands, skipping global options and their values', async () => {
      const { out: script } = await run(['completion', 'bash']);
      expect(bashComplete(script, ['tidepool', ''])).toEqual(['alpha', 'beta', 'gamma-x', 'completion']);
      expect(bashComplete(script, ['tidepool', 'g'])).toEqual(['gamma-x']);
      expect(bashComplete(script, ['tidepool', 'alpha', ''])).toEqual(['one', 'two']);
      expect(bashComplete(script, ['tidepool', '--url', 'http://a', '--tz', 'UTC', 'alpha', 't'])).toEqual(['two']);
      // bash splits --timeout=5s into --timeout, =, 5s.
      expect(bashComplete(script, ['tidepool', '--timeout', '=', '5s', '-h', 'completion', ''])).toEqual(['bash', 'zsh']);
      expect(bashComplete(script, ['tidepool', '--url', ''])).toEqual([]);
      expect(bashComplete(script, ['tidepool', 'beta', ''])).toEqual([]);
      expect(bashComplete(script, ['tidepool', 'alpha', 'one', ''])).toEqual([]);
    });
  });
});
