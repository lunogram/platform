/**
 * Campaign messages: a campaign's strings by key and then by locale key.
 *
 * These helpers implement the contract every renderer shares (the Go sender
 * and each TypeScript copy): which locales to try, which string each key
 * resolves to, and how `{path}` placeholders are filled. Keep them identical
 * to the other implementations.
 */
import { cloneElement, isValidElement, type ReactElement } from "react"
import type { CampaignMessages } from "@/types"

/** The values `t` fills placeholders from before falling back to the props. */
export type MessageVars = Record<string, unknown>

/**
 * A filled message: a string, or the string's parts when a placeholder was
 * filled with a React element, so the result can be rendered in JSX.
 */
export type FormattedMessage = string | Array<string | ReactElement>

/** Looks up a message and fills its placeholders. A missing key returns the key. */
export type Translate = (key: string, vars?: MessageVars) => FormattedMessage

/** Message keys are lowercase words, grouped with dots (`footer.line`). */
export const MESSAGE_KEY_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/

const PLACEHOLDER_PATTERN = /\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\}/g

function hasOwn(obj: object, key: string): boolean {
    return Object.prototype.hasOwnProperty.call(obj, key)
}

/** @returns whether two locale keys are the same, ignoring case. */
export function sameLocale(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase()
}

/** @returns the language of a locale key: `nl` for `nl-BE`. */
export function baseLocale(locale: string): string {
    const dash = locale.indexOf("-")
    return dash === -1 ? locale : locale.slice(0, dash)
}

/**
 * @returns the locales to try, in order, for a wanted locale: the locale, its
 * language, the project's default locale and its language, without duplicates.
 * Without a wanted locale the chain starts at the default.
 */
export function localeChain(wanted: string | null | undefined, defaultLocale: string): string[] {
    const candidates = wanted
        ? [wanted, baseLocale(wanted), defaultLocale, baseLocale(defaultLocale)]
        : [defaultLocale, baseLocale(defaultLocale)]
    const chain: string[] = []
    for (const locale of candidates) {
        if (locale && !chain.some((l) => sameLocale(l, locale))) {
            chain.push(locale)
        }
    }
    return chain
}

/**
 * @returns the first locale of the chain the project has (as the project
 * spells it), else the chain's first locale.
 */
export function resolveLocale(chain: string[], projectLocales: string[]): string {
    for (const locale of chain) {
        const match = projectLocales.find((l) => sameLocale(l, locale))
        if (match) return match
    }
    return chain[0] ?? ""
}

/**
 * @returns each key's text for the first locale of the chain it has. Keys
 * without any of the chain's locales are left out.
 */
export function resolveMessages(
    messages: CampaignMessages,
    chain: string[],
): Record<string, string> {
    const resolved: Record<string, string> = {}
    for (const [key, byLocale] of Object.entries(messages)) {
        if (!byLocale || typeof byLocale !== "object") continue
        const locales = Object.keys(byLocale)
        for (const locale of chain) {
            const match = locales.find((l) => sameLocale(l, locale))
            if (match !== undefined && typeof byLocale[match] === "string") {
                resolved[key] = byLocale[match]
                break
            }
        }
    }
    return resolved
}

/** @returns the value at a dotted path, or undefined when any step is missing. */
function lookupPath(context: unknown, path: string): unknown {
    let value = context
    for (const part of path.split(".")) {
        if (value === null || typeof value !== "object" || !hasOwn(value, part)) {
            return undefined
        }
        value = (value as Record<string, unknown>)[part]
    }
    return value
}

/**
 * @returns the text with its `{path}` placeholders filled: from `vars` when the
 * name is one of its keys, else from the dotted path in `context`. Missing
 * values become "". When any value is a React element, the result is the
 * list of parts with each element keyed.
 */
export function formatMessage(
    text: string,
    vars: MessageVars | undefined,
    context: unknown,
): FormattedMessage {
    const parts: Array<string | ReactElement> = []
    let hasElement = false
    let last = 0
    for (const match of text.matchAll(PLACEHOLDER_PATTERN)) {
        const name = match[1]
        const value = vars && hasOwn(vars, name) ? vars[name] : lookupPath(context, name)
        parts.push(text.slice(last, match.index))
        if (isValidElement(value)) {
            hasElement = true
            parts.push(cloneElement(value, { key: `t-${parts.length}` }))
        } else {
            parts.push(value === null || value === undefined ? "" : String(value))
        }
        last = match.index + match[0].length
    }
    parts.push(text.slice(last))

    if (!hasElement) return parts.join("")
    return parts.filter((part) => part !== "")
}

/**
 * @returns the template's `t`: it looks a key up in the resolved messages and
 * fills its placeholders from the given vars, then from the template props.
 */
export function createTranslator(messages: Record<string, string>, context: unknown): Translate {
    return (key, vars) => {
        const text = hasOwn(messages, key) ? messages[key] : undefined
        if (typeof text !== "string") return key
        return formatMessage(text, vars, context)
    }
}
