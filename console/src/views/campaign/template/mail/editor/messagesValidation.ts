import { MESSAGE_KEY_PATTERN, sameLocale } from "@/lib/messages"
import type { CampaignMessages } from "@/types"

export type ParsedMessages =
    | { messages: CampaignMessages; error: null }
    | { messages: null; error: string }

/**
 * @returns the messages in the JSON text, or why it isn't a messages map:
 * an object of keys, each an object of locale keys to text.
 */
export function parseMessages(json: string): ParsedMessages {
    let value: unknown
    try {
        value = JSON.parse(json)
    } catch (err) {
        return { messages: null, error: err instanceof Error ? err.message : String(err) }
    }
    if (!isPlainObject(value)) {
        return { messages: null, error: "Expected an object of message keys" }
    }
    for (const [key, byLocale] of Object.entries(value)) {
        if (!isPlainObject(byLocale)) {
            return { messages: null, error: `"${key}" must be an object of locale keys to text` }
        }
        for (const [locale, text] of Object.entries(byLocale)) {
            if (typeof text !== "string") {
                return { messages: null, error: `"${key}.${locale}" must be a string` }
            }
        }
    }
    return { messages: value as CampaignMessages, error: null }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** @returns whether two messages maps hold the same texts, whatever their key order. */
export function sameMessages(a: CampaignMessages, b: CampaignMessages): boolean {
    const keys = Object.keys(a)
    if (keys.length !== Object.keys(b).length) return false
    return keys.every((key) => {
        const x = a[key]
        const y = b[key]
        if (!y) return false
        const locales = Object.keys(x)
        return (
            locales.length === Object.keys(y).length &&
            locales.every((locale) => x[locale] === y[locale])
        )
    })
}

/** @returns the keys passed as a string literal to `t(...)` in the code. */
export function translatedKeys(code: string): Set<string> {
    const keys = new Set<string>()
    for (const match of code.matchAll(/\bt\(\s*(["'])([^"'\\\n]+)\1/g)) {
        keys.add(match[2])
    }
    return keys
}

/** @returns the paths read as `messages.<path>` in the texts (Liquid fields, code). */
export function referencedMessagePaths(texts: string[]): Set<string> {
    const paths = new Set<string>()
    for (const text of texts) {
        for (const match of text.matchAll(
            /\bmessages\.([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)/g,
        )) {
            paths.add(match[1])
        }
    }
    return paths
}

export interface MessageIssues {
    /** Keys that don't match the key pattern. */
    invalidKeys: string[]
    /** Locale keys used by messages that the project doesn't have. */
    unknownLocales: string[]
    /** Keys without text for some project locales: those fall back. */
    missingLocales: Array<{ key: string; locales: string[] }>
    /** Keys the code translates that aren't defined. */
    undefinedKeys: string[]
    /** Defined keys nothing translates or references. */
    unusedKeys: string[]
}

interface FindMessageIssuesOptions {
    /** The project's locale keys. */
    projectLocales: string[]
    /** The template code being edited, whose `t("key")` calls must be defined. */
    code: string
    /** Other texts that may use keys: Liquid fields and the campaign's other templates. */
    references: string[]
}

/** @returns what's wrong with, or worth knowing about, the campaign's messages. */
export function findMessageIssues(
    messages: CampaignMessages,
    { projectLocales, code, references }: FindMessageIssuesOptions,
): MessageIssues {
    const keys = Object.keys(messages)
    const usedLocales = new Set(keys.flatMap((key) => Object.keys(messages[key])))
    const codeKeys = translatedKeys(code)
    const allKeys = translatedKeys([code, ...references].join("\n"))
    const paths = referencedMessagePaths([code, ...references])

    // A reference to a group (`messages.footer`) or into a key both use it.
    const isUsed = (key: string) =>
        allKeys.has(key) ||
        [...paths].some(
            (path) => path === key || key.startsWith(`${path}.`) || path.startsWith(`${key}.`),
        )

    return {
        invalidKeys: keys.filter((key) => !MESSAGE_KEY_PATTERN.test(key)),
        unknownLocales: [...usedLocales].filter(
            (locale) => !projectLocales.some((l) => sameLocale(l, locale)),
        ),
        missingLocales:
            projectLocales.length === 0
                ? []
                : keys
                      .map((key) => ({
                          key,
                          locales: projectLocales.filter(
                              (locale) =>
                                  !Object.keys(messages[key]).some((l) => sameLocale(l, locale)),
                          ),
                      }))
                      .filter(({ locales }) => locales.length > 0),
        undefinedKeys: [...codeKeys].filter((key) => !Object.hasOwn(messages, key)),
        unusedKeys: keys.filter((key) => !isUsed(key)),
    }
}

/** @returns whether there is anything to report. */
export function hasMessageIssues(issues: MessageIssues): boolean {
    return Object.values(issues).some((list) => list.length > 0)
}
