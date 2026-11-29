import { createServer, type Server } from "node:net"

import qrcode from "qrcode"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { introMock, outroMock, cancelMock, readRuntimeStateMock, logMock } =
  vi.hoisted(() => ({
    introMock: vi.fn(),
    outroMock: vi.fn(),
    cancelMock: vi.fn(),
    readRuntimeStateMock: vi.fn(),
    logMock: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), success: vi.fn() },
  }))

vi.mock("@/cli/prompt", () => ({
  intro: introMock,
  outro: outroMock,
  cancel: cancelMock,
  log: logMock,
}))

vi.mock("@/util/daemon", () => ({
  readRuntimeState: (...args: unknown[]) => readRuntimeStateMock(...args),
}))

import {
  printAddonCheckResults,
  printDaemonEvents,
  printDaemonUrl,
  formatFeaturesList,
  printFeaturesList,
  printRestartComplete,
  printRestartFailed,
  printStopComplete,
  waitForPortFree,
  waitForRuntimeState,
} from "../startup-display"

describe("waitForRuntimeState", () => {
  beforeEach(() => {
    readRuntimeStateMock.mockReset()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("resolves null when runtime-state.json never appears", async () => {
    readRuntimeStateMock.mockReturnValue(null)
    const result = await waitForRuntimeState(200)
    expect(result).toBe(null)
  })

  it("returns state when file appears quickly", async () => {
    const state = {
      configUiUrl: "http://127.0.0.1:52938",
      wsUrl: "ws://127.0.0.1:52937",
      frontendUrl: "http://127.0.0.1:5180",
      lanHost: "192.168.1.10",
      addresses: ["192.168.1.10"],
      emulatorMode: true,
      remote: false,
    }
    readRuntimeStateMock.mockReturnValue(state)
    const result = await waitForRuntimeState(2_000)
    expect(result).not.toBeNull()
    expect(result!.configUiUrl).toBe("http://127.0.0.1:52938")
  })

  it("ignores runtime state from before the current start", async () => {
    const oldState = {
      configUiUrl: "http://127.0.0.1:52938",
      wsUrl: "ws://127.0.0.1:52937",
      frontendUrl: "http://127.0.0.1:5180",
      lanHost: "127.0.0.1",
      addresses: [],
      emulatorMode: true,
      remote: false,
      startedAt: 10,
    }
    const newState = { ...oldState, emulatorMode: false, startedAt: 20 }
    readRuntimeStateMock.mockReturnValueOnce(oldState).mockReturnValue(newState)
    const result = await waitForRuntimeState(200, 20)
    expect(result).toMatchObject({ emulatorMode: false, startedAt: 20 })
  })
})

describe("waitForPortFree", () => {
  afterEach(async () => {
    vi.restoreAllMocks()
  })

  it("resolves true immediately when no process is bound", async () => {
    const result = await waitForPortFree(49199, 500)
    expect(result).toBe(true)
  })

  // ponytail: bind the holder to 127.0.0.1, not the wildcard. waitForPortFree
  // probes 127.0.0.1 because that is where the daemon's own servers bind, and
  // macOS happily grants a specific loopback bind while another socket holds
  // the wildcard — so a wildcard holder made the port look FREE and these two
  // tests asserted the opposite of what they measured. Verified: wildcard
  // holder + loopback probe succeeds, loopback holder + loopback probe gives
  // EADDRINUSE.
  it("resolves true after a bound server is closed", async () => {
    const srv: Server = createServer()
    await new Promise<void>((resolve) =>
      srv.listen(49198, "127.0.0.1", resolve),
    )
    const promise = waitForPortFree(49198, 1_000)
    srv.close()
    const result = await promise
    expect(result).toBe(true)
  })

  it("resolves false when port stays bound", async () => {
    const srv: Server = createServer()
    await new Promise<void>((resolve) =>
      srv.listen(49197, "127.0.0.1", resolve),
    )
    const result = await waitForPortFree(49197, 300)
    expect(result).toBe(false)
    srv.close()
  })
})

describe("printDaemonEvents", () => {
  beforeEach(() => {
    logMock.info.mockClear()
    logMock.warn.mockClear()
    logMock.error.mockClear()
  })

  it("writes nothing when events array is empty", () => {
    printDaemonEvents([])
    expect(logMock.info).not.toHaveBeenCalled()
    expect(logMock.warn).not.toHaveBeenCalled()
    expect(logMock.error).not.toHaveBeenCalled()
  })

  it("writes one line per event via log.*", () => {
    printDaemonEvents([
      { level: "warn", component: "http", message: "disk full", time: 1 },
      { level: "error", component: "", message: "crash", time: 2 },
    ])
    expect(logMock.warn).toHaveBeenCalledWith(
      expect.stringContaining("disk full"),
    )
    expect(logMock.error).toHaveBeenCalledWith(expect.stringContaining("crash"))
  })

  it("includes component bracket when non-empty", () => {
    printDaemonEvents([
      { level: "fatal", component: "ws", message: "boom", time: 1 },
    ])
    expect(logMock.error).toHaveBeenCalledWith(expect.stringContaining("[ws]"))
    expect(logMock.error).toHaveBeenCalledWith(expect.stringContaining("boom"))
  })
})

describe("formatFeaturesList", () => {
  it("prints compact feature rows without bullets and preserves missing reasons", () => {
    expect(
      formatFeaturesList([
        { name: "keystrokes", available: true },
        { name: "clipboard", available: false, reason: "wl-copy not found" },
      ]),
    ).toEqual([
      "Features",
      "│  ✓ keystrokes",
      "│  ✗ clipboard — wl-copy not found",
    ])
  })

  it("colors available checks green and missing crosses red in a terminal", () => {
    const original = process.stdout.isTTY
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    })
    try {
      const lines = formatFeaturesList([
        { name: "keystrokes", available: true },
        { name: "clipboard", available: false },
      ])
      expect(lines[1]).toContain("\u001b[32m✓\u001b[0m")
      expect(lines[2]).toContain("\u001b[31m✗\u001b[0m")
    } finally {
      Object.defineProperty(process.stdout, "isTTY", {
        value: original,
        configurable: true,
      })
    }
  })

  it("writes the complete feature block with exactly one newline between rows", () => {
    let output = ""
    printFeaturesList(
      [
        { name: "keystrokes", available: true },
        { name: "clipboard", available: false },
        { name: "http", available: true },
      ],
      (text) => {
        output += text
      },
    )
    expect(output).toBe("│  ✓ keystrokes\n│  ✗ clipboard\n│  ✓ http\n")
    expect(output).not.toContain("\n\n")
  })
})

