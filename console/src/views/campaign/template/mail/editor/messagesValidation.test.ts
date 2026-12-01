import { describe, expect, it } from "vitest"

import {
    findMessageIssues,
    findMessagesConflict,
    parseLocaleMessages,
    sameMessages,
    setLocaleMessages,
} from "./messagesValidation"

describe("parseLocaleMessages", () => {
    it("accepts nested groups and dotted keys, flattened", () => {
        expect(
            parseLocaleMessages(
                '{"subject": "Hi", "event": {"subject": "Hoi", "cta.label": "Open"}, "footer.line": "Bye"}',
                "nl",
            ),
        ).toEqual({
            messages: {
                subject: "Hi",
                "event.subject": "Hoi",
                "event.cta.label": "Open",
                "footer.line": "Bye",
            },
            error: null,
        })
        expect(parseLocaleMessages("{}", "nl").error).toBeNull()
    })

    it("rejects invalid JSON and other shapes", () => {
        expect(parseLocaleMessages("{", "nl").error).not.toBeNull()
        expect(parseLocaleMessages("[]", "nl").error).not.toBeNull()
        expect(parseLocaleMessages('"Hi"', "nl").error).not.toBeNull()
        expect(parseLocaleMessages('{"subject": 1}', "nl").error).toContain('nl: "subject"')
    })

    it("rejects invalid keys, duplicates and keys that are both text and a group", () => {
        expect(parseLocaleMessages('{"Bad-Key": "x"}', "nl").error).toContain('"Bad-Key"')
        expect(
            parseLocaleMessages('{"event": {"cta": "a"}, "event.cta": "b"}', "nl").error,
        ).toContain("twice")
        expect(parseLocaleMessages('{"event": "a", "event.cta": "b"}', "nl").error).toContain(
            "both a message and a group",
        )
    })
})

describe("findMessagesConflict", () => {
    it("accepts locales that agree on what is text and what is a group", () => {
        expect(
            findMessagesConflict({
                en: { subject: "Hi", "event.cta": "Open" },
                nl: { "event.cta": "Open", "event.title": "Titel" },
            }),
        ).toBeNull()
        expect(findMessagesConflict({})).toBeNull()
    })

    it("rejects a key that is text in one locale and a group in another", () => {
        expect(findMessagesConflict({ en: { event: "x" }, nl: { "event.cta": "y" } })).toBe(
            '"event" is text in en but a group in nl ("event.cta")',
        )
        expect(findMessagesConflict({ nl: { "a.b.c": "y" }, en: { "a.b": "x" } })).toBe(
            '"a.b" is text in en but a group in nl ("a.b.c")',
        )
    })

    it("rejects locale keys that differ only in case", () => {
        expect(findMessagesConflict({ en: { a: "1" }, EN: { b: "2" } })).toBe(
            'Locales "en" and "EN" are the same locale',
        )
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
            return <Text>{t("greeting", { name: "x" })} {t('footer.line')} {t("missing")} {messages.nowhere} {messages?.event?.cta}</Text>
        }
    `

    const messages = {
        en: {
            greeting: "Hi {name}",
            "footer.line": "Bye",
            subject: "Welcome {campaign.title}",
            cta: "Open",
            "event.subject": "Welcome to {campaign.title}",
            "event.cta": "Open",
        },
        nl: {
            greeting: "Hoi {naam}",
            subject: "Welkom {campaign.title}",
            footer_other: "x",
            group: "x",
            "event.subject": "Welkom bij {title}",
        },
        "nl-BE": { only_be: "x" },
    }

    const issues = findMessageIssues(messages, {
        locale: "NL",
        defaultLocale: "en",
        code,
        references: [
            "{{ messages.subject }}",
            "{% if messages.group %}",
            "{{ messages.event.subject }}",
            "{% if messages.event %}",
        ],
    })

    it("reports keys other locales have, with the locale they fall back to", () => {
        expect(issues.missingKeys).toEqual([
            { key: "footer.line", fallback: "en" },
            { key: "cta", fallback: "en" },
            { key: "event.cta", fallback: "en" },
            { key: "only_be", fallback: null },
        ])
    })

    it("reports keys and paths the template uses that no locale defines, not groups", () => {
        expect(issues.undefinedKeys).toEqual(["missing", "nowhere"])
    })

    it("reports the locale's keys neither translated nor referenced", () => {
        expect(issues.unusedKeys).toEqual(["footer_other"])
    })

    it("reports keys whose placeholders differ from other locales", () => {
        expect(issues.placeholderMismatches).toEqual([
            { key: "greeting", locales: ["en"] },
            { key: "event.subject", locales: ["en"] },
        ])
    })

    it("treats a locale the messages don't have as empty", () => {
        const fr = findMessageIssues(messages, {
            locale: "fr",
            defaultLocale: "en",
            code: "",
            references: [],
        })
        expect(fr.missingKeys).toContainEqual({ key: "event.subject", fallback: "en" })
        expect(fr.missingKeys).toContainEqual({ key: "group", fallback: null })
        expect(fr.unusedKeys).toEqual([])
    })
})
