import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { CampaignContext, ProjectContext, TemplateContext } from "@/contexts"
import { projectLocalesQuery } from "@/hooks/use-project-locales"
import type { Campaign, CampaignMessages, Locale, Project, Template } from "@/types"
import type { SaveResult } from "../../../contexts"
import { useCampaignMessages } from "./useCampaignMessages"

const updateCampaign = vi.hoisted(() => vi.fn())
vi.mock("../../../../queries", () => ({
    useUpdateCampaign: () => ({ mutateAsync: updateCampaign }),
}))

// The project's locales come from the query cache seeded below, never the API.
vi.mock("@/api", () => ({ default: { locales: { search: vi.fn() } } }))

const toastError = vi.hoisted(() => vi.fn())
vi.mock("sonner", () => ({ toast: { error: toastError } }))

const english = { id: "l-en", key: "en", label: "English" } as Locale
const dutch = { id: "l-nl", key: "nl", label: "Dutch" } as Locale
const project = { id: "project-1", locale: "en" } as Project
const template = { id: "template-en", type: "email", locale: "en", data: {} } as unknown as Template

// The campaign as the query has it; tests change it and rerender to refetch.
let campaign: Campaign
let queryClient: QueryClient

function wrapper({ children }: { children: ReactNode }) {
    return (
        <QueryClientProvider client={queryClient}>
            <ProjectContext.Provider value={[project, () => {}]}>
                <CampaignContext.Provider value={[campaign, () => {}]}>
                    <TemplateContext.Provider value={[template, () => {}]}>
                        {children}
                    </TemplateContext.Provider>
                </CampaignContext.Provider>
            </ProjectContext.Provider>
        </QueryClientProvider>
    )
}

function withMessages(messages: CampaignMessages): Campaign {
    return { id: "campaign-1", templates: [template], messages } as unknown as Campaign
}

function withLocales(locales: Locale[]) {
    queryClient.setQueryData(projectLocalesQuery(project.id).queryKey, locales)
}

function renderMessages(previewProps: Record<string, unknown> = {}) {
    return renderHook(() => useCampaignMessages({ code: "", previewProps }), { wrapper })
}

beforeEach(() => {
    queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
    withLocales([english, dutch])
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

    it("retires saved drafts, so a later refetch shows through", async () => {
        campaign = withMessages({ en: { subject: "Hi" } })
        const { result, rerender } = renderMessages()

        act(() => result.current.handleMessagesJsonChange('{"subject": "Hello"}'))
        await act(async () => {
            expect(await result.current.save()).toEqual({ ok: true })
        })
        expect(updateCampaign).toHaveBeenCalledWith({ messages: { en: { subject: "Hello" } } })

        campaign = withMessages({ en: { subject: "Hello again" } })
        rerender()
        expect(JSON.parse(result.current.messagesJson)).toEqual({ subject: "Hello again" })
    })

    it("retires drafts that match the stored messages without sending them", async () => {
        campaign = withMessages({ en: { subject: "Hi" } })
        const { result, rerender } = renderMessages()

        act(() => result.current.handleMessagesJsonChange('{"subject": "Hi"}'))
        await act(async () => {
            expect(await result.current.save()).toEqual({ ok: true })
        })
        expect(updateCampaign).not.toHaveBeenCalled()

        campaign = withMessages({ en: { subject: "Hello" } })
        rerender()
        expect(JSON.parse(result.current.messagesJson)).toEqual({ subject: "Hello" })
    })

    it("keeps a draft edited while the save was in flight", async () => {
        campaign = withMessages({ en: { subject: "Hi" } })
        const { result, rerender } = renderMessages()
        // The console's TS lib predates Promise.withResolvers.
        let finish: (value: unknown) => void = () => {}
        updateCampaign.mockReturnValue(new Promise((resolve) => (finish = resolve)))

        act(() => result.current.handleMessagesJsonChange('{"subject": "Hello"}'))
        let saving: Promise<SaveResult> = Promise.resolve({ ok: true })
        act(() => {
            saving = result.current.save()
        })
        act(() => result.current.handleMessagesJsonChange('{"subject": "Hello there"}'))
        await act(async () => {
            finish({})
            await saving
        })

        campaign = withMessages({ en: { subject: "Hello" } })
        rerender()
        expect(JSON.parse(result.current.messagesJson)).toEqual({ subject: "Hello there" })
    })

    it("counts the project's default locale as available without a locale row", () => {
        withLocales([dutch])
        campaign = withMessages({ en: { subject: "Hi" }, nl: { subject: "Hoi" } })
        const { result } = renderMessages({ user: { locale: "fr" } })

        expect(result.current.projectLocales.map((l) => l.key)).toEqual(["en", "nl"])
        expect(result.current.renderProps).toMatchObject({
            locale: "en",
            messages: { subject: "Hi" },
        })
        expect(result.current.messagesLocale).toBe("en")

        act(() => result.current.setPreviewLocale("nl"))
        expect(result.current.projectLocales.map((l) => l.key)).toEqual(["en", "nl"])
        expect(result.current.renderProps).toMatchObject({ locale: "nl" })
    })
})
