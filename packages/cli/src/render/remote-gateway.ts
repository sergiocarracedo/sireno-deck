import { randomBytes, timingSafeEqual } from "node:crypto"
import { request as httpRequest } from "node:http"
import { createServer } from "node:https"
import { readFile } from "node:fs/promises"
import { fileURLToPath } from "node:url"
import { existsSync } from "node:fs"
import type { Duplex } from "node:stream"
import { renderHandoffPage, renderLoginPage } from "./remote-login.js"

// ponytail: the login page shows the project logo. Serve it from the CLI's
// own assets rather than proxying it, so the page renders even when the
// frontend is not up yet.
let logoPromise: Promise<Buffer | null> | undefined
const loadLogo = (): Promise<Buffer | null> => {
  logoPromise ??= (async () => {
    const candidates = [
      new URL("../assets/logo72x72.png", import.meta.url),
      new URL("../src/assets/logo72x72.png", import.meta.url),
    ].map((url) => fileURLToPath(url))
    const path = candidates.find((candidate) => existsSync(candidate))
    if (!path) return null
    try {
      return await readFile(path)
    } catch {
      return null
    }
  })()
  return logoPromise
}

export async function startRemoteGateway(options: {
  host: string
  port: number
  targetPort: number
  bridgePort?: number
  token: string
  key: Buffer | string
  cert: Buffer | string
  allowedOrigins?: readonly string[] | Set<string>
  sessions?: Set<string>
}) {
  if (!options.token) throw new Error("Remote authentication is unavailable")
  const allowedOrigins =
    options.allowedOrigins instanceof Set
      ? options.allowedOrigins
      : new Set(options.allowedOrigins ?? [])
  if (
    (options.host === "0.0.0.0" || options.host === "::") &&
    allowedOrigins.size === 0
  )
    throw new Error("Remote gateway requires allowed origins")
  const sessions = options.sessions ?? new Set<string>()
  const MAX_SESSIONS = 64
  const issueSession = (): string => {
    // Bounded so repeated logins cannot grow the set without limit.
    while (sessions.size >= MAX_SESSIONS) {
      const oldest = sessions.values().next().value
      if (oldest === undefined) break
      sessions.delete(oldest)
    }
    const session = randomBytes(32).toString("base64url")
    sessions.add(session)
    return session
  }
  const authorized = (cookie: string | undefined) => {
    const session = cookie
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("__Host-sireno-session="))
      ?.slice("__Host-sireno-session=".length)
    return session !== undefined && sessions.has(session)
  }
  const server = createServer(
    { key: options.key, cert: options.cert },
    (req, res) => {
      res.setHeader("Cache-Control", "no-store")
      res.setHeader("X-Content-Type-Options", "nosniff")
      // The token can travel in the URL when a phone scans the QR code, so
      // keep it out of any Referer the browser sends onward.
      res.setHeader("Referrer-Policy", "no-referrer")
      // Only the addon's own surfaces may frame this one; the session cookie
      // is SameSite=Strict, so it is not sent to a third-party frame either.
      res.setHeader(
        "Content-Security-Policy",
        `frame-ancestors 'self' ${[...allowedOrigins].join(" ")}`,
      )
      const origin = req.headers.origin
      if (origin && !allowedOrigins.has(origin)) {
        res.writeHead(403).end("Invalid origin")
        return
      }
      const path = req.url ?? "/"
      let requestUrl: URL
      try {
        requestUrl = new URL(path, "https://localhost")
      } catch {
        res.writeHead(400).end("Invalid request URL")
        return
      }
      const deckOnly = requestUrl.searchParams.get("deckOnly") === "1"
      const tokenMatches = (supplied: string): boolean => {
        const actual = Buffer.from(supplied)
        const expected = Buffer.from(options.token)
        return (
          actual.length === expected.length && timingSafeEqual(actual, expected)
        )
      }
      // ponytail: Strict, so the session is never attached to a cross-site
      // request. The QR exchange below hands off through an interstitial
      // page on this origin, which keeps that guarantee intact.
      const sessionCookie = (session: string): string =>
        `__Host-sireno-session=${session}; Path=/; Secure; HttpOnly; SameSite=Strict`
      if (requestUrl.pathname === "/logo.png") {
        void loadLogo().then((logo) => {
          if (!logo) {
            res.writeHead(404).end()
            return
          }
          res
            .writeHead(200, {
              "Content-Type": "image/png",
              "Cache-Control": "public, max-age=86400",
            })
            .end(logo)
        })
        return
      }
      if (requestUrl.pathname === "/login" && req.method === "POST") {
        if (!origin || !allowedOrigins.has(origin)) {
          res.writeHead(403).end("Invalid origin")
          return
        }
        let body = ""
        req.setEncoding("utf8")
        req.on("data", (chunk: string) => {
          body += chunk
          if (body.length > 4096) req.destroy()
        })
        req.on("end", () => {
          const supplied = new URLSearchParams(body).get("token") ?? ""
          if (!tokenMatches(supplied)) {
            res
              .writeHead(403, { "Content-Type": "text/html; charset=utf-8" })
              .end(
                renderLoginPage({
                  deckOnly,
                  error:
                    "That access token was not accepted. Copy it again from the daemon output.",
                }),
              )
            return
          }
          const session = issueSession()
          res
            .writeHead(303, {
              Location: deckOnly ? "/?deckOnly=1" : "/",
              "Set-Cookie": sessionCookie(session),
            })
            .end()
        })
        return
      }
      if (!authorized(req.headers.cookie)) {
        // A scanned QR code carries the token in the URL. Exchange it for a
        // session and hand off to the clean URL.
        //
        // The hand-off is a small page on this origin that replaces itself,
        // not a 303. A scan is a cross-site navigation, and a Strict cookie
        // is withheld from the request that a redirect would issue, so the
        // client would land back on the login page. Replacing the history
        // entry also keeps the token out of the address bar and out of the
        // back button.
        const supplied = requestUrl.searchParams.get("token")
        if (supplied !== null && tokenMatches(supplied)) {
          const session = issueSession()
          res
            .writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Set-Cookie": sessionCookie(session),
            })
            .end(renderHandoffPage(deckOnly))
          return
        }
        res
          .writeHead(401, { "Content-Type": "text/html; charset=utf-8" })
          .end(renderLoginPage({ deckOnly }))
        return
      }
      const proxy = httpRequest(
        {
          hostname: "127.0.0.1",
          port: options.targetPort,
          method: req.method,
          path,
          headers: {
            ...req.headers,
            host: `127.0.0.1:${options.targetPort}`,
            cookie: `sireno-token=${options.token}`,
          },
        },
        (upstream) => {
          res.writeHead(upstream.statusCode ?? 502, upstream.headers)
          upstream.pipe(res)
        },
      )
      proxy.on("error", () => {
        if (!res.headersSent) res.writeHead(502)
        res.end("Remote interface unavailable")
      })
      req.pipe(proxy)
    },
  )
  const sockets = new Set<Duplex>()
  server.on("connection", (socket) => {
    sockets.add(socket)
    socket.once("close", () => sockets.delete(socket))
  })
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy())
    const origin = req.headers.origin
    if (
      !authorized(req.headers.cookie) ||
      !origin ||
      !allowedOrigins.has(origin)
    ) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n")
      return
    }
    const upstream = httpRequest({
      hostname: "127.0.0.1",
      port:
        req.url === "/bridge" && options.bridgePort
          ? options.bridgePort
          : options.targetPort,
      method: req.method,
      path: req.url === "/bridge" && options.bridgePort ? "/" : req.url,
      headers: {
        ...req.headers,
        host: `127.0.0.1:${req.url === "/bridge" && options.bridgePort ? options.bridgePort : options.targetPort}`,
        cookie: `sireno-token=${options.token}`,
      },
    })
    upstream.on("upgrade", (response, remote, remoteHead) => {
      socket.write(
        `HTTP/1.1 ${response.statusCode} ${response.statusMessage}\r\n`,
      )
      for (let index = 0; index < response.rawHeaders.length; index += 2)
        socket.write(
          `${response.rawHeaders[index]}: ${response.rawHeaders[index + 1]}\r\n`,
        )
      socket.write("\r\n")
      if (head.length) remote.write(head)
      if (remoteHead.length) socket.write(remoteHead)
      socket.pipe(remote).pipe(socket)
      remote.on("error", () => socket.destroy())
      socket.on("error", () => remote.destroy())
      socket.on("close", () => remote.destroy())
    })
    upstream.on("response", () => socket.destroy())
    upstream.on("error", () => socket.destroy())
    upstream.end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(options.port, options.host, resolve)
  })
  const address = server.address()
  if (!address || typeof address === "string")
    throw new Error("Remote gateway has no address")
  if (options.host !== "0.0.0.0" && options.host !== "::")
    allowedOrigins.add(
      `https://${options.host.includes(":") ? `[${options.host}]` : options.host}:${address.port}`,
    )
  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        for (const socket of sockets) socket.destroy()
      }),
  }
}
