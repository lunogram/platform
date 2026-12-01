import {
    flattenMessages,
    isPlainObject,
    localeChain,
    messagesForLocale,
    placeholderNames,
    sameLocale,
    type FlattenedMessages,
} from "@/lib/messages"
import type { CampaignMessages, LocaleMessages } from "@/types"

/**
 * @returns one locale's messages in the JSON text, nested groups and dotted
 * keys flattened to dotted keys, or why they aren't valid messages.
 */
export function parseLocaleMessages(json: string, locale: string): FlattenedMessages {
    let value: unknown
    try {
        value = JSON.parse(json)
    } catch (err) {
        return { messages: null, error: err instanceof Error ? err.message : String(err) }
    }
    if (!isPlainObject(value)) {
        return { messages: null, error: "Expected an object of message keys to text or groups" }
    }
    return flattenMessages(value, locale)
}

/**
 * @returns the messages with a locale's strings replaced, under the given
 * spelling of the locale key. A locale without strings is dropped.
 */
export function setLocaleMessages(
    messages: CampaignMessages,
    locale: string,
    byKey: LocaleMessages,
): CampaignMessages {
    const next: CampaignMessages = {}
    for (const [l, strings] of Object.entries(messages)) {
        if (!sameLocale(l, locale)) next[l] = strings
    }
    if (Object.keys(byKey).length > 0) next[locale] = byKey
    return next
}

/**
 * @returns whether two messages maps hold the same texts, whatever their key
 * order. A locale without strings counts as absent.
 */
export function sameMessages(a: CampaignMessages, b: CampaignMessages): boolean {
    const filled = (messages: CampaignMessages) =>
        Object.keys(messages).filter((locale) => Object.keys(messages[locale]).length > 0)
    const locales = filled(a)
    if (locales.length !== filled(b).length) return false
    return locales.every((locale) => {
        const x = a[locale]
        const y = b[locale]
        if (!y) return false
        const keys = Object.keys(x)
        return keys.length === Object.keys(y).length && keys.every((key) => x[key] === y[key])
    })
}

/**
 * @returns why the campaign's messages as a whole can't be saved, or null:
 * two locale keys that differ only in case, or a key that is text in one
 * locale and a group in another (templates see the messages nested, so the
 * two can't both exist). Mirrors the API's checks across locales.
 */
export function findMessagesConflict(messages: CampaignMessages): string | null {
    const seen = new Map<string, string>()
    for (const locale of Object.keys(messages)) {
        const other = seen.get(locale.toLowerCase())
        if (other !== undefined) {
            return `Locales "${other}" and "${locale}" are the same locale`
        }
        seen.set(locale.toLowerCase(), locale)
    }

    // The first locale defining each key, then every key's group prefixes.
    const textIn = new Map<string, string>()
    for (const [locale, byKey] of Object.entries(messages)) {
        for (const key of Object.keys(byKey)) {
            if (!textIn.has(key)) textIn.set(key, locale)
        }
    }
    for (const [key, groupLocale] of textIn) {
        const parts = key.split(".")
        for (let i = 1; i < parts.length; i++) {
            const prefix = parts.slice(0, i).join(".")
            const textLocale = textIn.get(prefix)
            if (textLocale !== undefined) {
                return `"${prefix}" is text in ${textLocale} but a group in ${groupLocale} ("${key}")`
            }
        }
    }
    return null
}

