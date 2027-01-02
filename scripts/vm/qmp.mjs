import net from 'node:net';

// Send one QMP command to a running QEMU instance over its monitor socket and
// resolve with the reply. The QEMU greeting is read first, then capabilities
// are negotiated, then the command runs.
export function qmpCommand(sockPath, execute, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(sockPath);
    let buffer = '';
    let capsSent = false;
    const timer = setTimeout(() => {
      socket.destroy();
      reject(
        new Error(
          `QMP command "${execute}" timed out on ${sockPath} (no reply to the capability handshake).`
        )
      );
    }, timeoutMs);

    const finish = (fn, value) => {
      clearTimeout(timer);
      socket.end();
      fn(value);
    };

    socket.on('data', chunk => {
      buffer += chunk.toString();
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (!line.trim()) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        // QEMU's greeting is {"QMP": {...}} — the key is the literal string
        // "QMP", not a "greeting" field.
        if (message.QMP && !capsSent) {
          capsSent = true;
          socket.write(
            `${JSON.stringify({ execute: 'qmp_capabilities', id: 1 })}\n`
          );
          continue;
        }
        if (message.id === 1) {
          socket.write(`${JSON.stringify({ execute, id: 2 })}\n`);
          continue;
        }
        if (message.id === 2) {
          finish(resolve, message);
          return;
        }
      }
    });

    socket.on('error', err => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
