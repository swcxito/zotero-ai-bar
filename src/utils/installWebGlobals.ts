/** No imports or closed-over constants: the build serializes this function before SDK evaluation. */
export function installWebGlobals(target: any, sourceWindow: any): void {
  const isLiveWindow = (win: any): boolean => {
    if (!win) return false;
    try {
      return win.closed !== true;
    } catch {
      return false;
    }
  };

  const resolveLiveWindow = (fallbackRef?: { deref(): any }): any => {
    try {
      const zoteroGlobal = typeof Zotero !== 'undefined' ? Zotero : undefined;
      const main = zoteroGlobal?.getMainWindow?.();
      if (isLiveWindow(main)) return main;
      const windows = zoteroGlobal?.getMainWindows?.();
      if (Array.isArray(windows)) {
        for (const win of windows) {
          if (isLiveWindow(win)) return win;
        }
      }
    } catch {
      // Ignore lookup failures during shutdown or in non-Zotero test environments.
    }
    const fallback = fallbackRef?.deref();
    return isLiveWindow(fallback) ? fallback : undefined;
  };

  const makeWindowRef = (win: any): { deref(): any } => (typeof WeakRef === 'function' && win ? new WeakRef(win) : { deref: () => win });

  const fallbackClone = (value: any, seen = new WeakMap()): any => {
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) return seen.get(value);
    if (value instanceof Date) return new Date(value.getTime());
    if (value instanceof RegExp) return new RegExp(value.source, value.flags);
    if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) return value.slice(0);
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(value)) {
      const ctor = value.constructor as new (buf: ArrayBufferLike, byteOffset?: number, length?: number) => ArrayBufferView;
      const bufferCopy = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
      if (value instanceof DataView) return new DataView(bufferCopy);
      return new ctor(bufferCopy);
    }
    if (value instanceof Map) {
      const copy = new Map();
      seen.set(value, copy);
      value.forEach((v, k) => copy.set(fallbackClone(k, seen), fallbackClone(v, seen)));
      return copy;
    }
    if (value instanceof Set) {
      const copy = new Set();
      seen.set(value, copy);
      value.forEach((v) => copy.add(fallbackClone(v, seen)));
      return copy;
    }
    if (Array.isArray(value)) {
      const copy: any[] = [];
      seen.set(value, copy);
      for (let i = 0; i < value.length; i++) copy[i] = fallbackClone(value[i], seen);
      return copy;
    }
    const copy: Record<string, any> = {};
    seen.set(value, copy);
    for (const key of Object.keys(value)) {
      copy[key] = fallbackClone(value[key], seen);
    }
    return copy;
  };

  if (isLiveWindow(sourceWindow)) {
    for (const name of [
      'console',
      'TransformStream',
      'ReadableStream',
      'WritableStream',
      'TextEncoder',
      'TextDecoder',
      'TextDecoderStream',
      'DOMException',
      'AbortController',
      'AbortSignal',
      'window',
      'Node',
      'Element',
      'HTMLElement',
      'ShadowRoot',
      'CSS',
      'ResizeObserver',
      'IntersectionObserver',
    ]) {
      if (typeof target[name] === 'undefined' && sourceWindow[name]) {
        target[name] = sourceWindow[name];
      }
    }

    const sourceRef = makeWindowRef(sourceWindow);
    for (const name of ['getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
      if (typeof target[name] === 'undefined' && typeof sourceWindow[name] === 'function') {
        const proxy: any = (...args: any[]) => {
          const live = resolveLiveWindow(proxy.__zaibarSourceRef);
          if (!live || typeof live[name] !== 'function') {
            throw new Error(`${name} requires an active window`);
          }
          return live[name](...args);
        };
        proxy.__zaibarWindowProxy = true;
        proxy.__zaibarSourceRef = sourceRef;
        target[name] = proxy;
      } else if (target[name]?.__zaibarWindowProxy) {
        target[name].__zaibarSourceRef = sourceRef;
      }
    }

    if (typeof target.structuredClone === 'undefined' && typeof sourceWindow.structuredClone === 'function') {
      const cloneProxy: any = (value: any, options?: any) => {
        const live = resolveLiveWindow(cloneProxy.__zaibarSourceRef);
        if (live && typeof live.structuredClone === 'function') {
          try {
            return live.structuredClone(value, options);
          } catch (error: any) {
            if (!String(error?.message || '').includes('dead object')) throw error;
          }
        }
        return fallbackClone(value);
      };
      cloneProxy.__zaibarWindowProxy = true;
      cloneProxy.__zaibarSourceRef = sourceRef;
      target.structuredClone = cloneProxy;
    } else if (target.structuredClone?.__zaibarWindowProxy) {
      target.structuredClone.__zaibarSourceRef = sourceRef;
    }
  }

  // Firefox 115 (Zotero 7) lacks AbortSignal.any (added in Firefox 124), which AI SDK 7
  // uses when combining user abortSignal with timeout signals.
  const SignalCtor = target.AbortSignal;
  const ControllerCtor = target.AbortController;
  if (SignalCtor && ControllerCtor && typeof SignalCtor.any !== 'function') {
    SignalCtor.any = function abortSignalAny(signals: Iterable<AbortSignal>): AbortSignal {
      const list = Array.from(signals);
      const controller = new ControllerCtor();
      for (const signal of list) {
        if (signal?.aborted) {
          controller.abort(signal.reason);
          return controller.signal;
        }
      }
      const cleanups: Array<() => void> = [];
      const cleanupAll = () => {
        while (cleanups.length) cleanups.pop()?.();
      };
      for (const signal of list) {
        if (!signal || typeof signal.addEventListener !== 'function') continue;
        const onAbort = () => {
          cleanupAll();
          controller.abort(signal.reason);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        cleanups.push(() => signal.removeEventListener('abort', onAbort));
      }
      return controller.signal;
    };
  }
}
