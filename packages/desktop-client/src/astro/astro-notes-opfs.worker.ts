import { OpfsWorker } from '@effect/sql-sqlite-wasm';
import { Effect } from 'effect';

self.onmessage = ({ ports }: MessageEvent) => {
  const [port] = ports;
  if (!port) return;
  port.start();
  void Effect.runPromise(
    OpfsWorker.run({ port, dbName: 'actual-hosted-notes-v1.sqlite' }),
  ).then(
    () => self.postMessage('closed'),
    () => self.postMessage('failed'),
  );
};
