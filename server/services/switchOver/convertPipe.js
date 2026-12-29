// SPDX-FileCopyrightText: IntraFind Software AG
// SPDX-License-Identifier: LicenseRef-iHub-Apps

/**
 * How the server and the process that reads an export talk over a pipe: one
 * message each way, a JSON head and then its files as they are. Nothing is
 * written to disk, and no side ever holds a file twice.
 *
 *   4 bytes   length of the head
 *   head      `{ head, sizes: [bytes of each file] }`
 *   files     one after the other
 *
 * @module services/switchOver/convertPipe
 */

/** Send a message; resolves when the pipe took all of it. */
export async function send(stream, head, files) {
  const text = Buffer.from(JSON.stringify({ head, sizes: files.map(({ length }) => length) }));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(text.length);
  await new Promise((resolve, reject) => {
    stream.once('error', reject);
    stream.write(length);
    stream.write(text);
    for (const bytes of files) if (bytes.length > 0) stream.write(bytes);
    stream.end(resolve);
  });
}

/** Receive a message: `{ head, files }`. Rejects when the stream ends before it is whole. */
export async function receive(stream) {
  let head = Buffer.alloc(4);
  let isLength = true;
  let message = null;
  let files = [];
  let at = 0;
  let current = 0;
  const targetOf = () => (message ? files[current] : head);
  const next = () => {
    at = 0;
    if (message) current += 1;
    else if (isLength) {
      isLength = false;
      head = Buffer.alloc(head.readUInt32BE());
    } else {
      message = JSON.parse(head.toString('utf8'));
      files = message.sizes.map(size => new Uint8Array(size));
    }
    while (message && files[current]?.length === 0) current += 1;
  };
  for await (const chunk of stream) {
    let from = 0;
    while (from < chunk.length && targetOf()) {
      const target = targetOf();
      const taken = Math.min(chunk.length - from, target.length - at);
      target.set(chunk.subarray(from, from + taken), at);
      from += taken;
      at += taken;
      if (at === target.length) next();
    }
  }
  if (!message || current < files.length) throw new Error('The message is not whole');
  return { head: message.head, files };
}
