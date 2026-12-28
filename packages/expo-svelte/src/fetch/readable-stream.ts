/**
 * Zero-dependency minimal WHATWG `ReadableStream` polyfill for Hermes (`#190`).
 *
 * Preserves `{ highWaterMark: 0 }` lazy pull-on-demand (never pre-pulling at construction or `tee()`),
 * so `Response.clone()`, `bodyUsed` (`usage.disturbed`), `AbortController` mid-stream aborts, and
 * `NativeBodySource.stream`'s async `pull()` rejections work identically to standard WHATWG Streams.
 */

export interface ReadableStreamUnderlyingSource<R = unknown> {
  start?(controller: ReadableStreamDefaultController<R>): void | PromiseLike<void>;
  pull?(controller: ReadableStreamDefaultController<R>): void | PromiseLike<void>;
  cancel?(reason?: unknown): void | PromiseLike<void>;
  type?: undefined;
}

export interface ReadableStreamQueuingStrategy<R = unknown> {
  highWaterMark?: number;
  size?(chunk: R): number;
}

export interface ReadableStreamReadResult<R = unknown> {
  value: R | undefined;
  done: boolean;
}

type StreamState = "readable" | "closed" | "errored";

interface QueueEntry<R> {
  value: R;
  size: number;
}

interface ReadRequest<R> {
  resolve(result: ReadableStreamReadResult<R>): void;
  reject(reason: unknown): void;
}

function validateNonNegativeNumber(value: unknown, label: string): number {
  const num = Number(value);
  if (Number.isNaN(num) || num < 0) {
    throw new RangeError(`${label} must be a non-negative number`);
  }
  return num;
}