describe("printDaemonUrl", () => {
  const makeState = (overrides = {}): Parameters<typeof printDaemonUrl>[0] => ({
    configUiUrl: "http://127.0.0.1:52938",
    wsUrl: "ws://127.0.0.1:52937",
    frontendUrl: "http://127.0.0.1:5180",
    lanHost: "192.168.1.10",
    addresses: [] as string[],
    emulatorMode: true,
    remote: false,
    startedAt: 1,
    theme: undefined,
    ...overrides,
  })

  it("prints the local URL", async () => {
    const output = vi.fn()
    await printDaemonUrl(makeState(), "tok123", output)
    const text = output.mock.calls.map((c: string[]) => c[0]!).join("")
    expect(text).toContain("127.0.0.1")
    expect(text).toContain("token=tok123")
  })

  it("prints the secure remote URL without placing its token in the URL", async () => {
    const output = vi.fn()
    await printDaemonUrl(
      makeState({
        remote: true,
        configUiUrl: "https://192.0.2.10:43210/",
        certificatePath: "/safe/ca.pem",
        certificateFingerprint: "synthetic-fingerprint",
      }),
      "synthetic-token",
      output,
    )
    const text = output.mock.calls.map((call: string[]) => call[0]!).join("")
    expect(text).toContain("https://192.0.2.10:43210/?deckOnly=1")
    expect(text).not.toContain("token=synthetic-token")
    expect(text).toContain("Access token: synthetic-token")
    expect(text).toContain("synthetic-fingerprint")
  })

  it.each([true, false])(
    "puts the viewer and token in the remote QR (emulatorMode=%s)",
    async (emulatorMode) => {
      const output = vi.fn()
      const original = process.stdout.isTTY
      Object.defineProperty(process.stdout, "isTTY", {
        value: true,
        configurable: true,
      })
      try {
        await printDaemonUrl(
          makeState({
            remote: true,
            emulatorMode,
            configUiUrl: "https://192.0.2.10:43210/",
            certificateFingerprint: "synthetic-fingerprint",
          }),
          "synthetic-token",
          output,
        )
      } finally {
        Object.defineProperty(process.stdout, "isTTY", {
          value: original,
          configurable: true,
        })
      }
      const text = output.mock.calls.map((call: string[]) => call[0]!).join("")
      // The QR is an encoded matrix, so compare its rendered form against the
      // expected payload instead of looking for plaintext.
      const blocks = text.split("\n").filter((line) => /[▀-▟]/.test(line))
      expect(blocks.length).toBeGreaterThan(0)
      const withToken = await qrcode.toString(
        "https://192.0.2.10:43210/?deckOnly=1&token=synthetic-token",
        { type: "terminal", small: true },
      )
      const bare = await qrcode.toString(
        "https://192.0.2.10:43210/?deckOnly=1",
        {
          type: "terminal",
          small: true,
        },
      )
      const normalize = (value: string): string =>
        value
          .split("\n")
          .filter((line) => /[▀-▟]/.test(line))
          .join("\n")
      expect(normalize(blocks.join("\n"))).toBe(normalize(withToken))
      expect(normalize(blocks.join("\n"))).not.toBe(normalize(bare))
    },
  )

  it("does not print the frontend URL", async () => {
    const output = vi.fn()
    await printDaemonUrl(makeState({ emulatorMode: false }), "tok123", output)
    const text = output.mock.calls.map((c: string[]) => c[0]!).join("")
    expect(text).not.toContain("Frontend:")
    expect(text).toContain("\n+")
    expect(text).toContain(
      "| Config UI: http://127.0.0.1:52938?token=tok123#/config |",
    )
  })

  it("includes the secure address when remote is enabled", async () => {
    const output = vi.fn()
    const original = process.stdout.isTTY
    Object.defineProperty(process.stdout, "isTTY", {
      value: false,
      configurable: true,
    })
    try {
      await printDaemonUrl(
        makeState({
          remote: true,
          configUiUrl: "https://192.168.1.10:43210/",
          addresses: ["192.168.1.10"],
        }),
        output,
      )
    } finally {
      Object.defineProperty(process.stdout, "isTTY", {
        value: original,
        configurable: true,
      })
    }
    const text = output.mock.calls.map((c: string[]) => c[0]!).join("")
    expect(text).toContain("https://192.168.1.10:43210/")
    expect(text).toContain("deckOnly=1")
  })

  it("never prints a plaintext LAN address for a remote daemon", async () => {
    const output = vi.fn()
    const original = process.stdout.isTTY
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    })
    try {
      await printDaemonUrl(
        makeState({
          remote: true,
          addresses: ["192.168.1.10", "10.0.0.2"],
        }),
        "tok123",
        output,
      )
    } finally {
      Object.defineProperty(process.stdout, "isTTY", {
        value: original,
        configurable: true,
      })
    }
    const text = output.mock.calls.map((call: string[]) => call[0]!).join("")
    expect(text).toContain("not encrypted")
    expect(text).not.toContain("192.168.1.10")
    expect(text).not.toContain("10.0.0.2")
    expect(text).not.toContain("token=tok123")
    expect(text).not.toContain("Emulator (LAN)")
  })

  it("prints a QR for the secure remote address", async () => {
    const output = vi.fn()
    const original = process.stdout.isTTY
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    })
    try {
      await printDaemonUrl(
        makeState({
          remote: true,
          configUiUrl: "https://192.168.1.10:43210/",
          addresses: ["192.168.1.10", "10.0.0.2"],
        }),
        output,
      )
    } finally {
      Object.defineProperty(process.stdout, "isTTY", {
        value: original,
        configurable: true,
      })
    }

    const text = output.mock.calls.map((call: string[]) => call[0]!).join("")
    expect(text).toContain("https://192.168.1.10:43210/?deckOnly=1")
    expect(text).not.toContain("10.0.0.2")
    expect(text).not.toContain("Emulator (LAN)")
    expect(text).toMatch(/[\u2580-\u259f]/)
  })

  it("omits LAN section when remote is false (emulator mode)", async () => {
    const output = vi.fn()
    const original = process.stdout.isTTY
    Object.defineProperty(process.stdout, "isTTY", {
      value: false,
      configurable: true,
    })
    try {
      await printDaemonUrl(
        makeState({ remote: false, addresses: ["192.168.1.10"] }),
        output,
      )
    } finally {
      Object.defineProperty(process.stdout, "isTTY", {
        value: original,
        configurable: true,
      })
    }
    const text = output.mock.calls.map((call: string[]) => call[0]!).join("")
    expect(text).not.toContain("192.168.1.10")
    expect(text).not.toContain("Emulator (LAN)")
  })
})

