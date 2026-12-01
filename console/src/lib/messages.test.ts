import { createElement, isValidElement, type ReactElement } from "react"
import { describe, expect, it } from "vitest"

import {
    baseLocale,
    createTranslator,
    formatMessage,
    localeChain,
    messagesForLocale,
    placeholderNames,
    resolveLocale,
    resolveMessages,
} from "./messages"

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
        { greeting: "Hello {user.name}, {thing}" },
        { user: { name: "Ada" } },
    )

    it("fills the message for a key", () => {
        expect(t("greeting", { thing: "welcome" })).toBe("Hello Ada, welcome")
    })

    it("returns the key when it is missing", () => {
        expect(t("missing.key")).toBe("missing.key")
        expect(t("toString")).toBe("toString")
    })
})