function createDeferredVoid(): {
  promise: Promise<void>;
  resolve: () => void;
  reject: (reason: unknown) => void;
} {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // Prevent spurious UnhandledPromiseRejection when a consumer checks `reader.read()` without awaiting `reader.closed`.
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

class StreamInternals<R> {
  state: StreamState = "readable";
  storedError: unknown = undefined;
  started = false;
  closeRequested = false;
  pulling = false;
  pullAgain = false;
  disturbed = false;
  reader: ReadableStreamDefaultReader<R> | null = null;
  readonly queue: Array<QueueEntry<R>> = [];
  queueTotalSize = 0;
  readonly highWaterMark: number;
  readonly sizeFn: ((chunk: R) => number) | undefined;
  readonly pullFn: ((controller: ReadableStreamDefaultController<R>) => void | PromiseLike<void>) | undefined;
  readonly cancelFn: ((reason?: unknown) => void | PromiseLike<void>) | undefined;
  readonly controller: ReadableStreamDefaultController<R>;

  constructor(
    source: ReadableStreamUnderlyingSource<R>,
    strategy: ReadableStreamQueuingStrategy<R>,
    controller: ReadableStreamDefaultController<R>,
  ) {
    this.highWaterMark = strategy.highWaterMark === undefined ? 1 : validateNonNegativeNumber(strategy.highWaterMark, "highWaterMark");
    if (strategy.size !== undefined && typeof strategy.size !== "function") {
      throw new TypeError("strategy.size must be a function");
    }
    this.sizeFn = strategy.size;
    this.pullFn = typeof source.pull === "function" ? source.pull.bind(source) : undefined;
    this.cancelFn = typeof source.cancel === "function" ? source.cancel.bind(source) : undefined;
    this.controller = controller;
  }

  desiredSize(): number | null {
    if (this.state === "errored") return null;
    if (this.state === "closed") return 0;
    return this.highWaterMark - this.queueTotalSize;
  }

  canCloseOrEnqueue(): boolean {
    return !this.closeRequested && this.state === "readable";
  }

  shouldCallPull(): boolean {
    if (!this.canCloseOrEnqueue() || !this.started) return false;
    if (this.reader !== null && hasPendingReads(this.reader)) return true;
    const desired = this.desiredSize();
    return desired !== null && desired > 0;
  }

  callPullIfNeeded(): void {
    if (!this.shouldCallPull()) return;
    if (this.pulling) {
      this.pullAgain = true;
      return;
    }
    this.pulling = true;
    if (!this.pullFn) {
      this.pulling = false;
      return;
    }
    let result: void | PromiseLike<void>;
    try {
      result = this.pullFn(this.controller);
    } catch (err) {
      this.pulling = false;
      this.error(err);
      return;
    }
    Promise.resolve(result).then(
      () => {
        this.pulling = false;
        if (this.pullAgain) {
          this.pullAgain = false;
          this.callPullIfNeeded();
        }
      },
      (err) => {
        this.pulling = false;
        this.error(err);
      },
    );
  }

  enqueue(chunk: R): void {
    if (!this.canCloseOrEnqueue()) {
      throw new TypeError("ReadableStream is not in a state to enqueue chunks");
    }
    if (this.reader !== null && shiftReadRequest(this.reader, { value: chunk, done: false })) {
      this.callPullIfNeeded();
      return;
    }
    let chunkSize = 1;
    if (this.sizeFn !== undefined) {
      try {
        chunkSize = validateNonNegativeNumber(this.sizeFn(chunk), "chunk size");
      } catch (err) {
        this.error(err);
        throw err;
      }
    }
    this.queue.push({ value: chunk, size: chunkSize });
    this.queueTotalSize += chunkSize;
    this.callPullIfNeeded();
  }

  close(): void {
    if (!this.canCloseOrEnqueue()) {
      throw new TypeError("ReadableStream cannot be closed");
    }
    this.closeRequested = true;
    if (this.queue.length === 0) {
      this.finishClose();
    }
  }

  finishClose(): void {
    if (this.state !== "readable") return;
    this.state = "closed";
    if (this.reader !== null) {
      resolveAllReads(this.reader);
      resolveReaderClosed(this.reader);
    }
  }

  error(reason: unknown): void {
    if (this.state !== "readable") return;
    this.state = "errored";
    this.storedError = reason;
    this.queue.length = 0;
    this.queueTotalSize = 0;
    if (this.reader !== null) {
      rejectAllReads(this.reader, reason);
      rejectReaderClosed(this.reader, reason);
    }
  }

  cancel(reason?: unknown): Promise<void> {
    this.disturbed = true;
    if (this.state === "closed") return Promise.resolve();
    if (this.state === "errored") return Promise.reject(this.storedError);
    this.queue.length = 0;
    this.queueTotalSize = 0;
    this.closeRequested = true;
    this.finishClose();
    if (!this.cancelFn) return Promise.resolve();
    try {
      return Promise.resolve(this.cancelFn(reason)).then(() => undefined);
    } catch (err) {
      return Promise.reject(err);
    }
  }

  readFromReader(reader: ReadableStreamDefaultReader<R>): Promise<ReadableStreamReadResult<R>> {
    this.disturbed = true;
    if (this.state === "closed") {
      return Promise.resolve({ value: undefined, done: true });
    }
    if (this.state === "errored") {
      return Promise.reject(this.storedError);
    }
    if (this.queue.length > 0) {
      const entry = this.queue.shift()!;
      this.queueTotalSize = Math.max(0, this.queueTotalSize - entry.size);
      if (this.closeRequested && this.queue.length === 0) {
        this.finishClose();
      } else {
        this.callPullIfNeeded();
      }
      return Promise.resolve({ value: entry.value, done: false });
    }
    const promise = pushReadRequest(reader);
    this.callPullIfNeeded();
    return promise;
  }
}

const internalsMap = new WeakMap<object, StreamInternals<unknown>>();
const readerDataMap = new WeakMap<
  object,
  {
    stream: ReadableStream<unknown> | null;
    internals: StreamInternals<unknown> | null;
    readRequests: Array<ReadRequest<unknown>>;
    closed: ReturnType<typeof createDeferredVoid>;
    closedSettled: boolean;
  }
>();

function hasPendingReads<R>(reader: ReadableStreamDefaultReader<R>): boolean {
  const data = readerDataMap.get(reader);
  return data !== undefined && data.readRequests.length > 0;
}

function pushReadRequest<R>(reader: ReadableStreamDefaultReader<R>): Promise<ReadableStreamReadResult<R>> {
  const data = readerDataMap.get(reader)!;
  return new Promise<ReadableStreamReadResult<R>>((resolve, reject) => {
    data.readRequests.push({
      resolve: resolve as (r: ReadableStreamReadResult<unknown>) => void,
      reject,
    });
  });
}

function shiftReadRequest<R>(reader: ReadableStreamDefaultReader<R>, result: ReadableStreamReadResult<R>): boolean {
  const data = readerDataMap.get(reader);
  if (!data || data.readRequests.length === 0) return false;
  const req = data.readRequests.shift()!;
  req.resolve(result as ReadableStreamReadResult<unknown>);
  return true;
}

function resolveAllReads<R>(reader: ReadableStreamDefaultReader<R>): void {
  const data = readerDataMap.get(reader);
  if (!data) return;
  while (data.readRequests.length > 0) {
    data.readRequests.shift()!.resolve({ value: undefined, done: true });
  }
}

function rejectAllReads<R>(reader: ReadableStreamDefaultReader<R>, reason: unknown): void {
  const data = readerDataMap.get(reader);
  if (!data) return;
  while (data.readRequests.length > 0) {
    data.readRequests.shift()!.reject(reason);
  }
}

function resolveReaderClosed<R>(reader: ReadableStreamDefaultReader<R>): void {
  const data = readerDataMap.get(reader);
  if (!data || data.closedSettled) return;
  data.closedSettled = true;
  data.closed.resolve();
}

function rejectReaderClosed<R>(reader: ReadableStreamDefaultReader<R>, reason: unknown): void {
  const data = readerDataMap.get(reader);
  if (!data || data.closedSettled) return;
  data.closedSettled = true;
  data.closed.reject(reason);
}

export class ReadableStreamDefaultController<R = unknown> {
  get desiredSize(): number | null {
    const internals = internalsMap.get(this) as StreamInternals<R> | undefined;
    if (!internals) throw new TypeError("Illegal invocation");
    return internals.desiredSize();
  }

  enqueue(chunk: R): void {
    const internals = internalsMap.get(this) as StreamInternals<R> | undefined;
    if (!internals) throw new TypeError("Illegal invocation");
    internals.enqueue(chunk);
  }

  close(): void {
    const internals = internalsMap.get(this) as StreamInternals<R> | undefined;
    if (!internals) throw new TypeError("Illegal invocation");
    internals.close();
  }

  error(e?: unknown): void {
    const internals = internalsMap.get(this) as StreamInternals<R> | undefined;
    if (!internals) throw new TypeError("Illegal invocation");
    internals.error(e);
  }

  get [Symbol.toStringTag](): string {
    return "ReadableStreamDefaultController";
  }
}

export class ReadableStreamDefaultReader<R = unknown> {
  constructor(stream: ReadableStream<R>) {
    const internals = internalsMap.get(stream) as StreamInternals<R> | undefined;
    if (!internals) throw new TypeError("ReadableStreamDefaultReader requires a ReadableStream");
    if (internals.reader !== null) throw new TypeError("ReadableStream is locked");
    internals.reader = this;
    const closed = createDeferredVoid();
    let closedSettled = false;
    if (internals.state === "closed") {
      closed.resolve();
      closedSettled = true;
    } else if (internals.state === "errored") {
      closed.reject(internals.storedError);
      closedSettled = true;
    }
    readerDataMap.set(this, {
      stream: stream as ReadableStream<unknown>,
      internals: internals as StreamInternals<unknown>,
      readRequests: [],
      closed,
      closedSettled,
    });
  }

  get closed(): Promise<void> {
    const data = readerDataMap.get(this);
    if (!data) return Promise.reject(new TypeError("Illegal invocation"));
    return data.closed.promise;
  }

  read(): Promise<ReadableStreamReadResult<R>> {
    const data = readerDataMap.get(this);
    if (!data) return Promise.reject(new TypeError("Illegal invocation"));
    if (data.internals === null) {
      return Promise.reject(new TypeError("Reader is not attached to a stream"));
    }
    return (data.internals as StreamInternals<R>).readFromReader(this);
  }

  cancel(reason?: unknown): Promise<void> {
    const data = readerDataMap.get(this);
    if (!data) return Promise.reject(new TypeError("Illegal invocation"));
    if (data.internals === null) {
      return Promise.reject(new TypeError("Reader is not attached to a stream"));
    }
    return data.internals.cancel(reason);
  }

  releaseLock(): void {
    const data = readerDataMap.get(this);
    if (!data) throw new TypeError("Illegal invocation");
    if (data.internals === null) return;
    const releaseErr = new TypeError("Reader lock was released");
    rejectAllReads(this, releaseErr);
    if (data.closedSettled) {
      const nextClosed = createDeferredVoid();
      nextClosed.reject(releaseErr);
      data.closed = nextClosed;
    } else {
      data.closedSettled = true;
      data.closed.reject(releaseErr);
    }
    data.internals.reader = null;
    data.stream = null;
    data.internals = null;
  }

  get [Symbol.toStringTag](): string {
    return "ReadableStreamDefaultReader";
  }
}

export class ReadableStream<R = unknown> {
  constructor(
    underlyingSource: ReadableStreamUnderlyingSource<R> = {},
    strategy: ReadableStreamQueuingStrategy<R> = {},
  ) {
    if (underlyingSource !== null && typeof underlyingSource !== "object") {
      throw new TypeError("ReadableStream underlyingSource must be an object");
    }
    if (strategy !== null && typeof strategy !== "object") {
      throw new TypeError("ReadableStream strategy must be an object");
    }
    const source = underlyingSource ?? {};
    if (source.type !== undefined) {
      throw new RangeError(`Unsupported ReadableStream type: ${String(source.type)}`);
    }
    const controller = Object.create(ReadableStreamDefaultController.prototype) as ReadableStreamDefaultController<R>;
    const internals = new StreamInternals<R>(source, strategy ?? {}, controller);
    internalsMap.set(controller, internals as StreamInternals<unknown>);
    internalsMap.set(this, internals as StreamInternals<unknown>);

    if (typeof source.start === "function") {
      let startResult: void | PromiseLike<void>;
      try {
        startResult = source.start(controller);
      } catch (err) {
        internals.error(err);
        return;
      }
      if (startResult !== undefined && startResult !== null && typeof (startResult as PromiseLike<void>).then === "function") {
        Promise.resolve(startResult).then(
          () => {
            internals.started = true;
            internals.callPullIfNeeded();
          },
          (err) => {
            internals.error(err);
          },
        );
        return;
      }
    }
    internals.started = true;
    internals.callPullIfNeeded();
  }

  get locked(): boolean {
    const internals = internalsMap.get(this);
    if (!internals) throw new TypeError("Illegal invocation");
    return internals.reader !== null;
  }

  getReader(options?: { mode?: unknown }): ReadableStreamDefaultReader<R> {
    const internals = internalsMap.get(this) as StreamInternals<R> | undefined;
    if (!internals) throw new TypeError("Illegal invocation");
    if (options !== undefined) {
      if (typeof options !== "object" || options === null) {
        throw new TypeError("getReader options must be an object");
      }
      if (options.mode !== undefined) {
        throw new TypeError(`Unsupported reader mode: ${String(options.mode)}`);
      }
    }
    return new ReadableStreamDefaultReader<R>(this);
  }

  cancel(reason?: unknown): Promise<void> {
    const internals = internalsMap.get(this) as StreamInternals<R> | undefined;
    if (!internals) return Promise.reject(new TypeError("Illegal invocation"));
    if (internals.reader !== null) {
      return Promise.reject(new TypeError("Cannot cancel a locked ReadableStream"));
    }
    return internals.cancel(reason);
  }

  tee(): [ReadableStream<R>, ReadableStream<R>] {
    const internals = internalsMap.get(this) as StreamInternals<R> | undefined;
    if (!internals) throw new TypeError("Illegal invocation");
    const reader = this.getReader();
    let reading = false;
    let readAgain = false;
    let canceled1 = false;
    let canceled2 = false;
    let reason1: unknown = undefined;
    let reason2: unknown = undefined;
    let closedOrErrored = false;
    let ctrl1!: ReadableStreamDefaultController<R>;
    let ctrl2!: ReadableStreamDefaultController<R>;
    const cancelDeferred = createDeferredVoid();

    const tryClose = (ctrl: ReadableStreamDefaultController<R>): void => {
      try {
        ctrl.close();
      } catch {
        // Branch may already be closed/canceled.
      }
    };

    const tryEnqueue = (ctrl: ReadableStreamDefaultController<R>, value: R): void => {
      try {
        ctrl.enqueue(value);
      } catch {
        // Branch may already be closed/canceled.
      }
    };

    const pullAlgorithm = (): Promise<void> => {
      if (reading) {
        readAgain = true;
        return Promise.resolve();
      }
      reading = true;
      return reader.read().then(
        ({ done, value }) => {
          reading = false;
          if (done) {
            if (!closedOrErrored) {
              closedOrErrored = true;
              if (!canceled1) tryClose(ctrl1);
              if (!canceled2) tryClose(ctrl2);
              if (!canceled1 || !canceled2) cancelDeferred.resolve();
            }
            return;
          }
          if (!canceled1) tryEnqueue(ctrl1, value as R);
          if (!canceled2) tryEnqueue(ctrl2, value as R);
          if (readAgain) {
            readAgain = false;
            return pullAlgorithm();
          }
        },
        (err) => {
          reading = false;
          if (!closedOrErrored) {
            closedOrErrored = true;
            ctrl1.error(err);
            ctrl2.error(err);
            cancelDeferred.resolve();
          }
        },
      );
    };

    reader.closed.catch((err) => {
      if (!closedOrErrored) {
        closedOrErrored = true;
        ctrl1.error(err);
        ctrl2.error(err);
        cancelDeferred.resolve();
      }
    });

    // Both tee branches use `{ highWaterMark: 0 }` so tee() never pre-pulls upstream until a consumer reads.
    const branch1 = new ReadableStream<R>(
      {
        start(c) {
          ctrl1 = c;
        },
        pull() {
          return pullAlgorithm();
        },
        cancel(reason) {
          canceled1 = true;
          reason1 = reason;
          if (canceled2) {
            reader.cancel([reason1, reason2]).then(cancelDeferred.resolve, cancelDeferred.reject);
          }
          return cancelDeferred.promise;
        },
      },
      { highWaterMark: 0 },
    );

    const branch2 = new ReadableStream<R>(
      {
        start(c) {
          ctrl2 = c;
        },
        pull() {
          return pullAlgorithm();
        },
        cancel(reason) {
          canceled2 = true;
          reason2 = reason;
          if (canceled1) {
            reader.cancel([reason1, reason2]).then(cancelDeferred.resolve, cancelDeferred.reject);
          }
          return cancelDeferred.promise;
        },
      },
      { highWaterMark: 0 },
    );

    return [branch1, branch2];
  }

  values(options: { preventCancel?: boolean } = {}): AsyncIterableIterator<R> {
    const reader = this.getReader();
    const preventCancel = Boolean(options?.preventCancel);
    let finished = false;
    const iterator: AsyncIterableIterator<R> = {
      async next(): Promise<IteratorResult<R>> {
        if (finished) return { value: undefined, done: true };
        try {
          const { done, value } = await reader.read();
          if (done) {
            finished = true;
            reader.releaseLock();
            return { value: undefined, done: true };
          }
          return { value: value as R, done: false };
        } catch (err) {
          finished = true;
          reader.releaseLock();
          throw err;
        }
      },
      async return(value?: unknown): Promise<IteratorResult<R>> {
        if (!finished) {
          finished = true;
          try {
            if (!preventCancel) await reader.cancel(value);
          } finally {
            reader.releaseLock();
          }
        }
        return { value: value as R, done: true };
      },
      [Symbol.asyncIterator](): AsyncIterableIterator<R> {
        return this;
      },
    };
    return iterator;
  }

  [Symbol.asyncIterator](options?: { preventCancel?: boolean }): AsyncIterableIterator<R> {
    return this.values(options);
  }

  get [Symbol.toStringTag](): string {
    return "ReadableStream";
  }
}
