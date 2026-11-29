import { describe, expect, it, vi } from "vitest"
import { createCalendarRuntime as createRuntime } from "../runtime.js"
import { globalService, manifest } from "../index.js"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const values = new Map<string, string>()
const credentials = {
  availability: async () => "available" as const,
  get: async (key: string) =>
    values.get(key) ?? (key === "calendar.storage-key" ? undefined : "refresh"),
  set: async (key: string, value: string) => {
    values.set(key, value)
  },
  delete: async (key: string) => {
    values.delete(key)
  },
}
const createCalendarRuntime = (options: Parameters<typeof createRuntime>[0]) =>
  createRuntime({ credentials, ...options })

describe("calendar runtime", () => {
  it("discovers calendars, persists toggles, and suppresses disabled events and alarms", async () => {
    const directory = await mkdtemp(join(tmpdir(), "calendar-selection-"))
    const now = Date.parse("2026-11-05T12:00:00Z")
    const config = {
      providers: [
        {
          type: "google",
          id: "work",
          clientId: "client",
          calendarIds: ["selected"],
        },
      ],
      alarms: { enabled: true, offsetsMinutes: [0] },
    }
    const provider = (instance: { id: string; calendarIds: string[] }) => ({
      instanceId: instance.id,
      listCalendars: async () => [
        { id: "selected", name: "Selected" },
        { id: "other", name: "Other" },
      ],
      fetchEvents: async () =>
        instance.calendarIds.map((calendarId) => ({
          identity: {
            providerInstanceId: instance.id,
            calendarId,
            eventId: "e",
            occurrenceId: "e",
          },
          title: calendarId,
          status: "confirmed" as const,
          time: {
            kind: "timed" as const,
            start: "2026-11-05T12:00:00Z",
            end: "2026-11-05T13:00:00Z",
          },
        })),
    })
    let runtime = createCalendarRuntime({
      config,
      dataDirectory: directory,
      now: () => now,
      provider,
    })
    try {
      await runtime.start()
      await runtime.refresh()
      expect(runtime.snapshot().calendars).toEqual([
        expect.objectContaining({ id: "selected", enabled: true }),
        expect.objectContaining({ id: "other", enabled: false }),
      ])
      expect(runtime.snapshot().events.map((event) => event.title)).toEqual([
        "selected",
      ])
      expect(runtime.snapshot().alarm?.title).toBe("selected")
      await runtime.setCalendarEnabled("work", "selected", false)
      expect(runtime.snapshot().events).toEqual([])
      expect(runtime.snapshot().alarm).toBeUndefined()
      await runtime.setCalendarEnabled("work", "other", true)
      expect(runtime.snapshot().events.map((event) => event.title)).toEqual([
        "other",
      ])
      await runtime.dispose()
      runtime = createCalendarRuntime({
        config,
        dataDirectory: directory,
        now: () => now,
        provider,
      })
      await runtime.start()
      await runtime.refresh()
      expect(
        runtime.snapshot().calendars.map(({ id, enabled }) => [id, enabled]),
      ).toEqual([
        ["selected", false],
        ["other", true],
      ])
      expect(runtime.snapshot().events.map((event) => event.title)).toEqual([
        "other",
      ])
    } finally {
      await runtime.dispose()
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("uses the calendar name for an untitled alarm", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-11-05T12:00:00Z"))
    const directory = await mkdtemp(join(tmpdir(), "calendar-untitled-"))
    const runtime = createCalendarRuntime({
      dataDirectory: directory,
      config: {
        alarms: { enabled: true, offsetsMinutes: [0] },
        providers: [
          { type: "google", id: "one", clientId: "client", calendarIds: ["c"] },
        ],
      },
      provider: () => ({
        instanceId: "one",
        fetchEvents: async () => [
          {
            identity: {
              providerInstanceId: "one",
              calendarId: "c",
              eventId: "e",
              occurrenceId: "e",
            },
            title: "  ",
            calendarName: "Work",
            status: "confirmed" as const,
            time: {
              kind: "timed" as const,
              start: "2026-11-05T12:00:00Z",
              end: "2026-11-05T13:00:00Z",
            },
          },
        ],
      }),
    })
    try {
      await runtime.start()
      await runtime.refresh()
      expect(runtime.snapshot().alarm?.title).toBe("Work")
    } finally {
      await runtime.dispose()
      vi.useRealTimers()
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("uses calendar names for untitled events and prefers event colors", async () => {
    const runtime = createCalendarRuntime({
      config: {
        providers: [
          {
            type: "google",
            id: "one",
            clientId: "client",
            calendarIds: ["work"],
            calendarColors: { work: "#111111" },
          },
        ],
      },
      now: () => Date.parse("2026-11-05T12:00:00Z"),
      provider: () => ({
        instanceId: "one",
        fetchEvents: async () => [
          {
            identity: {
              providerInstanceId: "one",
              calendarId: "work",
              eventId: "e",
              occurrenceId: "e",
            },
            title: "",
            calendarName: "Feverup",
            calendarColor: "#aa55cc",
            eventColor: "#ffff00",
            status: "confirmed" as const,
            time: {
              kind: "timed" as const,
              start: "2026-11-05T14:00:00Z",
              end: "2026-11-05T15:00:00Z",
            },
          },
        ],
      }),
    })
    await runtime.refresh()
    expect(runtime.snapshot().events[0]).toMatchObject({
      title: "Feverup",
      calendar: "Feverup",
      color: "#ffff00",
    })
  })
  it("opens an event's safe calendar link on tap and stays put without one", async () => {
    const dispatch = vi.fn().mockResolvedValue(undefined)
    const navigateToDeck = vi.fn()
    const select = vi.fn().mockReturnValue(true)
    const url = vi
      .fn()
      .mockReturnValueOnce(
        "https://calendar.google.com/calendar/event?eid=example",
      )
      .mockReturnValueOnce(undefined)
    const ctx = {
      config: { slot: 2 },
      methods: { "calendar:selectEvent": select, "calendar:selectedUrl": url },
      coreMethods: { dispatch, navigateToDeck },
    }
    await manifest.buttonTypes["calendar:event"].service.onTap(ctx)
    expect(select).toHaveBeenCalledWith(2)
    expect(dispatch).toHaveBeenCalledWith(
      "url://https://calendar.google.com/calendar/event?eid=example",
    )
    expect(navigateToDeck).not.toHaveBeenCalled()
    await manifest.buttonTypes["calendar:event"].service.onTap(ctx)
    expect(navigateToDeck).not.toHaveBeenCalled()
    expect(dispatch).toHaveBeenCalledTimes(1)
  })
  it("hides ended events while retaining ongoing and upcoming events", async () => {
    const makeEvent = (id: string, start: string, end: string) => ({
      identity: {
        providerInstanceId: "one",
        calendarId: "work",
        eventId: id,
        occurrenceId: id,
      },
      title: id,
      status: "confirmed" as const,
      time: { kind: "timed" as const, start, end },
    })
    const now = Date.parse("2026-11-05T12:00:00Z")
    const runtime = createCalendarRuntime({
      config: {
        providers: [
          {
            type: "google",
            id: "one",
            clientId: "client",
            calendarIds: ["work"],
          },
        ],
      },
      now: () => now,
      provider: () => ({
        instanceId: "one",
        fetchEvents: async () => [
          makeEvent("ended", "2026-11-05T10:00:00Z", "2026-11-05T11:00:00Z"),
          makeEvent("ongoing", "2026-11-05T11:00:00Z", "2026-11-05T13:00:00Z"),
          makeEvent("upcoming", "2026-11-05T14:00:00Z", "2026-11-05T15:00:00Z"),
        ],
      }),
    })
    await runtime.refresh()
    expect(runtime.snapshot().events.map((event) => event.title)).toEqual([
      "ongoing",
      "upcoming",
    ])
  })
  it("uses the calendar timezone and exclusive end date for all-day events", async () => {
    const makeEvent = (
      id: string,
      startDate: string,
      endDateExclusive: string,
    ) => ({
      identity: {
        providerInstanceId: "one",
        calendarId: "work",
        eventId: id,
        occurrenceId: id,
      },
      title: id,
      status: "confirmed" as const,
      time: {
        kind: "all-day" as const,
        startDate,
        endDateExclusive,
        timeZone: "America/Los_Angeles",
      },
    })
    const runtime = createCalendarRuntime({
      config: {
        providers: [
          {
            type: "google",
            id: "one",
            clientId: "client",
            calendarIds: ["work"],
          },
        ],
      },
      now: () => Date.parse("2026-11-05T07:30:00Z"),
      provider: () => ({
        instanceId: "one",
        fetchEvents: async () => [
          makeEvent("ended", "2026-11-03", "2026-11-04"),
          makeEvent("today", "2026-11-04", "2026-11-05"),
        ],
      }),
    })
    await runtime.refresh()
    expect(runtime.snapshot().events.map((event) => event.title)).toEqual([
      "today",
    ])
  })
  it("drops previously active provider reminders at startup when they are no longer enabled", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-11-05T12:00:00Z"))
    const directory = await mkdtemp(join(tmpdir(), "calendar-reminders-"))
    const event = {
      identity: {
        providerInstanceId: "one",
        calendarId: "c",
        eventId: "e",
        occurrenceId: "e",
      },
      title: "Meeting",
      status: "confirmed" as const,
      time: {
        kind: "timed" as const,
        start: "2026-11-06T12:00:00Z",
        end: "2026-11-06T13:00:00Z",
      },
      notificationReminders: [-1440],
    }
    const config = {
      providers: [
        { type: "google", id: "one", clientId: "client", calendarIds: ["c"] },
      ],
    }
    const provider = () => ({
      instanceId: "one",
      fetchEvents: async () => [event],
    })
    try {
      const first = createCalendarRuntime({
        config: { ...config, useCalendarReminders: true },
        dataDirectory: directory,
        provider,
      })
      await first.start()
      await first.refresh()
      expect(first.snapshot().alarm?.title).toBe("Meeting")
      await first.dispose()
      const onAlert = vi.fn()
      const second = createCalendarRuntime({
        config,
        dataDirectory: directory,
        provider,
        onAlert,
      })
      await second.start()
      expect(second.snapshot().alarm).toBeUndefined()
      expect(onAlert).not.toHaveBeenCalled()
      await second.dispose()
    } finally {
      vi.useRealTimers()
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("rebuilds generated decks on the first poll even when events did not change", async () => {
    const directory = await mkdtemp(join(tmpdir(), "calendar-first-deck-"))
    const requestDeckRebuild = vi.fn()
    try {
      await globalService.onLoad({
        publish: () => {},
        credentials,
        requestDeckRebuild,
        getDataDirectory: async () => directory,
      })
      await globalService.pollers[0]!.poll()
      expect(requestDeckRebuild).toHaveBeenCalledOnce()
      await globalService.pollers[0]!.poll()
      expect(requestDeckRebuild).toHaveBeenCalledOnce()
    } finally {
      await globalService.onUnload()
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("reports loading until the initial calendar refresh finishes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "calendar-loading-"))
    const publish = vi.fn()
    try {
      await globalService.onLoad({
        publish,
        credentials,
        getDataDirectory: async () => directory,
      })
      expect(publish).toHaveBeenLastCalledWith(
        expect.objectContaining({ loading: true }),
      )
      const first = await globalService.pollers[0]!.poll()
      expect(first).toMatchObject({ loading: false })
    } finally {
      await globalService.onUnload()
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("keeps loading and retries the initial poll when startup has not finished", async () => {
    const directory = await mkdtemp(join(tmpdir(), "calendar-startup-race-"))
    let unblock!: (directory: string) => void
    const waiting = new Promise<string>((resolve) => {
      unblock = resolve
    })
    const poll = vi.fn(async () => {
      await globalService.pollers[0]!.poll()
    })
    const starting = globalService.onLoad({
      publish: () => {},
      credentials,
      poll,
      getDataDirectory: () => waiting,
    })
    try {
      expect(await globalService.pollers[0]!.poll()).toMatchObject({
        loading: true,
      })
      unblock(directory)
      await starting
      expect(poll).toHaveBeenCalledWith("state")
      expect(await globalService.pollers[0]!.poll()).toMatchObject({
        loading: false,
      })
    } finally {
      unblock(directory)
      await starting
      await globalService.onUnload()
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("requests events from the start of today for the daily count", async () => {
    const now = new Date(2026, 10, 7, 15, 30)
    const provider = vi.fn(
      (_instance: unknown, _from: string, _to: string) => ({
        instanceId: "one",
        fetchEvents: async () => [],
      }),
    )
    const runtime = createCalendarRuntime({
      config: {
        providers: [
          {
            type: "google",
            id: "one",
            clientId: "client",
            calendarIds: ["work"],
          },
        ],
      },
      now: () => now.getTime(),
      provider,
    })
    await runtime.refresh()
    const midnight = new Date(now)
    midnight.setHours(0, 0, 0, 0)
    expect(provider.mock.calls[0]?.[1]).toBe(midnight.toISOString())
  })
  it("sorts offset timestamps chronologically and keeps unsafe links out of state", async () => {
    const makeEvent = (id: string, start: string, externalUrl: string) => ({
      identity: {
        providerInstanceId: "one",
        calendarId: "work",
        eventId: id,
        occurrenceId: id,
      },
      title: id,
      status: "confirmed" as const,
      time: { kind: "timed" as const, start, end: "2026-11-06T15:00:00Z" },
      externalUrl,
    })
    const runtime = createCalendarRuntime({
      config: {
        providers: [
          {
            type: "google",
            id: "one",
            clientId: "client",
            calendarIds: ["work"],
            calendarColors: { work: "#aabbcc" },
          },
        ],
      },
      now: () => Date.parse("2026-11-05T00:00:00Z"),
      provider: () => ({
        instanceId: "one",
        fetchEvents: async () => [
          makeEvent(
            "later",
            "2026-11-06T10:00:00-05:00",
            "javascript:alert(1)",
          ),
          makeEvent(
            "earlier",
            "2026-11-06T12:00:00Z",
            "https://example.com/private",
          ),
        ],
      }),
    })
    await runtime.refresh()
    expect(runtime.snapshot().events[0]?.color).toBe("#aabbcc")
    expect(runtime.snapshot().events.map((event) => event.title)).toEqual([
      "earlier",
      "later",
    ])
    expect(runtime.nextUrl()).toBe("https://example.com/private")
    runtime.selectEvent(1)
    expect(runtime.selectedUrl()).toBeUndefined()
    expect(runtime.snapshot().detail?.hasLink).toBe(false)
    expect(JSON.stringify(runtime.snapshot())).not.toContain(
      "https://example.com/private",
    )
  })
  it.each(["back", "hold"])(
    "interrupts for an alarm and releases after %s",
    async (action) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date("2026-11-05T12:00:00Z"))
      const directory = await mkdtemp(join(tmpdir(), "calendar-interrupt-"))
      const release = vi.fn()
      const showModal = vi.fn(
        (_id: string, _options?: { onOk?: () => void | Promise<void> }) =>
          release,
      )
      const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async (input) =>
          String(input).includes("oauth2.googleapis.com")
            ? Response.json({ access_token: "token" })
            : Response.json({
                items: [
                  {
                    id: "event",
                    summary: "Meeting",
                    start: { dateTime: "2026-11-05T12:00:00Z" },
                    end: { dateTime: "2026-11-05T13:00:00Z" },
                    reminders: {
                      useDefault: false,
                      overrides: [{ method: "popup", minutes: 0 }],
                    },
                  },
                ],
              }),
        )
      try {
        await globalService.onLoad(
          {
            publish: () => {},
            showModal,
            getDataDirectory: async () => directory,
            credentials,
          },
          {
            alarms: { enabled: true, offsetsMinutes: [0] },
            providers: [
              {
                type: "google",
                id: "one",
                clientId: "client",
                calendarIds: ["c"],
              },
            ],
          },
        )
        await globalService.pollers[0]!.poll()
        expect(showModal).toHaveBeenCalledWith("calendar:alarm", {
          onOk: expect.any(Function),
        })
        if (action === "back") await showModal.mock.calls[0]?.[1]?.onOk?.()
        else
          await manifest.buttonTypes["calendar:alarm-dismiss"].service.onTap({
            methods: {
              "calendar:dismissAll": globalService.methods.dismissAll,
            },
          })
        expect(release).toHaveBeenCalledOnce()
      } finally {
        await globalService.onUnload()
        fetch.mockRestore()
        vi.useRealTimers()
        await rm(directory, { recursive: true, force: true })
      }
    },
  )
  it("dispatches alarm action buttons to their respective methods", async () => {
    const dismissAll = vi.fn()
    const snooze = vi.fn()
    await manifest.buttonTypes["calendar:alarm-dismiss"].service.onTap({
      methods: { "calendar:dismissAll": dismissAll },
    })
    await manifest.buttonTypes["calendar:alarm-snooze"].service.onTap({
      methods: { "calendar:snooze": snooze },
    })
    expect(dismissAll).toHaveBeenCalledOnce()
    expect(snooze).toHaveBeenCalledOnce()
    const dismissButton = manifest.buttonTypes["calendar:alarm-dismiss"].service
    const snoozeButton = manifest.buttonTypes["calendar:alarm-snooze"].service
    expect(dismissButton.gestureHandlers).toContain("hold")
    expect(snoozeButton.gestureHandlers).toContain("hold")
    await dismissButton.onHold?.({
      methods: { "calendar:dismissAll": dismissAll },
    })
    await snoozeButton.onHold?.({ methods: { "calendar:snooze": snooze } })
    expect(dismissAll).toHaveBeenCalledTimes(2)
    expect(snooze).toHaveBeenCalledTimes(2)
    expect(
      manifest.buttonTypes["calendar:alarm-bell"].service,
    ).not.toHaveProperty("onTap")
  })
  it("persists snoozes across restart and dismisses the recovered alarm", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-11-05T12:00:00Z"))
    const directory = await mkdtemp(join(tmpdir(), "calendar-alarm-"))
    const event = {
      identity: {
        providerInstanceId: "one",
        calendarId: "c",
        eventId: "e",
        occurrenceId: "e",
      },
      title: "Meeting",
      status: "confirmed" as const,
      time: {
        kind: "timed" as const,
        start: "2026-11-05T12:00:00Z",
        end: "2026-11-05T13:00:00Z",
      },
      notificationReminders: [0],
    }
    const options = {
      config: {
        alarms: { enabled: true, offsetsMinutes: [0] },
        providers: [
          { type: "google", id: "one", clientId: "client", calendarIds: ["c"] },
        ],
      },
      dataDirectory: directory,
      provider: () => ({ instanceId: "one", fetchEvents: async () => [event] }),
    }
    try {
      const first = createCalendarRuntime(options)
      await first.start()
      await first.refresh()
      expect(first.snapshot().alarm?.title).toBe("Meeting")
      await first.snooze()
      expect(first.snapshot().alarm).toBeUndefined()
      await first.dispose()
      const second = createCalendarRuntime(options)
      await second.start()
      await second.refresh()
      expect(second.snapshot().alarm).toBeUndefined()
      await vi.advanceTimersByTimeAsync(300_000)
      await second.refresh()
      expect(second.snapshot().alarm?.title).toBe("Meeting")
      await second.dismissAll()
      expect(second.snapshot().alarm).toBeUndefined()
      await second.dispose()
    } finally {
      vi.useRealTimers()
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("does not persist events and retains only alarm metadata after an offline restart", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-11-05T12:00:00Z"))
    const directory = await mkdtemp(join(tmpdir(), "calendar-offline-"))
    const event = {
      identity: {
        providerInstanceId: "one",
        calendarId: "c",
        eventId: "e",
        occurrenceId: "e",
      },
      title: "Meeting",
      status: "confirmed" as const,
      time: {
        kind: "timed" as const,
        start: "2026-11-05T12:00:00Z",
        end: "2026-11-05T13:00:00Z",
      },
      notificationReminders: [0],
    }
    const config = {
      alarms: { enabled: true, offsetsMinutes: [0] },
      providers: [
        { type: "google", id: "one", clientId: "client", calendarIds: ["c"] },
      ],
    }
    try {
      const first = createCalendarRuntime({
        config,
        dataDirectory: directory,
        provider: () => ({
          instanceId: "one",
          fetchEvents: async () => [event],
        }),
      })
      await first.start()
      await first.refresh()
      await first.snooze()
      await first.dispose()
      const path = join(directory, "provider-snapshots-v1.json")
      await expect(readFile(path, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      })
      const second = createCalendarRuntime({
        config,
        dataDirectory: directory,
        provider: () => ({
          instanceId: "one",
          fetchEvents: async () => {
            throw new Error("offline")
          },
        }),
      })
      await second.start()
      await second.refresh()
      await expect(readFile(path, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      })
      expect(second.snapshot().providers).toEqual([
        { name: "one", status: "unavailable" },
      ])
      expect(second.snapshot().events).toEqual([])
      expect(second.snapshot().alarm).toBeUndefined()
      await vi.advanceTimersByTimeAsync(300_000)
      await second.dispose()
      expect(second.snapshot().alarm?.title).toBe("Calendar reminder")
    } finally {
      vi.useRealTimers()
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("removes obsolete event snapshots even if malformed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "calendar-corrupt-"))
    const path = join(directory, "provider-snapshots-v1.json")
    try {
      await writeFile(path, "not json")
      const runtime = createCalendarRuntime({
        config: {},
        dataDirectory: directory,
      })
      await runtime.start()
      await runtime.dispose()
      await expect(readFile(path, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("removes the legacy event cache without deleting other local files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "calendar-cache-migration-"))
    const cache = join(directory, "provider-snapshots-v1.json")
    const unrelated = join(directory, "unrelated.json")
    const runtime = createCalendarRuntime({
      config: {},
      dataDirectory: directory,
    })
    try {
      await writeFile(
        cache,
        JSON.stringify({
          version: 1,
          providers: [{ events: [{ title: "synthetic private event" }] }],
        }),
      )
      await writeFile(unrelated, "keep")
      await runtime.start()
      await expect(readFile(cache, "utf8")).rejects.toMatchObject({
        code: "ENOENT",
      })
      expect(await readFile(unrelated, "utf8")).toBe("keep")
    } finally {
      await runtime.dispose()
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("encrypts the stored reminder metadata when a credential store is available", async () => {
    const directory = await mkdtemp(join(tmpdir(), "calendar-encrypted-"))
    const values = new Map<string, string>()
    const credentials = {
      availability: async () => "available" as const,
      get: async (name: string) => values.get(name),
      set: async (name: string, value: string) => {
        values.set(name, value)
      },
      delete: async () => {},
    }
    const runtime = createCalendarRuntime({
      config: {
        alarms: { enabled: true, offsetsMinutes: [0] },
        providers: [
          {
            type: "google",
            id: "one",
            clientId: "client",
            calendarIds: ["c"],
          },
        ],
      },
      dataDirectory: directory,
      credentials,
      provider: () => ({
        instanceId: "one",
        fetchEvents: async () => [
          {
            identity: {
              providerInstanceId: "one",
              calendarId: "c",
              eventId: "synthetic-private-id",
              occurrenceId: "synthetic-private-id",
            },
            title: "Synthetic private meeting",
            status: "confirmed" as const,
            time: {
              kind: "timed" as const,
              start: "2026-11-06T12:00:00Z",
              end: "2026-11-06T13:00:00Z",
            },
            notificationReminders: [0],
          },
        ],
      }),
    })
    try {
      await runtime.start()
      await runtime.refresh()
      await runtime.dispose()
      const raw = await readFile(join(directory, "alarms-v1.json"), "utf8")
      expect(raw).not.toContain("synthetic-private-id")
      expect(raw).not.toContain("Synthetic private meeting")
      expect(JSON.parse(raw)).toMatchObject({ alg: "aes-256-gcm" })
      expect(values.size).toBeGreaterThan(0)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("removes snapshots for accounts no longer configured", async () => {
    const directory = await mkdtemp(join(tmpdir(), "calendar-removed-"))
    const config = {
      providers: [
        { type: "google", id: "one", clientId: "client", calendarIds: ["c"] },
      ],
    }
    try {
      const first = createCalendarRuntime({
        config,
        dataDirectory: directory,
        provider: () => ({ instanceId: "one", fetchEvents: async () => [] }),
      })
      await first.start()
      await first.refresh()
      await first.dispose()
      const second = createCalendarRuntime({
        config: {},
        dataDirectory: directory,
      })
      await second.start()
      await second.dispose()
      await expect(
        readFile(join(directory, "provider-snapshots-v1.json"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
  it("refreshes accounts independently and retains stale events without exposing credentials", async () => {
    const event = {
      identity: {
        providerInstanceId: "one",
        calendarId: "c",
        eventId: "e",
        occurrenceId: "e",
      },
      title: "Meeting",
      time: {
        kind: "timed" as const,
        start: "2026-11-05T12:00:00Z",
        end: "2026-11-05T13:00:00Z",
      },
      status: "confirmed" as const,
    }
    const fetchEvents = vi
      .fn()
      .mockResolvedValueOnce([event])
      .mockRejectedValueOnce(new Error("secret token"))
    const runtime = createCalendarRuntime({
      config: {
        providers: [
          {
            type: "google",
            id: "one",
            name: "Work",
            clientId: "client",
            calendarIds: ["c"],
          },
        ],
      },
      provider: () => ({ instanceId: "one", fetchEvents }),
      now: () => Date.parse("2026-11-05T10:00:00Z"),
    })
    await runtime.refresh()
    expect(runtime.snapshot().events[0]?.title).toBe("Meeting")
    await runtime.refresh()
    expect(runtime.snapshot().providers).toEqual([
      { name: "Work", status: "stale" },
    ])
    expect(JSON.stringify(runtime.snapshot())).not.toContain("secret token")
    expect(runtime.snapshot().events[0]?.title).toBe("Meeting")
  })

  it("opens the calendar deck on tap and the next event on hold", async () => {
    const publish = vi.fn()
    const requestDeckRebuild = vi.fn()
    const directory = await mkdtemp(join(tmpdir(), "calendar-service-"))
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = String(input)
        if (url.includes("oauth2.googleapis.com"))
          return Response.json({ access_token: "private-access" })
        if (url.includes("users/me/calendarList"))
          return Response.json({
            items: [
              { id: "primary", summary: "primary" },
              { id: "other", summary: "Other" },
            ],
          })
        return Response.json({
          items: [
            {
              id: "event",
              summary: "Planning",
              location: "Office",
              htmlLink: "https://calendar.google.com/event?x=1%3Btouch%20file",
              start: { dateTime: "2026-11-05T12:00:00Z" },
              end: { dateTime: "2026-11-05T13:00:00Z" },
            },
          ],
        })
      })
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-11-05T10:00:00Z"))
    try {
      await globalService.onLoad(
        {
          publish,
          requestDeckRebuild,
          getDataDirectory: async () => directory,
          credentials,
        },
        {
          providers: [
            {
              type: "google",
              id: "work",
              clientId: "client",
              calendarIds: ["primary"],
            },
          ],
        },
      )
      const state = await globalService.pollers[0]!.poll()
      expect(state.events[0]?.title).toBe("Planning")
      expect(requestDeckRebuild).toHaveBeenCalledOnce()
      const navigateToDeck = vi.fn()
      manifest.buttonTypes["calendar:upcoming"].service.onTap({
        coreMethods: { navigateToDeck },
      })
      expect(navigateToDeck).toHaveBeenCalledWith({ id: "calendar:deck" })
      const eventDispatch = vi.fn(async () => {})
      await manifest.buttonTypes["calendar:event"].service.onTap({
        config: { slot: 0 },
        methods: {
          "calendar:selectEvent": globalService.methods.selectEvent,
          "calendar:selectedUrl": globalService.methods.selectedUrl,
        },
        coreMethods: { dispatch: eventDispatch },
      })
      expect(navigateToDeck).toHaveBeenCalledTimes(1)
      expect(eventDispatch).toHaveBeenCalledWith(
        "url://https://calendar.google.com/event?x=1%3Btouch%20file",
      )
      expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({
          detail: expect.objectContaining({
            title: "Planning",
            location: "Office",
            calendar: "primary",
          }),
        }),
      )
      const dispatch = vi.fn(async () => {})
      await manifest.buttonTypes["calendar:upcoming"].service.onHold({
        methods: { "calendar:nextUrl": globalService.methods.nextUrl },
        coreMethods: { dispatch },
      })
      expect(dispatch).toHaveBeenCalledWith(
        "url://https://calendar.google.com/event?x=1%3Btouch%20file",
      )
      await manifest.buttonTypes["calendar:detail"].service.onHold({
        methods: { "calendar:selectedUrl": globalService.methods.selectedUrl },
        coreMethods: { dispatch },
      })
      expect(dispatch).toHaveBeenCalledWith(
        "url://https://calendar.google.com/event?x=1%3Btouch%20file",
      )
      await globalService.pollers[0]!.poll()
      expect(requestDeckRebuild).toHaveBeenCalledOnce()
      expect(state.calendars).toEqual([
        expect.objectContaining({ id: "primary", enabled: true }),
        expect.objectContaining({ id: "other", enabled: false }),
      ])
      const settingsDeck = manifest.decks[0]!.createDecks({ keyCount: 6 })[
        "calendar:settings"
      ]!
      expect(
        settingsDeck.buttons.filter(
          (button) => button.type === "calendar:setting",
        ),
      ).toHaveLength(2)
      await manifest.buttonTypes["calendar:setting"].service.onTap({
        config: { instanceId: "work", calendarId: "primary" },
        methods: {
          "calendar:toggleCalendar": globalService.methods.toggleCalendar,
        },
      })
      expect(publish).toHaveBeenLastCalledWith(
        expect.objectContaining({
          events: [],
          calendars: [
            expect.objectContaining({ id: "primary", enabled: false }),
            expect.anything(),
          ],
        }),
      )
      expect(JSON.stringify(publish.mock.calls)).not.toContain("private-")
    } finally {
      await globalService.onUnload()
      fetch.mockRestore()
      vi.useRealTimers()
      await rm(directory, { recursive: true, force: true })
    }
  })
})
