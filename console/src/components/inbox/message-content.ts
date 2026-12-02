import type { InboxMessage } from "./queries"

/**
 * The headline of an inbox message. Campaign and broadcast emails carry a
 * rendered `subject`; messages created from the generic `{ title, body }`
 * shape carry a `title`.
 */
export function getMessageTitle(message: Pick<InboxMessage, "content">): string {
    const { subject, title } = message.content ?? {}
    if (typeof subject === "string" && subject) return subject
    return typeof title === "string" ? title : ""
}
