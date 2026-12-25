// The panel <-> worker contract, declared once: panel/app.js and src/worker.ts both read it.

/** One calendar event as it appears in the local JSON file (`~/.orca-calendar/events.json` or `ORCA_CALENDAR_DATA_DIR`). */
export type CalendarEvent = {
  /** Local calendar day, `YYYY-MM-DD`. */
  date: string
  title: string
  /** Optional short label shown beside the title, such as 生日 or 直播. */
  tag?: string
  /** Optional one-line label for the month grid; the panel shows it instead of the full title. */
  short?: string
  /** Optional inclusive last day for a multi-day event, `YYYY-MM-DD` (legacy `end`/`endDate` also accepted). */
  last?: string
  /** Optional per-event color override, `#rrggbb`. */
  color?: string
}

export type CalendarCategory = {
  /** Category display name, trimmed, 1..60 characters. */
  name: string
  /** Category default color, `#rrggbb`. */
  color: string
}

declare module 'orca' {
  interface PluginRequests {
    /** Re-reads the events file on every call; an unreadable or broken file answers an empty list. */
    'calendar.events': { output: { events: CalendarEvent[] } }
    /** Saved custom categories persisted in the plugin's own storage. */
    'calendar.categories': { output: { categories: CalendarCategory[] } }
    /** Creates or updates a saved custom category with its default color. */
    'calendar.saveCategory': { input: CalendarCategory; output: { categories: CalendarCategory[] } }
    /** Deletes a saved category and safely migrates manual events using it to a fallback category. */
    'calendar.deleteCategory': {
      input: { name: string; fallbackName?: string; fallbackColor?: string }
      output: { categories: CalendarCategory[]; updatedEvents: number }
    }
  }
}

