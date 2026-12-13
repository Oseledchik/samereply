// Bound work before invoking an adapter, not inside its network client.
export function translationQueue() {
  const drafts = [], incoming = [], running = new Set();
  let closed = false;
  function pump() {
    while (!closed && (drafts.length || incoming.length)) {
      const next = drafts[0] ?? incoming[0];
      if (running.size >= next.limit) return;
      (drafts.length ? drafts : incoming).shift();
      next.signal.removeEventListener('abort',next.cancel);
      running.add(next);
      void execute(next);
    }
  }
  async function execute(job) {
    try {
      job.signal.throwIfAborted();
      const result = await job.run(job.signal);
      job.signal.throwIfAborted();
      job.resolve(result);
    } catch (error) { job.reject(error); }
    finally { running.delete(job); pump(); }
  }
  return {
    run(run,{ signal:parent, interactive=false, limit=2 } = {}) {
      const controller = new AbortController();
      const signal = parent ? AbortSignal.any([parent,controller.signal]) : controller.signal;
      if (closed) controller.abort();
      if (signal.aborted) return Promise.reject(signal.reason);
      const queue = interactive ? drafts : incoming;
      const job = { ...Promise.withResolvers(), run, signal, controller, limit };
      job.cancel = () => {
        queue.splice(queue.indexOf(job),1);
        job.reject(signal.reason);
      };
      signal.addEventListener('abort',job.cancel,{once:true});
      queue.push(job);
      pump();
      return job.promise;
    },
    cancel(reason,shutdown=false) {
      closed ||= shutdown;
      for (const job of [...drafts,...incoming,...running]) job.controller.abort(reason);
    },
  };
}
