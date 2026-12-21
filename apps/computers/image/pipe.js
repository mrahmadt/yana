// yana-pipe PORT: pipes stdin and stdout to a TCP port on 127.0.0.1 inside the computer (the screen's tunnel).
const net = require('node:net');
const socket = net.connect(Number(process.argv[2]), '127.0.0.1');
process.stdin.pipe(socket);
socket.pipe(process.stdout);
socket.on('error', (error) => {
  process.stderr.write(String(error));
  process.exit(1);
});
socket.on('close', () => process.exit(0));
process.stdin.on('end', () => socket.end());
