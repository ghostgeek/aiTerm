import { decode, encode } from '@msgpack/msgpack';

let buffered = Buffer.alloc(0);

function send(message) {
  const payload = encode(message);
  const header = Buffer.allocUnsafe(4);
  header.writeUInt32BE(payload.byteLength, 0);
  process.stdout.write(Buffer.concat([header, Buffer.from(payload)]));
}

function handle(message) {
  if (typeof message.id !== 'number') {
    return;
  }
  if (message.method === 'init') {
    send({
      id: message.id,
      ok: true,
      result: {
        protocolVersion: 1,
        hostVersion: 'fixture',
        nodeVersion: process.version,
        nodePtyVersion: 'fixture',
        conptyVersion: null,
        platform: process.platform,
        maxSessions: message.params?.maxSessions ?? 16,
      },
    });
    return;
  }
  if (message.method === 'shutdown') {
    send({ id: message.id, ok: true, result: {} });
    setTimeout(() => process.exit(0), 10);
    return;
  }
  if (message.method === 'hang') {
    return;
  }
  send({
    id: message.id,
    ok: false,
    error: {
      code: 'UNKNOWN_METHOD',
      message: `unknown method: ${String(message.method)}`,
      retryable: false,
    },
  });
}

process.stdin.on('data', (chunk) => {
  buffered = buffered.length === 0 ? chunk : Buffer.concat([buffered, chunk]);
  while (buffered.length >= 4) {
    const length = buffered.readUInt32BE(0);
    if (buffered.length < 4 + length) {
      break;
    }
    const payload = buffered.subarray(4, 4 + length);
    buffered = buffered.subarray(4 + length);
    handle(decode(payload));
  }
});
