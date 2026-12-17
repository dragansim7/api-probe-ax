function defaultEnvironment() {
  return globalThis.process?.env ?? {};
}

function encodeBase64(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function validateCredentials(endpoints, env = defaultEnvironment()) {
  for (const endpoint of endpoints) {
    const auth = endpoint.auth;
    const required = auth.type === "bearer"
      ? [auth.tokenEnv]
      : auth.type === "basic"
        ? [auth.usernameEnv, auth.passwordEnv]
        : auth.type === "cookie"
          ? [auth.cookieEnv]
          : auth.type === "header"
            ? [auth.valueEnv]
            : [];
    for (const name of required) {
      if (!env[name]) {
        throw new Error(`Missing required environment variable ${name} for endpoint ${endpoint.id}`);
      }
      if (/[\r\n]/.test(env[name])) {
        throw new Error(`Environment variable ${name} contains invalid header characters`);
      }
    }
  }

  for (const endpoint of endpoints) {
    if (endpoint.bodyEnv && env[endpoint.bodyEnv] === undefined) {
      throw new Error(`Missing required environment variable ${endpoint.bodyEnv} for endpoint ${endpoint.id}`);
    }
    if (endpoint.bodyEnv && new TextEncoder().encode(env[endpoint.bodyEnv]).byteLength > 1_000_000) {
      throw new Error(`Environment variable ${endpoint.bodyEnv} exceeds the 1 MB request body limit`);
    }
  }
}

export function getRequiredEnvironmentVariables(config) {
  const variables = new Set();
  for (const endpoint of config.endpoints) {
    if (endpoint.bodyEnv) {
      variables.add(endpoint.bodyEnv);
    }
    const endpointVariants = config.experiments.map((experiment) =>
      experiment.authOverrides[endpoint.id] ?? endpoint.auth);
    for (const auth of endpointVariants) {
      if (auth.type === "bearer") variables.add(auth.tokenEnv);
      if (auth.type === "basic") {
        variables.add(auth.usernameEnv);
        variables.add(auth.passwordEnv);
      }
      if (auth.type === "cookie") variables.add(auth.cookieEnv);
      if (auth.type === "header") variables.add(auth.valueEnv);
    }
  }
  return [...variables].sort();
}

function defaultCookiePath(pathname) {
  const lastSlash = pathname.lastIndexOf("/");
  return lastSlash <= 0 ? "/" : pathname.slice(0, lastSlash);
}

export function createCookieJar(initialCookie = "", endpointUrl) {
  const url = new URL(endpointUrl);
  const cookies = [];
  for (const pair of initialCookie.split(";")) {
    const separator = pair.indexOf("=");
    if (separator > 0) {
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      if (name && !/[\s;,]/.test(name)) {
        cookies.push({
          name,
          value,
          domain: url.hostname,
          hostOnly: true,
          path: "/",
          secure: false,
          expiresAt: null,
        });
      }
    }
  }

  return {
    header() {
      const now = Date.now();
      const applicable = cookies.filter((cookie) => {
        const domainMatches = cookie.hostOnly
          ? url.hostname === cookie.domain
          : url.hostname === cookie.domain || url.hostname.endsWith(`.${cookie.domain}`);
        const pathMatches = url.pathname === cookie.path
          || url.pathname.startsWith(cookie.path.endsWith("/") ? cookie.path : `${cookie.path}/`);
        return domainMatches
          && pathMatches
          && (!cookie.secure || url.protocol === "https:")
          && (cookie.expiresAt === null || cookie.expiresAt > now);
      });
      return applicable.map(({ name, value }) => `${name}=${value}`).join("; ");
    },
    update(setCookieHeaders) {
      for (const value of setCookieHeaders) {
        const parts = value.split(";");
        const pair = parts.shift();
        const separator = pair.indexOf("=");
        if (separator <= 0) {
          continue;
        }
        const name = pair.slice(0, separator).trim();
        const cookieValue = pair.slice(separator + 1).trim();
        if (!name || /[\s;,]/.test(name)) {
          continue;
        }
        let domain = url.hostname;
        let hostOnly = true;
        let path = defaultCookiePath(url.pathname);
        let secure = false;
        let expiresAt = null;
        for (const attribute of parts) {
          const [rawName, ...rawValue] = attribute.trim().split("=");
          const attributeName = rawName.toLowerCase();
          const attributeValue = rawValue.join("=").trim();
          if (attributeName === "domain") {
            const candidate = attributeValue.replace(/^\./, "").toLowerCase();
            if (!candidate || !(url.hostname === candidate || url.hostname.endsWith(`.${candidate}`))) {
              domain = null;
              break;
            }
            domain = candidate;
            hostOnly = false;
          } else if (attributeName === "path" && attributeValue.startsWith("/")) {
            path = attributeValue;
          } else if (attributeName === "secure") {
            secure = true;
          } else if (attributeName === "max-age") {
            const seconds = Number(attributeValue);
            if (Number.isFinite(seconds)) {
              expiresAt = Date.now() + seconds * 1_000;
            }
          } else if (attributeName === "expires" && expiresAt === null) {
            const parsed = Date.parse(attributeValue);
            if (Number.isFinite(parsed)) {
              expiresAt = parsed;
            }
          }
        }
        if (domain === null) {
          continue;
        }
        const existingIndex = cookies.findIndex((cookie) =>
          cookie.name === name && cookie.domain === domain && cookie.path === path);
        if (existingIndex >= 0) {
          cookies.splice(existingIndex, 1);
        }
        if (cookieValue !== "" && (expiresAt === null || expiresAt > Date.now())) {
          cookies.push({ name, value: cookieValue, domain, hostOnly, path, secure, expiresAt });
        }
      }
    },
  };
}

export function buildAuthHeaders(endpoint, cookieJar, env = defaultEnvironment()) {
  switch (endpoint.auth.type) {
    case "none":
      return {};
    case "bearer":
      return { authorization: `Bearer ${env[endpoint.auth.tokenEnv]}` };
    case "basic": {
      const credentials = `${env[endpoint.auth.usernameEnv]}:${env[endpoint.auth.passwordEnv]}`;
      return { authorization: `Basic ${encodeBase64(credentials)}` };
    }
    case "cookie": {
      const cookie = cookieJar.header();
      return cookie ? { cookie } : {};
    }
    case "header":
      return { [endpoint.auth.name]: env[endpoint.auth.valueEnv] };
    default:
      throw new Error(`Unsupported authentication type for endpoint ${endpoint.id}`);
  }
}

export function getSetCookieHeaders(headers) {
  if (typeof headers.getSetCookie === "function") {
    return headers.getSetCookie();
  }
  const combined = headers.get("set-cookie");
  return combined ? [combined] : [];
}
