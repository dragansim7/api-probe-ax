const NATIVE_TIMEOUT_MS = 15_000;

function abortError() {
  return new DOMException("The request was aborted", "AbortError");
}

function headersObject(headers) {
  return Object.fromEntries(new Headers(headers).entries());
}

function headersFromObject(headers = {}) {
  const result = new Headers();
  for (const [name, value] of Object.entries(headers)) {
    if (Array.isArray(value)) {
      for (const item of value) result.append(name, String(item));
    } else if (value !== undefined && value !== null) {
      result.append(name, String(value));
    }
  }
  return result;
}

export function createNativeFetch(http, timeoutMs = NATIVE_TIMEOUT_MS) {
  return async function nativeFetch(resource, options = {}) {
    const request = resource instanceof Request ? resource : null;
    const url = resource instanceof URL ? resource.href : request?.url ?? String(resource);
    const method = (options.method ?? request?.method ?? "GET").toUpperCase();
    const signal = options.signal ?? request?.signal;
    if (signal?.aborted) throw abortError();

    const headers = new Headers(options.headers ?? request?.headers);
    const body = options.body ?? undefined;
    const nativeRequest = http.request({
      url,
      method,
      headers: headersObject(headers),
      ...(body === undefined ? {} : { data: body }),
      connectTimeout: timeoutMs,
      readTimeout: timeoutMs,
      disableRedirects: true,
      responseType: "text",
    });

    let response;
    if (signal) {
      let abortListener;
      try {
        response = await Promise.race([
          nativeRequest,
          new Promise((_, reject) => {
            abortListener = () => reject(abortError());
            signal.addEventListener("abort", abortListener, { once: true });
            if (signal.aborted) abortListener();
          }),
        ]);
      } finally {
        if (abortListener) signal.removeEventListener("abort", abortListener);
      }
    } else {
      response = await nativeRequest;
    }

    const status = Number(response.status);
    const responseBody = method === "HEAD" || status === 204 || status === 304
      ? null
      : typeof response.data === "string"
        ? response.data
        : response.data == null
          ? null
          : JSON.stringify(response.data);
    return new Response(responseBody, {
      status,
      headers: headersFromObject(response.headers),
    });
  };
}
