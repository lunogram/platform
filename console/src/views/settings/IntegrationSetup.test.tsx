import { QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createMemoryRouter, RouterProvider } from "react-router"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { ProjectContext } from "@/contexts"
import { queryClient } from "@/lib/query"
import { oapiClient } from "@/oapi/client"
import type { Project } from "@/types"
import IntegrationSetup from "./IntegrationSetup"

const translate = vi.hoisted(
    () => (key: string, fallback?: unknown) => (typeof fallback === "string" ? fallback : key),
)
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: translate }) }))
vi.mock("i18next", () => ({ t: translate }))
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock("@/oapi/client", () => {
    const client = { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), use: vi.fn() }
    return { default: client, oapiClient: client }
})
vi.mock("@/components/icon-mosaic", () => ({ StaggeredMosaic: () => null }))
vi.mock("@/components/sender-identity-list", () => ({ SenderIdentityList: () => null }))

const project = { id: "p1", name: "Acme", locale: "en" } as Project

const resendMeta = {
    type: "resend",
    name: "Resend",
    channels: ["email"],
    schema: { type: "object", properties: [] },
    rate_limit: { limit: 2, interval: "1s", override: true },
    max_rate_limit: 250,
}

const stored = {
    id: "prov-1",
    module: "resend",
    name: "Mail",
    channels: ["email"],
    data: {},
    link_wrap: false,
    rate_limit: { limit: 5, interval: "1s" },
}

function serve(url: string) {
    if (url.endsWith("/providers/meta")) return { data: [resendMeta] }
    if (url.endsWith("/actions/meta")) return { data: [] }
    if (url.endsWith("/providers")) {
        return { data: { results: [stored], total: 1, limit: 100, offset: 0 } }
    }
    if (url.endsWith("/providers/{type}/{providerID}")) return { data: stored }
    return { data: [] }
}

function renderAt(path: string) {
    const router = createMemoryRouter(
        [
            {
                path: "/projects/:projectId/integrations/new/:kind/:module",
                element: <IntegrationSetup />,
            },
            { path: "/projects/:projectId/integrations/:kind/:id", element: <IntegrationSetup /> },
            { path: "*", element: null },
        ],
        { initialEntries: [path] },
    )
    render(
        <QueryClientProvider client={queryClient}>
            <ProjectContext.Provider value={[project, () => {}]}>
                <RouterProvider router={router} />
            </ProjectContext.Provider>
        </QueryClientProvider>,
    )
}

describe("provider rate limit", () => {
    beforeAll(() => {
        Element.prototype.hasPointerCapture = () => false
        Element.prototype.releasePointerCapture = () => {}
        Element.prototype.scrollIntoView = () => {}
        globalThis.ResizeObserver ??= class {
            observe() {}
            unobserve() {}
            disconnect() {}
        } as unknown as typeof ResizeObserver
    })

    beforeEach(() => {
        vi.mocked(oapiClient.GET).mockImplementation(((url: string) =>
            Promise.resolve(serve(url))) as unknown as typeof oapiClient.GET)
        vi.mocked(oapiClient.POST).mockResolvedValue({ data: { id: "prov-2" } } as never)
        vi.mocked(oapiClient.PATCH).mockResolvedValue({ data: stored } as never)
    })

    afterEach(() => {
        queryClient.clear()
        vi.clearAllMocks()
    })

    it("creates a provider that follows the module default", async () => {
        renderAt("/projects/p1/integrations/new/provider/resend")

        const limit = (await screen.findByPlaceholderText("2")) as HTMLInputElement
        expect(limit.value).toBe("")

        const name = document.querySelector<HTMLInputElement>('input[name="name"]')!
        await userEvent.type(name, "Mail")
        await userEvent.click(screen.getByRole("button", { name: "Create Integration" }))

        await waitFor(() => expect(oapiClient.POST).toHaveBeenCalled())
        const [, init] = vi.mocked(oapiClient.POST).mock.calls[0] as unknown as [
            string,
            { body: { rate_limit?: unknown } },
        ]
        expect(init.body.rate_limit).toEqual({ limit: 0, interval: "1s" })
    })

    it("clears a custom limit so the provider follows the default again", async () => {
        renderAt("/projects/p1/integrations/provider/prov-1")

        const limit = (await screen.findByDisplayValue("5")) as HTMLInputElement
        await userEvent.clear(limit)
        await userEvent.click(screen.getByRole("button", { name: "Update Integration" }))

        await waitFor(() => expect(oapiClient.PATCH).toHaveBeenCalled())
        const [, init] = vi.mocked(oapiClient.PATCH).mock.calls[0] as unknown as [
            string,
            { body: { rate_limit?: unknown } },
        ]
        expect(init.body.rate_limit).toEqual({ limit: 0, interval: "1s" })
    })
})
