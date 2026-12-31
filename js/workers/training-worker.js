import { registerCustomModels } from '../ai/ai-manager.js';
import { createTrainerSession } from '../ai/trainer.js';

let session = null;
let paused = false;
let stopped = false;
let running = false;

function scheduleNext() {
  if (!session || paused || stopped) {
    running = false;
    return;
  }
  setTimeout(() => {
    if (!session || paused || stopped) {
      running = false;
      return;
    }
    try {
      const snap = session.step();
      if (snap.done) {
        running = false;
        self.postMessage({ type: 'COMPLETED', payload: snap });
        return;
      }
      self.postMessage({ type: 'PROGRESS', payload: snap });
      if (paused) {
        running = false;
        self.postMessage({ type: 'PAUSED', payload: snap });
        return;
      }
      if (stopped) {
        running = false;
        self.postMessage({ type: 'STOPPED', payload: snap });
        return;
      }
      scheduleNext();
    } catch (err) {
      running = false;
      self.postMessage({
        type: 'ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, 0);
}

self.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'START' || msg.type === 'RESUME_CHECKPOINT') {
    try {
      registerCustomModels(msg.customModels ?? []);
      session = createTrainerSession(
        msg.config ?? {},
        msg.type === 'RESUME_CHECKPOINT' ? msg.checkpoint ?? null : null
      );
      paused = false;
      stopped = false;
      running = true;
      scheduleNext();
    } catch (err) {
      self.postMessage({
        type: 'ERROR',
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === 'PAUSE') {
    paused = true;
    if (!running && session) {
      self.postMessage({ type: 'PAUSED', payload: session.getSnapshot() });
    }
    return;
  }

  if (msg.type === 'RESUME') {
    if (!session || session.isDone()) return;
    paused = false;
    stopped = false;
    if (!running) {
      running = true;
      scheduleNext();
    }
    return;
  }

  if (msg.type === 'STOP') {
    stopped = true;
    paused = false;
    if (!running && session) {
      self.postMessage({ type: 'STOPPED', payload: session.getSnapshot() });
    }
  }
});
