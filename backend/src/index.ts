import { createWorkerApp } from './worker.js';
import type { Env } from './types.js';

const app = createWorkerApp();

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return app.fetch(request, env);
  },
  scheduled(controller: ScheduledController, env: Env): Promise<void> {
    return app.scheduled(controller, env);
  },
};
