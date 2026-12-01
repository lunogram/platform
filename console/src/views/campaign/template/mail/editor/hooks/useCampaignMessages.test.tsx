import type { ReactNode } from "react"
import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { CampaignContext, ProjectContext, TemplateContext } from "@/contexts"
import type { Campaign, CampaignMessages, Locale, Project, Template } from "@/types"
import { useCampaignMessages } from "./useCampaignMessages"

const updateCampaign = vi.hoisted(() => vi.fn())
vi.mock("../../../../queries", () => ({
    useUpdateCampaign: () => ({ mutateAsync: updateCampaign }),
}))

const locales = [
    { id: "l-en", key: "en", label: "English" },
    { id: "l-nl", key: "nl", label: "Dutch" },
] as Locale[]
vi.mock("@/hooks/use-project-locales", () => ({ useProjectLocales: () => locales }))

const toastError = vi.hoisted(() => vi.fn())
vi.mock("sonner", () => ({ toast: { error: toastError } }))

const project = { id: "project-1", locale: "en" } as Project
const template = { id: "template-en", type: "email", locale: "en", data: {} } as unknown as Template
const previewProps = {}

// The campaign as the query has it; tests change it and rerender to refetch.
let campaign: Campaign

function wrapper({ children }: { children: ReactNode }) {
    return (
        <ProjectContext.Provider value={[project, () => {}]}>
            <CampaignContext.Provider value={[campaign, () => {}]}>
                <TemplateContext.Provider value={[template, () => {}]}>
                    {children}
                </TemplateContext.Provider>
            </CampaignContext.Provider>
        </ProjectContext.Provider>
    )
}

function withMessages(messages: CampaignMessages): Campaign {
    return { id: "campaign-1", templates: [template], messages } as unknown as Campaign
}

function renderMessages() {
    return renderHook(() => useCampaignMessages({ code: "", previewProps }), { wrapper })
}

beforeEach(() => {
    updateCampaign.mockReset()
    updateCampaign.mockResolvedValue({})
    toastError.mockReset()
})

describe("useCampaignMessages", () => {
    it("sends nothing for messages when no locale was edited", async () => {
        campaign = withMessages({ en: { subject: "Hi" } })
        const { result, rerender } = renderMessages()

        // Someone else saved newer translations meanwhile.
        campaign = withMessages({ en: { subject: "Hi there" }, nl: { subject: "Hoi" } })
        rerender()

        await act(async () => {
            expect(await result.current.save()).toEqual({ ok: true })
        })
        expect(updateCampaign).not.toHaveBeenCalled()
    })

    it("follows refetched messages for locales not edited and saves edits over them", async () => {
        campaign = withMessages({ en: { subject: "Hi" }, nl: { subject: "Hoi" } })
        const { result, rerender } = renderMessages()

        act(() => result.current.handleMessagesJsonChange('{"subject": "Hello"}'))
        campaign = withMessages({ en: { subject: "Hi" }, nl: { subject: "Hallo" } })
        rerender()

        act(() => result.current.setPreviewLocale("nl"))
        expect(JSON.parse(result.current.messagesJson)).toEqual({ subject: "Hallo" })

        await act(async () => {
            expect(await result.current.save()).toEqual({ ok: true })
        })
        expect(updateCampaign).toHaveBeenCalledWith({
            messages: { nl: { subject: "Hallo" }, en: { subject: "Hello" } },
        })
    })

    it("blocks saving a key that is text in one locale and a group in another", async () => {
        campaign = withMessages({ en: { event: "Event" } })
        const { result } = renderMessages()

        act(() => result.current.setPreviewLocale("nl"))
        act(() => result.current.handleMessagesJsonChange('{"event": {"cta": "Open"}}'))
        expect(result.current.messagesError).toBe(
            '"event" is text in en but a group in nl ("event.cta")',
        )

        await act(async () => {
            expect(await result.current.save()).toEqual({ ok: false, reason: "failed" })
        })
        expect(updateCampaign).not.toHaveBeenCalled()
        expect(toastError).toHaveBeenCalled()
    })

    it("renders with the resolved, nested messages, also through the ref", () => {
        campaign = withMessages({
            en: { "event.cta": "Open", subject: "Hi" },
            nl: { subject: "Hoi" },
        })
        const { result } = renderMessages()

        act(() => result.current.setPreviewLocale("nl"))
        const expected = {
            locale: "nl",
            messages: { event: { cta: "Open" }, subject: "Hoi" },
        }
        expect(result.current.renderProps).toEqual(expected)
        expect(result.current.renderPropsRef.current).toEqual(expected)
    })
})
