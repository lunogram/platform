import { createElement, isValidElement, type ReactElement } from "react"
import { describe, expect, it } from "vitest"

import {
    baseLocale,
    createTranslator,
    flattenMessages,
    formatMessage,
    localeChain,
    messagesForLocale,
    placeholderNames,
    resolveLocale,
    resolveMessages,
    unflattenMessages,
} from "./messages"

describe("flattenMessages", () => {
    it("joins nested groups and dotted keys into dotted keys", () => {
        expect(
            flattenMessages(
                {
                    subject: "Welcome",
                    event: { subject: "Welcome to {campaign.title}", "cta.label": "Open" },
                    "event.footer": { line: "Bye" },
                    empty: {},
                },
                "en",
            ),
        ).toEqual({
            messages: {
                subject: "Welcome",
                "event.subject": "Welcome to {campaign.title}",
                "event.cta.label": "Open",
                "event.footer.line": "Bye",
            },
            error: null,
        })
        expect(flattenMessages({ group: { empty: {} } }, "en")).toEqual({
            messages: {},
            error: null,
        })
    })

    it("rejects values that are neither text nor a group", () => {
        expect(flattenMessages({ event: { cta: 1 } }, "nl").error).toBe(
            'nl: "event.cta" must be text or a group of messages',
        )
        expect(flattenMessages({ list: ["a"] }, "nl").error).toContain('"list"')
        expect(flattenMessages({ none: null }, "nl").error).toContain('"none"')
    })

    it("rejects keys that aren't valid message keys", () => {
        expect(flattenMessages({ Event: { cta: "x" } }, "nl").error).toContain('nl: "Event.cta"')
        expect(flattenMessages({ __proto__x: "x" }, "nl").error).not.toBeNull()
    })

    it("rejects empty keys at any level, even in groups without messages", () => {
        expect(flattenMessages({ "": { cta: "x" } }, "nl").error).toBe('nl: "" has an empty key')
        expect(flattenMessages({ "": {} }, "nl").error).toBe('nl: "" has an empty key')
        expect(flattenMessages({ event: { "": "x" } }, "nl").error).toBe(
            'nl: "event." has an empty key',
        )
        expect(flattenMessages({ "a..b": "x" }, "nl").error).toBe('nl: "a..b" has an empty key')
        expect(flattenMessages({ "a.": { b: {} } }, "nl").error).toBe('nl: "a." has an empty key')
        expect(flattenMessages({ ".a": "x" }, "nl").error).toBe('nl: ".a" has an empty key')
    })

    it("rejects a key defined twice", () => {
        expect(flattenMessages({ event: { cta: "a" }, "event.cta": "b" }, "nl").error).toBe(
            'nl: "event.cta" is defined twice',
        )
    })

    it("rejects a key that is both a message and a group", () => {
        expect(flattenMessages({ event: "x", "event.cta": "y" }, "nl").error).toBe(
            'nl: "event" is both a message and a group',
        )
        expect(flattenMessages({ "a.b.c": "y", a: { b: "x" } }, "nl").error).toBe(
            'nl: "a.b" is both a message and a group',
        )
    })
})

describe("unflattenMessages", () => {
    it("nests dotted keys into groups, sorted at each level", () => {
        const nested = unflattenMessages({
            "event.subject": "Welcome to",
            subject: "Welcome",
            "event.cta.label": "Open",
        })
        expect(nested).toEqual({
            event: { cta: { label: "Open" }, subject: "Welcome to" },
            subject: "Welcome",
        })
        expect(Object.keys(nested)).toEqual(["event", "subject"])
        expect(Object.keys(nested.event)).toEqual(["cta", "subject"])
    })

    it("is the inverse of flattenMessages", () => {
        const flat = { a: "1", "b.c": "2", "b.d.e": "3" }
        expect(flattenMessages(unflattenMessages(flat), "en").messages).toEqual(flat)
    })

    it("leaves out keys beneath a key that is text, like the Go UnflattenMessages", () => {
        expect(
            unflattenMessages({ event: "x", "event.cta": "y", "event.cta.label": "z", other: "o" }),
        ).toEqual({ event: "x", other: "o" })
    })

    it("keeps prototype-like names as own keys", () => {
        const nested = unflattenMessages({ "a.__proto__": "x", "a.constructor": "y" })
        expect(Object.getPrototypeOf(nested.a)).toBe(Object.prototype)
        expect(JSON.parse(JSON.stringify(nested))).toEqual(
            JSON.parse('{"a": {"__proto__": "x", "constructor": "y"}}'),
        )
    })
})

describe("localeChain", () => {
    it("tries the locale, its language, the default and its language", () => {
        expect(localeChain("nl-BE", "en-US")).toEqual(["nl-BE", "nl", "en-US", "en"])
    })

    it("drops duplicates, ignoring case", () => {
        expect(localeChain("EN", "en")).toEqual(["EN"])
        expect(localeChain("nl", "en")).toEqual(["nl", "en"])
    })

    it("starts at the default without a wanted locale", () => {
        expect(localeChain(undefined, "pt-BR")).toEqual(["pt-BR", "pt"])
        expect(localeChain("", "en")).toEqual(["en"])
    })

    it("trims the locales, like the Go LocaleChain", () => {
        expect(localeChain(" nl-BE ", " en ")).toEqual(["nl-BE", "nl", "en"])
        expect(localeChain("   ", "en")).toEqual(["en"])
    })

    it("takes the part before the first dash as the language", () => {
        expect(baseLocale("zh-Hant-TW")).toBe("zh")
        expect(baseLocale("de")).toBe("de")
    })
})

