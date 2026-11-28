import EventKit
import Foundation

struct CalendarChoice: Encodable {
    let id: String
    let name: String
    let accountId: String
    let account: String
}

struct CalendarEvent: Encodable {
    let id: String
    let title: String
    let calendarName: String
    let start: String
    let end: String
    let allDay: Bool
    let blocksTime: Bool
}

func reply<T: Encodable>(_ value: T) -> Never {
    do {
        FileHandle.standardOutput.write(try JSONEncoder().encode(value))
        exit(0)
    } catch {
        exit(1)
    }
}

func hasAccess() -> Bool {
    let status = EKEventStore.authorizationStatus(for: .event)
    if #available(macOS 14, *) { return status == .fullAccess }
    return status.rawValue == 3
}

let args = Array(CommandLine.arguments.dropFirst())
let store = EKEventStore()

func listCalendars(granted: Bool, error: Error?) {
    guard granted else {
        reply(["error": "Allow Pocket Pet to access Calendars in System Settings → Privacy & Security → Calendars."])
    }
    store.reset()
    reply(store.calendars(for: .event).map {
        CalendarChoice(id: $0.calendarIdentifier, name: $0.title,
                       accountId: $0.source.sourceIdentifier, account: $0.source.title)
    })
}

switch args.first {
case "calendars":
    if hasAccess() { listCalendars(granted: true, error: nil) }
    if #available(macOS 14, *) {
        store.requestFullAccessToEvents(completion: listCalendars)
    } else {
        store.requestAccess(to: .event, completion: listCalendars)
    }
    dispatchMain()
case "status":
    reply(["authorized": hasAccess()])
case "events":
    guard hasAccess() else {
        reply(["error": "Calendar access is off. Allow Pocket Pet in System Settings → Privacy & Security → Calendars."])
    }
    guard args.count >= 4 else { exit(2) }
    let day = DateFormatter()
    day.locale = Locale(identifier: "en_US_POSIX")
    day.calendar = Calendar(identifier: .gregorian)
    day.dateFormat = "yyyy-MM-dd"
    guard let start = day.date(from: args[1]), let end = day.date(from: args[2]), start < end else { exit(2) }
    let selected = Set(args.dropFirst(3))
    let calendars = store.calendars(for: .event).filter { selected.contains($0.calendarIdentifier) }
    guard !calendars.isEmpty else { reply([CalendarEvent]()) }
    let iso = ISO8601DateFormatter()
    let query = store.predicateForEvents(withStart: start, end: end, calendars: calendars)
    let events = store.events(matching: query).compactMap { event -> CalendarEvent? in
        guard event.status != .canceled,
              event.attendees?.contains(where: { $0.isCurrentUser && $0.participantStatus == .declined }) != true,
              let startDate = event.startDate, let endDate = event.endDate, endDate > startDate else { return nil }
        let start = event.isAllDay ? day.string(from: startDate) : iso.string(from: startDate)
        let end = event.isAllDay ? day.string(from: endDate) : iso.string(from: endDate)
        let id = [event.calendar.calendarIdentifier, event.calendarItemIdentifier, start].joined(separator: ":")
        return CalendarEvent(id: id, title: event.title ?? "Busy", calendarName: event.calendar.title,
                             start: start, end: end, allDay: event.isAllDay, blocksTime: event.availability != .free)
    }
    reply(events)
default:
    exit(2)
}
