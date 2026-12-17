import { useCallback, useEffect, useRef, useState } from 'react';

const MAX_CONCURRENT_FETCHES = 4;
const MAX_CACHED_OBJECT_URLS = 160;

interface QueueTask {
  url: string;
  priority: number;
  seq: number;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  forceFresh?: boolean;
  resolve: (objectUrl: string) => void;
  reject: (err: Error) => void;
}

const objectUrlCache = new Map<string, string>();
const inFlightRequests = new Map<string, Promise<string>>();
const pendingQueue: QueueTask[] = [];
let activeCount = 0;
let seqCounter = 0;

function touchCache(key: string, objectUrl: string): void {
  if (objectUrlCache.has(key)) {
    objectUrlCache.delete(key);
  }
  objectUrlCache.set(key, objectUrl);
  while (objectUrlCache.size > MAX_CACHED_OBJECT_URLS) {
    const oldestKey = objectUrlCache.keys().next().value;
    if (!oldestKey) break;
    const oldestUrl = objectUrlCache.get(oldestKey);
    objectUrlCache.delete(oldestKey);
    if (oldestUrl) {
      URL.revokeObjectURL(oldestUrl);
    }
  }
}

export function invalidateCachedImageUrl(url: string): void {
  const existing = objectUrlCache.get(url);
  if (existing) {
    objectUrlCache.delete(url);
    URL.revokeObjectURL(existing);
  }
}

function pumpQueue(): void {
  while (activeCount < MAX_CONCURRENT_FETCHES && pendingQueue.length > 0) {
    // Pick highest priority (lowest numeric priority, then FIFO seq)
    let bestIdx = 0;
    for (let i = 1; i < pendingQueue.length; i++) {
      const a = pendingQueue[i];
      const b = pendingQueue[bestIdx];
      if (a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq)) {
        bestIdx = i;
      }
    }
    const [task] = pendingQueue.splice(bestIdx, 1);
    if (!task) break;

    if (task.signal?.aborted) {
      task.reject(new DOMException('Image request aborted.', 'AbortError'));
      continue;
    }

    const cached = !task.forceFresh ? objectUrlCache.get(task.url) : undefined;
    if (cached) {
      touchCache(task.url, cached);
      task.resolve(cached);
      continue;
    }

    activeCount += 1;
    void executeFetchTask(task).finally(() => {
      activeCount = Math.max(0, activeCount - 1);
      pumpQueue();
    });
  }
}

async function executeFetchTask(task: QueueTask): Promise<void> {
  if (task.forceFresh) {
    invalidateCachedImageUrl(task.url);
  }

  let sharedPromise = !task.forceFresh ? inFlightRequests.get(task.url) : undefined;
  if (!sharedPromise) {
    sharedPromise = (async () => {
      const res = await fetch(task.url, {
        headers: task.headers,
        signal: task.signal,
      });
      if (!res.ok) {
        let errDetail = `HTTP ${res.status}`;
        const ctype = (res.headers.get('content-type') || '').toLowerCase();
        if (ctype.includes('application/json')) {
          const payload = (await res.json().catch(() => ({}))) as { error?: string };
          if (payload.error) errDetail = payload.error;
        }
        throw new Error(errDetail);
      }
      const blob = await res.blob();
      if (blob.size === 0) {
        throw new Error('Image returned an empty response.');
      }
      const objUrl = URL.createObjectURL(blob);
      touchCache(task.url, objUrl);
      return objUrl;
    })();
    inFlightRequests.set(task.url, sharedPromise);
    sharedPromise.finally(() => {
      if (inFlightRequests.get(task.url) === sharedPromise) {
        inFlightRequests.delete(task.url);
      }
    }).catch(() => {});
  }

  try {
    const objUrl = await sharedPromise;
    task.resolve(objUrl);
  } catch (err) {
    task.reject(err instanceof Error ? err : new Error('Failed to load image preview.'));
  }
}

export function acquireQueuedImageUrl(
  url: string,
  options?: {
    priority?: number;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    forceFresh?: boolean;
  }
): Promise<string> {
  const priority = options?.priority ?? 10;
  if (!options?.forceFresh) {
    const cached = objectUrlCache.get(url);
    if (cached) {
      touchCache(url, cached);
      return Promise.resolve(cached);
    }
  }
  if (options?.signal?.aborted) {
    return Promise.reject(new DOMException('Image request aborted.', 'AbortError'));
  }

  return new Promise<string>((resolve, reject) => {
    const task: QueueTask = {
      url,
      priority,
      seq: ++seqCounter,
      headers: options?.headers,
      signal: options?.signal,
      forceFresh: options?.forceFresh,
      resolve,
      reject,
    };

    const onAbort = () => {
      const idx = pendingQueue.indexOf(task);
      if (idx >= 0) {
        pendingQueue.splice(idx, 1);
      }
      reject(new DOMException('Image request aborted.', 'AbortError'));
    };

    if (options?.signal) {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    pendingQueue.push(task);
    pumpQueue();
  });
}

export function acquirePriorityImageUrl(
  url: string,
  headers?: Record<string, string>,
  signal?: AbortSignal,
  forceFresh = false
): Promise<string> {
  return acquireQueuedImageUrl(url, {
    priority: 0,
    headers,
    signal,
    forceFresh,
  });
}

export function useQueuedThumbnail({
  url,
  enabled,
  getHeaders,
  priority = 10,
}: {
  url: string;
  enabled: boolean;
  getHeaders?: () => Record<string, string>;
  priority?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [inView, setInView] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [objectUrl, setObjectUrl] = useState<string | null>(() =>
    enabled && url ? objectUrlCache.get(url) ?? null : null
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) {
      setInView(false);
      return;
    }
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
            observer.disconnect();
            break;
          }
        }
      },
      { rootMargin: '280px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled, url]);

  useEffect(() => {
    if (!enabled || !url) {
      setObjectUrl(null);
      setLoading(false);
      setErrorMessage(null);
      return;
    }

    const cached = retryCount === 0 ? objectUrlCache.get(url) : undefined;
    if (cached) {
      setObjectUrl(cached);
      setLoading(false);
      setErrorMessage(null);
      return;
    }

    if (!inView) {
      setObjectUrl(null);
      setLoading(false);
      setErrorMessage(null);
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setErrorMessage(null);

    void acquireQueuedImageUrl(url, {
      priority,
      headers: getHeaders?.(),
      signal: controller.signal,
      forceFresh: retryCount > 0,
    })
      .then((resolvedUrl) => {
        if (!controller.signal.aborted) {
          setObjectUrl(resolvedUrl);
          setLoading(false);
          setErrorMessage(null);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setObjectUrl(null);
        setLoading(false);
        setErrorMessage(
          err instanceof Error ? err.message : 'Preview unavailable.'
        );
      });

    return () => {
      controller.abort();
    };
  }, [enabled, getHeaders, inView, priority, retryCount, url]);

  const retry = useCallback(() => {
    if (!url) return;
    invalidateCachedImageUrl(url);
    setInView(true);
    setRetryCount((n) => n + 1);
  }, [url]);

  return {
    containerRef,
    objectUrl,
    loading,
    errorMessage,
    retry,
  };
}
