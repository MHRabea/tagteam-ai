import { parentPort } from 'node:worker_threads';
import { prepareEnv, refresh } from './dashboard.js';

prepareEnv();
parentPort.on('message', () => {
  try {
    refresh((m) => parentPort.postMessage(m));
  } catch (e) {
    parentPort.postMessage({ failed: e.message });
  }
});
