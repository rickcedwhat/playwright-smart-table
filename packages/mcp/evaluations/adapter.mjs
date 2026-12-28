import { spawn } from 'node:child_process';

// A provider can inherit the adapter's pipes and outlive its parent. On failure
// settle immediately, even when the OS cannot terminate every descendant.
export async function runAdapter(command, args, cwd, context, remaining) {
  if (remaining <= 0) throw new Error('Adapter deadline exceeded');
  const input = JSON.stringify(context);
  return new Promise((resolve, reject) => {
    const windows = process.platform === 'win32';
    const child = spawn(command, args, { cwd, detached: !windows, stdio: 'pipe' });
    let done = false, bytes = 0, stderr = '';
    const chunks = [];
    const timer = setTimeout(() => fail(new Error('Adapter deadline exceeded')), remaining);
    function fail(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(error);
      for (const stream of child.stdio) stream.destroy();
      if (!child.pid) return;
      if (windows) {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore', windowsHide: true, timeout: 2000,
        });
        killer.on('error', () => child.kill());
        killer.once('exit', code => { if (code !== 0) child.kill(); });
        killer.unref();
      } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already exited */ }
      }
    }
    child.on('error', fail);
    child.stdout.on('error', fail);
    child.stderr.on('error', fail);
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 65536) return fail(new Error('Adapter output exceeded 65536 bytes'));
      chunks.push(chunk);
    });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    child.once('close', code => {
      if (done) return;
      if (code !== 0) return fail(new Error('Adapter failed (' + code + '): ' + stderr));
      try {
        const result = JSON.parse(Buffer.concat(chunks).toString());
        done = true;
        clearTimeout(timer);
        resolve(result);
      } catch (error) { fail(error); }
    });
    child.stdin.on('error', fail);
    child.stdin.end(input);
  });
}
