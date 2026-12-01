/**
 * Campaign messages: a campaign's strings by locale key and then by key.
 *
 * These helpers implement the contract every renderer shares (the Go sender
 * and each TypeScript copy): which locales to try, which string each key
 * resolves to, how nested groups map to dotted keys, and how `{path}`
 * placeholders are filled. Keep them identical to the other implementations.
 */
import { cloneElement, isValidElement, type ReactElement } from "react"
import type { CampaignMessages, LocaleMessages, NestedMessages } from "@/types"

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

/** @returns whether the value is an object that isn't an array (a JSON object). */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Sets an own property, even one named like a prototype property (`__proto__`). */
function defineOwn(obj: object, key: string, value: unknown): void {
    Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true })
}

export type FlattenedMessages =
    | { messages: LocaleMessages; error: null }
    | { messages: null; error: string }

/**
 * @returns one locale's messages with nested groups joined into dotted keys
 * (`{ event: { cta } }` to `event.cta`), or the first reason they can't be:
 * an empty key at any level (`""`, `"a..b"`), a value that is neither text
 * nor a group, a key that isn't a valid message key, a key defined twice, or
 * a key that is both a message and a group. Empty groups are dropped. Errors
 * name the locale and the key.
 */
export function flattenMessages(group: Record<string, unknown>, locale: string): FlattenedMessages {
    const flat: LocaleMessages = {}

    // prefix is null at the top level, so an empty top-level key isn't lost.
    function walk(prefix: string | null, current: Record<string, unknown>): string | null {
        for (const [name, value] of Object.entries(current)) {
            const key = prefix === null ? name : `${prefix}.${name}`
            if (name.split(".").includes("")) {
                return `${locale}: "${key}" has an empty key`
            } else if (isPlainObject(value)) {
                const error = walk(key, value)
                if (error !== null) return error
            } else if (typeof value !== "string") {
                return `${locale}: "${key}" must be text or a group of messages`
            } else if (!MESSAGE_KEY_PATTERN.test(key)) {
                return `${locale}: "${key}" isn't a valid key (use lowercase letters, digits and _, grouped with dots)`
            } else if (hasOwn(flat, key)) {
                return `${locale}: "${key}" is defined twice`
            } else {
                flat[key] = value
            }
        }
        return null
    }

    const error = walk(null, group)
    if (error !== null) return { messages: null, error }

    for (const key of Object.keys(flat)) {
        const parts = key.split(".")
        for (let i = 1; i < parts.length; i++) {
            const prefix = parts.slice(0, i).join(".")
            if (hasOwn(flat, prefix)) {
                return {
                    messages: null,
                    error: `${locale}: "${prefix}" is both a message and a group`,
                }
            }
        }
    }
    return { messages: flat, error: null }
}

/**
 * @returns the messages with their dotted keys nested into groups, keys sorted
 * at each level: the inverse of {@link flattenMessages}. Like the Go
 * `UnflattenMessages`, a key beneath one that is text (which valid messages
 * never have) is left out, so the result never mixes a string and a group.
 */
export function unflattenMessages(flat: LocaleMessages): NestedMessages {
    const nested: NestedMessages = {}
    keys: for (const key of Object.keys(flat).sort()) {
        const parts = key.split(".")
        let group = nested
        for (const part of parts.slice(0, -1)) {
            if (!hasOwn(group, part)) defineOwn(group, part, {})
            const next = group[part]
            if (typeof next === "string") continue keys
            group = next
        }
        const leaf = parts[parts.length - 1]
        if (!hasOwn(group, leaf)) defineOwn(group, leaf, flat[key])
    }
    return nested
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
 * language, the project's default locale and its language, trimmed and without
 * duplicates. Without a wanted locale the chain starts at the default.
 */
export function localeChain(wanted: string | null | undefined, defaultLocale: string): string[] {
    const want = wanted?.trim() ?? ""
    const fallback = defaultLocale.trim()
    const candidates = [want, baseLocale(want), fallback, baseLocale(fallback)]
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
 * @returns the strings stored for a locale, matching its key case-insensitively,
 * or undefined when the messages don't have the locale.
 */
export function messagesForLocale(
    messages: CampaignMessages,
    locale: string,
): LocaleMessages | undefined {
    const match = Object.keys(messages).find((l) => sameLocale(l, locale))
    const byKey = match === undefined ? undefined : messages[match]
    return byKey && typeof byKey === "object" ? byKey : undefined
}

/**
 * @returns each key's text from the first locale of the chain that has it.
 * Keys none of the chain's locales have are left out.
 */
export function resolveMessages(messages: CampaignMessages, chain: string[]): LocaleMessages {
    const resolved: LocaleMessages = {}
    for (const locale of chain) {
        const byKey = messagesForLocale(messages, locale)
        if (!byKey) continue
        for (const [key, text] of Object.entries(byKey)) {
            if (typeof text === "string" && !hasOwn(resolved, key)) {
                resolved[key] = text
            }
        }
    }
    return resolved
}

/** @returns the names of the `{path}` placeholders in a text. */
export function placeholderNames(text: string): Set<string> {
    return new Set(Array.from(text.matchAll(PLACEHOLDER_PATTERN), (match) => match[1]))
}

/**
 * @returns the value at a dotted path through plain objects (not arrays, like
 * the renderer and the Go sender), or undefined when any step is missing.
 */
function lookupPath(context: unknown, path: string): unknown {
    let value = context
    for (const part of path.split(".")) {
        if (!isPlainObject(value) || !hasOwn(value, part)) {
            return undefined
        }
        value = value[part]
    }
    return value
}

/**
 * @returns the text with its `{path}` placeholders filled: from `vars` when the
 * name is one of its keys, else from the dotted path in `context`. Missing and
 * null values, arrays and plain objects become "", like every other renderer;
 * any other value (a number, a Date) becomes its text. When any value is a
 * React element, the result is the list of parts with each element keyed.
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
        } else if (value === null || value === undefined || isComposite(value)) {
            parts.push("")
        } else {
            parts.push(String(value))
        }
        last = match.index + match[0].length
    }
    parts.push(text.slice(last))

    if (!hasElement) return parts.join("")
    return parts.filter((part) => part !== "")
}

/** @returns whether the value is an array or a plain object (prototype Object.prototype or null). */
function isComposite(value: unknown): boolean {
    if (Array.isArray(value)) return true
    if (typeof value !== "object" || value === null) return false
    const proto: unknown = Object.getPrototypeOf(value)
    return proto === Object.prototype || proto === null
}

/**
 * @returns the template's `t`: it looks a dotted key up in the resolved,
 * nested messages and fills its placeholders from the given vars, then from
 * the template props. A missing key or a group returns the key.
 */
export function createTranslator(messages: NestedMessages, context: unknown): Translate {
    return (key, vars) => {
        const text = lookupPath(messages, key)
        if (typeof text !== "string") return key
        return formatMessage(text, vars, context)
    }
}
