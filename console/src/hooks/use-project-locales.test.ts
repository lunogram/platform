import { describe, expect, it, vi } from "vitest"
import type { Locale } from "@/types"
import { withDefaultLocale } from "./use-project-locales"

vi.mock("@/api", () => ({ default: {} }))

const dutch = { id: "l-nl", key: "nl", label: "Dutch" } as Locale

describe("withDefaultLocale", () => {
    it("adds the project's default locale when it has no locale row", () => {
        expect(withDefaultLocale([dutch], "en")).toEqual([{ key: "en", label: "English" }, dutch])
    })

    it("keeps the locales as they are when the default is among them, ignoring case", () => {
        const locales = [dutch, { id: "l-en", key: "EN", label: "English" } as Locale]
        expect(withDefaultLocale(locales, "en")).toBe(locales)
        expect(withDefaultLocale([dutch], "")).toEqual([dutch])
    })
})
