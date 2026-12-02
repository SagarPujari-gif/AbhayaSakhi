import { spawn } from 'child_process';

const isWindows = process.platform === 'win32';
const npmCmd = isWindows ? 'npm.cmd' : 'npm';

const procs = [
  spawn(npmCmd, ['run', 'dev:backend'], { stdio: 'inherit', shell: isWindows }),
  spawn(npmCmd, ['run', 'dev:frontend'], { stdio: 'inherit', shell: isWindows }),
];

const shutdown = () => {
  for (const child of procs) {
    if (!child.killed) {
      child.kill();
    }
  }
  process.exit(0);
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

procs.forEach((child, idx) => {
  child.on('exit', (code) => {
    if (code && code !== 0) {
      console.error(`[dev:all] Process #${idx + 1} exited with code ${code}`);
    }
  });
});
