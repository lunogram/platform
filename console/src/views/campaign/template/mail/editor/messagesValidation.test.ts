import { describe, expect, it } from "vitest"

import {
    findMessageIssues,
    parseLocaleMessages,
    sameMessages,
    setLocaleMessages,
} from "./messagesValidation"

describe("parseLocaleMessages", () => {
    it("accepts a map of keys to texts", () => {
        expect(parseLocaleMessages('{"subject": "Hi"}')).toEqual({
            messages: { subject: "Hi" },
            error: null,
        })
        expect(parseLocaleMessages("{}").error).toBeNull()
    })

    it("rejects invalid JSON and other shapes", () => {
        expect(parseLocaleMessages("{").error).not.toBeNull()
        expect(parseLocaleMessages("[]").error).not.toBeNull()
        expect(parseLocaleMessages('"Hi"').error).not.toBeNull()
        expect(parseLocaleMessages('{"subject": {"en": "Hi"}}').error).toContain("subject")
        expect(parseLocaleMessages('{"subject": 1}').error).toContain("subject")
    })
})

describe("setLocaleMessages", () => {
    it("replaces the locale, whatever its case, and keeps the others", () => {
        expect(setLocaleMessages({ EN: { a: "1" }, nl: { a: "2" } }, "en", { b: "3" })).toEqual({
            nl: { a: "2" },
            en: { b: "3" },
        })
    })

    it("drops a locale without strings", () => {
        expect(setLocaleMessages({ en: { a: "1" }, nl: { a: "2" } }, "nl", {})).toEqual({
            en: { a: "1" },
        })
    })
})

describe("sameMessages", () => {
    it("ignores key order and empty locales", () => {
        expect(sameMessages({ en: { a: "1", b: "2" }, nl: {} }, { en: { b: "2", a: "1" } })).toBe(
            true,
        )
    })

    it("sees changed, added and removed texts", () => {
        expect(sameMessages({ en: { a: "1" } }, { en: { a: "2" } })).toBe(false)
        expect(sameMessages({ en: { a: "1" } }, { en: { a: "1" }, nl: { a: "1" } })).toBe(false)
        expect(sameMessages({ en: { a: "1" } }, { en: { a: "1", b: "2" } })).toBe(false)
        expect(sameMessages({ en: { a: "1" } }, {})).toBe(false)
    })
})

describe("findMessageIssues", () => {
    const code = `
        export default function Email({ t, messages }) {
            return <Text>{t("greeting", { name: "x" })} {t('footer.line')} {t("missing")} {messages.nowhere}</Text>
        }
    `

    const messages = {
        en: {
            greeting: "Hi {name}",
            "footer.line": "Bye",
            subject: "Welcome {campaign.title}",
            cta: "Open",
        },
        nl: {
            greeting: "Hoi {naam}",
            subject: "Welkom {campaign.title}",
            "Bad-Key": "x",
            footer_other: "x",
            group: "x",
        },
        "nl-BE": { only_be: "x" },
    }

    const issues = findMessageIssues(messages, {
        locale: "NL",
        defaultLocale: "en",
        code,
        references: ["{{ messages.subject }}", "{% if messages.group %}"],
    })

    it("reports the locale's keys that don't match the pattern", () => {
        expect(issues.invalidKeys).toEqual(["Bad-Key"])
    })

    it("reports keys other locales have, with the locale they fall back to", () => {
        expect(issues.missingKeys).toEqual([
            { key: "footer.line", fallback: "en" },
            { key: "cta", fallback: "en" },
            { key: "only_be", fallback: null },
        ])
    })

    it("reports keys and paths the template uses that no locale defines", () => {
        expect(issues.undefinedKeys).toEqual(["missing", "nowhere"])
    })

    it("reports the locale's keys neither translated nor referenced", () => {
        expect(issues.unusedKeys).toEqual(["Bad-Key", "footer_other"])
    })

    it("reports keys whose placeholders differ from other locales", () => {
        expect(issues.placeholderMismatches).toEqual([{ key: "greeting", locales: ["en"] }])
    })

    it("treats a locale the messages don't have as empty", () => {
        const fr = findMessageIssues(messages, {
            locale: "fr",
            defaultLocale: "en",
            code: "",
            references: [],
        })
        expect(fr.missingKeys).toContainEqual({ key: "greeting", fallback: "en" })
        expect(fr.missingKeys).toContainEqual({ key: "group", fallback: null })
        expect(fr.unusedKeys).toEqual([])
    })
})
