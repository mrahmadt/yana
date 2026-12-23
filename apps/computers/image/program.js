// program.js COMMAND ARG...: runs a plugin's program, which speaks over its stdin and stdout, as the other end of a link
// from outside the computer. When the program ends, a last line says so: {"yana":"ended","code":…,"said":"…"}, with the
// end of what it wrote to stderr. When the link closes, the program and all it started are ended.
const { spawn } = require('node:child_process');
const [command, ...args] = process.argv.slice(2);
const child = spawn(command, args, { stdio: 'pipe', detached: true });
const end = (signal) => {
  try {
    process.kill(-child.pid, signal);
  } catch {}
};
let said = '';
child.stderr.setEncoding('utf8');
child.stderr.on('data', (text) => {
  said = (said + text).slice(-4000);
});
child.stdin.on('error', () => {});
process.stdout.on('error', () => {});
process.stdin.pipe(child.stdin);
child.stdout.pipe(process.stdout, { end: false });
// A program should end by itself when its stdin closes.
process.stdin.on('end', () => {
  setTimeout(() => end('SIGTERM'), 2000);
  setTimeout(() => end('SIGKILL'), 5000);
});
const ended = (code) => {
  end('SIGKILL');
  process.stdout.write(`\n${JSON.stringify({ yana: 'ended', code, said })}\n`, () => process.exit(0));
};
child.on('error', (error) => {
  said = String(error);
  ended(1);
});
// Its last output may still be on the way; a program it left behind could hold that open for ever.
child.on('exit', (code) => {
  const late = setTimeout(() => ended(code ?? 1), 1000);
  child.on('close', () => {
    clearTimeout(late);
    ended(code ?? 1);
  });
});