/** @returns the keys passed as a string literal to `t(...)` in the code. */
export function translatedKeys(code: string): Set<string> {
    const keys = new Set<string>()
    for (const match of code.matchAll(/\bt\(\s*(["'])([^"'\\\n]+)\1/g)) {
        keys.add(match[2])
    }
    return keys
}

/**
 * @returns the paths read as `messages.<path>` in the texts (Liquid fields,
 * code), optional chaining (`messages?.event?.cta`) included.
 */
export function referencedMessagePaths(texts: string[]): Set<string> {
    const paths = new Set<string>()
    for (const text of texts) {
        for (const match of text.matchAll(
            /\bmessages\??\.([A-Za-z_][A-Za-z0-9_]*(?:\??\.[A-Za-z0-9_]+)*)/g,
        )) {
            paths.add(match[1].replaceAll("?", ""))
        }
    }
    return paths
}

/** @returns whether a `messages.<path>` reference reads the key: the key itself, its group, or into it. */
function pathUsesKey(path: string, key: string): boolean {
    return path === key || key.startsWith(`${path}.`) || path.startsWith(`${key}.`)
}

export interface MessageIssues {
    /**
     * Keys other locales have but this one doesn't, with the locale the
     * preview falls back to, or null when no locale of the chain has the key.
     */
    missingKeys: Array<{ key: string; fallback: string | null }>
    /** Keys translated or `messages.<path>`s referenced that no locale defines. */
    undefinedKeys: string[]
    /** The locale's keys nothing translates or references. */
    unusedKeys: string[]
    /** The locale's keys whose placeholders differ from the same key in other locales. */
    placeholderMismatches: Array<{ key: string; locales: string[] }>
}

interface FindMessageIssuesOptions {
    /** The locale being edited, as stored in the messages. */
    locale: string
    /** The project's default locale, the last stop of the fallback chain. */
    defaultLocale: string
    /** The template code being edited. */
    code: string
    /** Other texts that may use keys: Liquid fields and the campaign's other templates. */
    references: string[]
}

/** @returns what's wrong with, or worth knowing about, one locale of the campaign's messages. */
export function findMessageIssues(
    messages: CampaignMessages,
    { locale, defaultLocale, code, references }: FindMessageIssuesOptions,
): MessageIssues {
    const own = messagesForLocale(messages, locale) ?? {}
    const keys = Object.keys(own)
    const others = Object.entries(messages).filter(([l]) => !sameLocale(l, locale))
    const definedKeys = new Set(Object.values(messages).flatMap((byKey) => Object.keys(byKey)))

    const texts = [code, ...references]
    const usedKeys = translatedKeys(texts.join("\n"))
    const paths = referencedMessagePaths(texts)
    const isUsed = (key: string) =>
        usedKeys.has(key) || [...paths].some((path) => pathUsesKey(path, key))

    const fallbacks = localeChain(locale, defaultLocale).filter((l) => !sameLocale(l, locale))
    const missingKeys: MessageIssues["missingKeys"] = []
    for (const key of new Set(others.flatMap(([, byKey]) => Object.keys(byKey)))) {
        if (Object.hasOwn(own, key)) continue
        const fallback = fallbacks.find((l) => {
            const byKey = messagesForLocale(messages, l)
            return byKey !== undefined && Object.hasOwn(byKey, key)
        })
        missingKeys.push({ key, fallback: fallback ?? null })
    }

    const placeholderMismatches: MessageIssues["placeholderMismatches"] = []
    for (const key of keys) {
        const names = placeholderNames(own[key])
        const locales = others
            .filter(([, byKey]) => Object.hasOwn(byKey, key))
            .filter(([, byKey]) => {
                const theirs = placeholderNames(byKey[key])
                return theirs.size !== names.size || [...names].some((name) => !theirs.has(name))
            })
            .map(([l]) => l)
        if (locales.length > 0) placeholderMismatches.push({ key, locales })
    }

    return {
        missingKeys,
        undefinedKeys: [
            ...[...usedKeys].filter((key) => !definedKeys.has(key)),
            ...[...paths].filter(
                (path) =>
                    !usedKeys.has(path) && ![...definedKeys].some((key) => pathUsesKey(path, key)),
            ),
        ],
        unusedKeys: keys.filter((key) => !isUsed(key)),
        placeholderMismatches,
    }
}

/** @returns whether there is anything to report. */
export function hasMessageIssues(issues: MessageIssues): boolean {
    return Object.values(issues).some((list) => list.length > 0)
}
