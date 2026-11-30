import { describe, expect, it } from "vitest"

import { findMessageIssues, parseMessages, sameMessages } from "./messagesValidation"

describe("parseMessages", () => {
    it("accepts a map of keys to locale texts", () => {
        expect(parseMessages('{"subject": {"en": "Hi"}}')).toEqual({
            messages: { subject: { en: "Hi" } },
            error: null,
        })
        expect(parseMessages("{}").error).toBeNull()
    })

    it("rejects invalid JSON and other shapes", () => {
        expect(parseMessages("{").error).not.toBeNull()
        expect(parseMessages("[]").error).not.toBeNull()
        expect(parseMessages('{"subject": "Hi"}').error).toContain("subject")
        expect(parseMessages('{"subject": {"en": 1}}').error).toContain("subject.en")
    })
})

describe("sameMessages", () => {
    it("ignores key order", () => {
        expect(
            sameMessages({ a: { en: "1", nl: "2" }, b: {} }, { b: {}, a: { nl: "2", en: "1" } }),
        ).toBe(true)
    })

    it("sees changed, added and removed texts", () => {
        expect(sameMessages({ a: { en: "1" } }, { a: { en: "2" } })).toBe(false)
        expect(sameMessages({ a: { en: "1" } }, { a: { en: "1", nl: "1" } })).toBe(false)
        expect(sameMessages({ a: { en: "1" } }, {})).toBe(false)
    })
})

describe("findMessageIssues", () => {
    const code = `
        export default function Email({ t }) {
            return <Text>{t("greeting", { name: "x" })} {t('footer.line')} {t("missing")}</Text>
        }
    `

    const issues = findMessageIssues(
        {
            greeting: { en: "Hi", nl: "Hoi" },
            "footer.line": { en: "Bye" },
            subject: { en: "Welcome", fr: "Bienvenue" },
            "Bad-Key": { en: "x" },
            footer_other: { en: "x" },
            group: { en: "x" },
        },
        {
            projectLocales: ["en", "nl"],
            code,
            references: ["{{ messages.subject }}", "{% if messages.group %}"],
        },
    )

    it("reports keys that don't match the pattern", () => {
        expect(issues.invalidKeys).toEqual(["Bad-Key"])
    })

    it("reports locales the project doesn't have", () => {
        expect(issues.unknownLocales).toEqual(["fr"])
    })

    it("reports keys missing project locales", () => {
        expect(issues.missingLocales).toContainEqual({ key: "footer.line", locales: ["nl"] })
        expect(issues.missingLocales.map((m) => m.key)).not.toContain("greeting")
    })

    it("reports keys the code translates that aren't defined", () => {
        expect(issues.undefinedKeys).toEqual(["missing"])
    })

    it("reports keys neither translated nor referenced", () => {
        expect(issues.unusedKeys).toEqual(["Bad-Key", "footer_other"])
    })
})
