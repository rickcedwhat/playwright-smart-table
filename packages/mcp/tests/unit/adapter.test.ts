import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runAdapter } from '../../evaluations/adapter.mjs';

const run = (source: string, timeout = 3000) =>
    runAdapter(process.execPath, ['-e', source], process.cwd(), {}, timeout);

it('enforces the deadline even if a provider inherits the output pipes', async () => {
    await expect(run(`
        const provider = require('node:child_process').spawn(process.execPath,
            ['-e', 'setTimeout(() => {}, 6000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
        provider.unref();
        process.stdin.resume();
    `, 500)).rejects.toThrow('deadline exceeded');
}, 3000);

it('rejects oversized output in bytes without waiting for exit', async () => {
    await expect(run("process.stdout.write('é'.repeat(33000)); setTimeout(() => {}, 6000)"))
        .rejects.toThrow('65536 bytes');
});

it.skipIf(process.platform === 'win32')('interrupting the runner terminates a provider in the adapter group', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'adapter-interrupt-'));
    const provider = "require('node:fs').writeFileSync('ready', String(process.pid)); setTimeout(() => {}, 10000)";
    const adapter = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(provider)}]);`;
    const moduleUrl = new URL('../../evaluations/adapter.mjs', import.meta.url).href;
    const runner = spawn(process.execPath, ['--input-type=module', '-e', `
        import { runAdapter } from '${moduleUrl}';
        await runAdapter(process.execPath, ['-e', ${JSON.stringify(adapter)}], process.cwd(), {}, 15000);
    `], { cwd, stdio: 'ignore' });
    const exited = once(runner, 'exit');
    try {
        const ready = join(cwd, 'ready');
        await expect.poll(() => readFile(ready, 'utf8').catch(() => ''), { timeout: 3000 }).toMatch(/^\d+$/);
        const pid = Number(await readFile(ready, 'utf8'));
        runner.kill('SIGINT');
        await exited;
        await expect.poll(() => {
            try { process.kill(pid, 0); return 'running'; }
            catch (error) { return (error as NodeJS.ErrnoException).code; }
        }, { timeout: 2000 }).toBe('ESRCH');
    } finally {
        runner.kill('SIGKILL');
        await rm(cwd, { recursive: true, force: true });
    }
}, 8000);