describe("printStopComplete", () => {
  const originalIsTTY = process.stdout.isTTY
  beforeEach(() => {
    introMock.mockClear()
    outroMock.mockClear()
    cancelMock.mockClear()
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    })
  })
  afterEach(() => {
    Object.defineProperty(process.stdout, "isTTY", {
      value: originalIsTTY,
      configurable: true,
    })
  })

  it("calls outro on clean stop (port free)", () => {
    printStopComplete(true)
    expect(outroMock).toHaveBeenCalledWith("✓ Sireno Deck stopped")
  })

  it("calls cancel when port still bound", () => {
    printStopComplete(false)
    expect(cancelMock).toHaveBeenCalledWith(
      expect.stringContaining("port 52937 is still bound"),
    )
  })
})

describe("printRestartComplete / printRestartFailed", () => {
  const originalIsTTY = process.stdout.isTTY
  beforeEach(() => {
    outroMock.mockClear()
    cancelMock.mockClear()
    Object.defineProperty(process.stdout, "isTTY", {
      value: true,
      configurable: true,
    })
  })
  afterEach(() => {
    Object.defineProperty(process.stdout, "isTTY", {
      value: originalIsTTY,
      configurable: true,
    })
  })

  it("printRestartComplete calls outro", () => {
    printRestartComplete()
    expect(outroMock).toHaveBeenCalledWith("✓ Sireno Deck restarted")
  })

  it("printRestartFailed calls cancel with error message", () => {
    printRestartFailed(new Error("timeout"))
    expect(cancelMock).toHaveBeenCalledWith(expect.stringContaining("timeout"))
  })
})

