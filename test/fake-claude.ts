import type { ChildProc } from "../src/main/llm/adapters/claude-subscription";

// A fake `claude` CLI child whose output lines the test feeds by hand.
export function fakeChild() {
  const q: string[] = [];
  let waiter: ((r: IteratorResult<string>) => void) | null = null;
  let closed = false;
  const writes: string[] = [];
  const lines: AsyncIterableIterator<string> = {
    [Symbol.asyncIterator]() {
      return this;
    },
    next() {
      if (q.length) return Promise.resolve({ done: false, value: q.shift()! });
      if (closed) return Promise.resolve({ done: true, value: undefined } as IteratorResult<string>);
      return new Promise<IteratorResult<string>>((res) => (waiter = res));
    },
    return() {
      closed = true;
      return Promise.resolve({ done: true, value: undefined } as IteratorResult<string>);
    },
  };
  const child: ChildProc = {
    writeLine: (l) => void writes.push(l),
    lines,
    kill: () => void (closed = true),
  };
  return {
    child,
    writes,
    emit(obj: unknown) {
      const v = JSON.stringify(obj);
      if (waiter) {
        const w = waiter;
        waiter = null;
        w({ done: false, value: v });
      } else q.push(v);
    },
    exit() {
      closed = true;
      if (waiter) {
        const w = waiter;
        waiter = null;
        w({ done: true, value: undefined } as IteratorResult<string>);
      }
    },
  };
}

export function spawner() {
  const children: ReturnType<typeof fakeChild>[] = [];
  const spawn = () => {
    const c = fakeChild();
    children.push(c);
    return c.child;
  };
  return { spawn, children, get count() { return children.length; } };
}

export const flush = () => new Promise<void>((r) => setImmediate(r));
