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