describe("printAddonCheckResults", () => {
  beforeEach(() => {
    logMock.info.mockClear()
    logMock.warn.mockClear()
  })

  it("writes nothing when outcomes array is empty", () => {
    printAddonCheckResults([])
    expect(logMock.info).not.toHaveBeenCalled()
    expect(logMock.warn).not.toHaveBeenCalled()
  })

  it("logs available checks via log.info", () => {
    printAddonCheckResults([
      { addonName: "media", checkName: "playerctl", available: true },
    ])
    expect(logMock.info).toHaveBeenCalledWith(
      expect.stringContaining("media/playerctl"),
    )
  })

  it("logs failing checks via log.warn with reason", () => {
    printAddonCheckResults([
      {
        addonName: "media",
        checkName: "playerctl",
        available: false,
        reason: "install playerctl",
      },
    ])
    expect(logMock.warn).toHaveBeenCalledWith(
      expect.stringContaining("media/playerctl"),
    )
    expect(logMock.warn).toHaveBeenCalledWith(
      expect.stringContaining("install playerctl"),
    )
  })

  it("logs each outcome independently", () => {
    printAddonCheckResults([
      { addonName: "media", checkName: "playerctl", available: true },
      {
        addonName: "media",
        checkName: "wpctl",
        available: false,
        reason: "missing",
      },
    ])
    expect(logMock.info).toHaveBeenCalledWith(
      expect.stringContaining("media/playerctl"),
    )
    expect(logMock.warn).toHaveBeenCalledWith(
      expect.stringContaining("media/wpctl"),
    )
    expect(logMock.warn).toHaveBeenCalledWith(
      expect.stringContaining("missing"),
    )
  })
})