describe("resolveLocale", () => {
    it("returns the first chain locale the project has, spelled as the project does", () => {
        expect(resolveLocale(["nl-be", "nl", "en"], ["en", "nl"])).toBe("nl")
        expect(resolveLocale(["nl-be", "nl", "en"], ["en", "nl-BE"])).toBe("nl-BE")
    })

    it("falls back to the chain's first locale", () => {
        expect(resolveLocale(["fr", "en"], ["de"])).toBe("fr")
        expect(resolveLocale([], ["de"])).toBe("")
    })
})

describe("resolveMessages", () => {
    const messages = {
        en: { subject: "Welcome", cta: "Open" },
        nl: { subject: "Welkom" },
        de: { legal: "Rechtliches" },
    }

    it("takes each key from the first chain locale that has it, ignoring case", () => {
        expect(resolveMessages(messages, ["NL-be", "NL", "en"])).toEqual({
            subject: "Welkom",
            cta: "Open",
        })
    })

    it("leaves out keys no chain locale has", () => {
        expect(resolveMessages(messages, ["fr"])).toEqual({})
        expect(resolveMessages(messages, ["nl"])).toEqual({ subject: "Welkom" })
    })
})

describe("messagesForLocale", () => {
    it("finds a locale's strings, ignoring case", () => {
        expect(messagesForLocale({ "nl-BE": { a: "1" } }, "NL-be")).toEqual({ a: "1" })
        expect(messagesForLocale({ en: { a: "1" } }, "nl")).toBeUndefined()
    })
})

describe("placeholderNames", () => {
    it("lists the placeholder paths once", () => {
        expect(placeholderNames("{url} {campaign.title} {url} { x } {1a}")).toEqual(
            new Set(["url", "campaign.title"]),
        )
    })
})

describe("formatMessage", () => {
    const context = {
        user: { data: { first_name: "Ada", visits: 3, vip: true, nothing: null } },
        campaign: { title: "Spring" },
    }

    it("fills placeholders from vars, then from the context", () => {
        expect(formatMessage("Hi {name}, {campaign.title}", { name: "Bob" }, context)).toBe(
            "Hi Bob, Spring",
        )
        expect(formatMessage("Hi {user.data.first_name}", undefined, context)).toBe("Hi Ada")
    })

    it("prefers a var over a context path of the same name", () => {
        expect(formatMessage("{campaign}", { campaign: "x" }, context)).toBe("x")
    })

    it("reads placeholder paths through objects only, not arrays", () => {
        const withList = { user: { data: { items: [{ name: "Ada" }] } } }
        expect(formatMessage("[{user.data.items.0.name}]", undefined, withList)).toBe("[]")
        expect(formatMessage("[{user.data.items.length}]", undefined, withList)).toBe("[]")
    })

    it("renders arrays and plain objects as empty strings, other objects as text", () => {
        const withData = { user: { data: { address: { city: "Zwolle" }, tags: ["a", "b"] } } }
        expect(
            formatMessage("[{user.data.address}][{user.data.tags}][{user}]", undefined, withData),
        ).toBe("[][][]")
        expect(
            formatMessage(
                "[{a}][{b}][{c}]",
                { a: { x: 1 }, b: [1, 2], c: Object.create(null) },
                withData,
            ),
        ).toBe("[][][]")
        const date = new Date(Date.UTC(2026, 11, 1))
        expect(formatMessage("[{when}]", { when: date }, withData)).toBe(`[${String(date)}]`)
    })

    it("turns missing and null values into empty strings and primitives into text", () => {
        expect(
            formatMessage(
                "[{user.data.missing}][{user.data.nothing}][{user.data.visits}][{user.data.vip}][{n}]",
                { n: undefined },
                context,
            ),
        ).toBe("[][][3][true][]")
    })

    it("leaves text that isn't a placeholder alone", () => {
        expect(formatMessage("{ spaced } {1abc} {a-b}", undefined, context)).toBe(
            "{ spaced } {1abc} {a-b}",
        )
    })

    it("returns keyed parts when a value is a React element", () => {
        const link = createElement("a", { href: "/prefs" }, "here")
        const parts = formatMessage("Manage {url} or {other}.", { url: link, other: 1 }, context)
        expect(Array.isArray(parts)).toBe(true)
        const list = parts as Array<string | ReactElement>
        expect(list[0]).toBe("Manage ")
        expect(isValidElement(list[1])).toBe(true)
        expect((list[1] as ReactElement).key).not.toBeNull()
        expect((list[1] as ReactElement).props).toEqual({ href: "/prefs", children: "here" })
        expect(list.slice(2)).toEqual([" or ", "1", "."])
    })
})

describe("createTranslator", () => {
    const t = createTranslator(
        { greeting: "Hello {user.name}, {thing}", event: { subject: "Welcome to {title}" } },
        { user: { name: "Ada" } },
    )

    it("fills the message for a key", () => {
        expect(t("greeting", { thing: "welcome" })).toBe("Hello Ada, welcome")
    })

    it("walks dotted keys into groups", () => {
        expect(t("event.subject", { title: "Spring" })).toBe("Welcome to Spring")
    })

    it("returns the key when it is missing or a group", () => {
        expect(t("missing.key")).toBe("missing.key")
        expect(t("toString")).toBe("toString")
        expect(t("event")).toBe("event")
        expect(t("greeting.more")).toBe("greeting.more")
    })
})
