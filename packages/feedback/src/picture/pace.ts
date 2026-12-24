/** Work in short steps, so that the page stays responsive, and stop as soon as it is cancelled. */
export class Pace {
  private last = performance.now();
  private readonly signal: AbortSignal | undefined;
  private readonly step: number;

  constructor(signal?: AbortSignal, step = 10) {
    this.signal = signal;
    this.step = step;
  }

  /** Is it time to let the page do something? */
  due(): boolean {
    return performance.now() - this.last > this.step;
  }

  async rest(): Promise<void> {
    await nextTask();
    this.signal?.throwIfAborted();
    this.last = performance.now();
  }
}

export const nextTask = (): Promise<void> =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });

export const later = (time: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, time));
