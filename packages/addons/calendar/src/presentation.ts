import type { CalendarSnapshot } from "./runtime.js"

type Event = CalendarSnapshot["events"][number]

export const localDay = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`

const eventDate = (event: Event): Date =>
  event.time.kind === "timed"
    ? new Date(event.time.start)
    : new Date(`${event.time.startDate}T00:00:00`)

export const eventTimeLabel = (event: Event): string =>
  event.time.kind === "timed"
    ? new Intl.DateTimeFormat(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(eventDate(event))
    : "ALL DAY"

export const agendaEventTimeLabel = (event: Event, now: Date): string => {
  const date = eventDate(event)
  const time = eventTimeLabel(event)
  if (event.day === localDay(now)) return time
  return `${String(date.getDate()).padStart(2, "0")}/${String(date.getMonth() + 1).padStart(2, "0")} ${time}`
}

export const agendaDateLabel = (event: Event, now: Date): string => {
  if (event.day === localDay(now)) return "TODAY"
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  if (event.day === localDay(tomorrow))
    return new Intl.DateTimeFormat("en", { weekday: "short" })
      .format(eventDate(event))
      .toUpperCase()
  const date = eventDate(event)
  return `${String(date.getDate()).padStart(2, "0")}/${String(date.getMonth() + 1).padStart(2, "0")}`
}

export const eventHeading = (event: Event, now: Date): string => {
  const date = eventDate(event)
  if (event.day === localDay(now)) return `TODAY ${eventTimeLabel(event)}`
  const cutoff = new Date(now)
  cutoff.setMonth(cutoff.getMonth() + 2)
  const day = String(date.getDate()).padStart(2, "0")
  const prefix =
    date > cutoff
      ? `${day} ${new Intl.DateTimeFormat(undefined, { month: "short" }).format(date).toUpperCase()}`
      : `${new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(date).toUpperCase()} ${day}`
  return `${prefix} ${eventTimeLabel(event)}`
}

/**
 * The event the agenda button shows as "next". An all-day event only wins when
 * no timed event is still to come on its day; otherwise that timed event shows.
 */
export const nextEvent = <T extends { time: Event["time"] }>(
  events: readonly T[],
  now: Date,
  dayOf: (event: T) => string,
): T | undefined => {
  const today = localDay(now)
  const upcoming = events.filter((event) =>
    event.time.kind === "all-day"
      ? dayOf(event) >= today
      : new Date(event.time.start).getTime() >= now.getTime(),
  )
  const first = upcoming[0]
  if (first?.time.kind !== "all-day") return first
  return (
    upcoming.find(
      (event) => event.time.kind === "timed" && dayOf(event) === dayOf(first),
    ) ?? first
  )
}

export const agendaSummary = (events: readonly Event[], now: Date) => ({
  next: nextEvent(events, now, (event) => event.day),
  today: events.filter((event) => event.day === localDay(now)).length,
})
