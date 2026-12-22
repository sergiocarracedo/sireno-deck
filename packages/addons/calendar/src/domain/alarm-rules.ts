import type { CalendarEvent } from "./events.js"

export type AlarmSettings =
  | { readonly enabled: false }
  | { readonly enabled: true; readonly offsetsMinutes: readonly number[] }

/**
 * Calendar settings replace global settings; provider reminders are opt-in.
 * All-day events never alarm: they have no start time to warn about.
 */
export const resolveAlarmOffsets = (
  event: CalendarEvent,
  global: AlarmSettings,
  calendar?: AlarmSettings,
  useCalendarReminders = false,
): readonly number[] => {
  const settings = calendar ?? global
  if (
    !settings.enabled ||
    event.status === "cancelled" ||
    event.time.kind === "all-day"
  )
    return []
  const offsets = [
    ...settings.offsetsMinutes,
    ...(useCalendarReminders ? (event.notificationReminders ?? []) : []),
  ]
  return [...new Set(offsets)].sort((a, b) => a - b)
}
