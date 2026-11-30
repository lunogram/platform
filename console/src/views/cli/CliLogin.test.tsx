import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createMemoryRouter, RouterProvider } from "react-router"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { oapiClient } from "@/oapi/client"
import CliLogin from "./CliLogin"

const translate = vi.hoisted(
    () => (key: string, fallback?: unknown) => (typeof fallback === "string" ? fallback : key),
)

vi.mock("react-i18next", () => ({
    useTranslation: () => ({ t: translate }),
}))

const toastError = vi.hoisted(() => vi.fn())
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }))

vi.mock("@/oapi/client", () => {
    const client = { GET: vi.fn(), POST: vi.fn(), DELETE: vi.fn(), use: vi.fn() }
    return { default: client, oapiClient: client }
})

const login = {
    user_code: "BDFG-HJKL",
    client_name: "luno on laptop",
    expires_at: "2026-11-30T12:00:00Z",
}

type ProjectPage = { results: { id: string; name: string }[]; total: number }
type Organization = { id: string; name: string; role: string; is_active: boolean }

const oneProject = (): ProjectPage => ({ results: [{ id: "p1", name: "Acme" }], total: 1 })
const oneOrganization = (): Organization[] => [
    { id: "o1", name: "Acme Inc", role: "owner", is_active: true },
]

function renderPage(url: string) {
    const router = createMemoryRouter([{ path: "/cli", element: <CliLogin /> }], {
        initialEntries: [url],
    })
    render(<RouterProvider router={router} />)
}

function mockLoad({
    loginStatus = 200,
    projects = oneProject,
    organizations = oneOrganization,
}: {
    loginStatus?: number
    projects?: (offset: number) => ProjectPage
    organizations?: () => Organization[]
} = {}) {
    vi.mocked(oapiClient.GET).mockImplementation((async (
        path: string,
        init?: { params?: { query?: { offset?: number } } },
    ) => {
        if (path === "/api/admin/projects") {
            return {
                data: projects(init?.params?.query?.offset ?? 0),
                response: { status: 200 },
            }
        }
        if (path === "/api/admin/organizations") {
            return { data: { results: organizations() }, response: { status: 200 } }
        }
        return loginStatus === 200
            ? { data: login, response: { status: 200 } }
            : { error: { detail: "gone" }, response: { status: loginStatus } }
    }) as never)
}

beforeAll(() => {
    // Radix Select uses pointer, scroll and resize APIs that jsdom lacks.
    Element.prototype.hasPointerCapture = () => false
    Element.prototype.releasePointerCapture = () => {}
    Element.prototype.scrollIntoView = () => {}
    globalThis.ResizeObserver ??= class {
        observe() {}
        unobserve() {}
        disconnect() {}
    }
})

describe("CLI login page", () => {
    beforeEach(() => {
        vi.mocked(oapiClient.GET).mockReset()
        vi.mocked(oapiClient.POST).mockReset()
        toastError.mockReset()
    })

    it("approves the login for the picked project", async () => {
        mockLoad()
        vi.mocked(oapiClient.POST).mockResolvedValue({ response: { status: 204 } } as never)
        renderPage("/cli?code=BDFG-HJKL")

        expect(await screen.findByText("BDFG-HJKL")).toBeInTheDocument()
        await userEvent.click(screen.getByRole("button", { name: "Approve" }))

        expect(await screen.findByText("You can return to your terminal")).toBeInTheDocument()
        expect(oapiClient.POST).toHaveBeenCalledWith("/api/admin/cli-logins/{userCode}/approve", {
            params: { path: { userCode: "BDFG-HJKL" } },
            body: { project_id: "p1" },
        })
    })

    it("says so when the approval is refused", async () => {
        mockLoad()
        vi.mocked(oapiClient.POST).mockResolvedValue({
            error: { detail: "you do not have permission" },
            response: { status: 403 },
        } as never)
        renderPage("/cli?code=BDFG-HJKL")

        await userEvent.click(await screen.findByRole("button", { name: "Approve" }))

        await waitFor(() => expect(toastError).toHaveBeenCalledWith("you do not have permission"))
        expect(screen.getByText("BDFG-HJKL")).toBeInTheDocument()
    })

    it("declines without granting anything", async () => {
        mockLoad()
        vi.mocked(oapiClient.POST).mockResolvedValue({ response: { status: 204 } } as never)
        renderPage("/cli?code=BDFG-HJKL")

        await userEvent.click(await screen.findByRole("button", { name: "Decline" }))

        expect(await screen.findByText("Login declined")).toBeInTheDocument()
        expect(oapiClient.POST).toHaveBeenCalledWith("/api/admin/cli-logins/{userCode}/decline", {
            params: { path: { userCode: "BDFG-HJKL" } },
        })
    })

    it("offers every project, not only the first page", async () => {
        const page = (from: number, count: number) =>
            Array.from({ length: count }, (_, i) => ({
                id: `p${from + i}`,
                name: `Project ${from + i}`,
            }))
        mockLoad({
            projects: (offset) => ({
                results: offset === 0 ? page(0, 100) : page(100, 5),
                total: 105,
            }),
        })
        renderPage("/cli?code=BDFG-HJKL")

        await userEvent.click(await screen.findByRole("combobox"))
        expect(await screen.findByRole("option", { name: "Project 104" })).toBeInTheDocument()
    })

    it("lets an admin in several organizations pick another one's project", async () => {
        let active = "o1"
        mockLoad({
            organizations: () => [
                { id: "o1", name: "Acme Inc", role: "owner", is_active: active === "o1" },
                { id: "o2", name: "Globex", role: "admin", is_active: active === "o2" },
            ],
            projects: () =>
                active === "o1"
                    ? { results: [{ id: "p1", name: "Acme" }], total: 1 }
                    : { results: [{ id: "p2", name: "Globex Mail" }], total: 1 },
        })
        vi.mocked(oapiClient.POST).mockImplementation((async (
            path: string,
            init: { body: { organization_id: string } },
        ) => {
            if (path === "/api/admin/active-organization") {
                active = init.body.organization_id
            }
            return { response: { status: 204 } }
        }) as never)
        renderPage("/cli?code=BDFG-HJKL")

        const organization = await screen.findByRole("combobox", { name: "Organization" })
        expect(organization).toHaveTextContent("Acme Inc")
        await userEvent.click(organization)
        await userEvent.click(await screen.findByRole("option", { name: "Globex" }))

        await waitFor(() =>
            expect(screen.getByRole("combobox", { name: "Organization" })).toHaveTextContent(
                "Globex",
            ),
        )
        expect(oapiClient.POST).toHaveBeenCalledWith("/api/admin/active-organization", {
            body: { organization_id: "o2" },
        })
        expect(screen.getByRole("combobox", { name: "Project" })).toHaveTextContent("Globex Mail")
        expect(screen.getByText("BDFG-HJKL")).toBeInTheDocument()
    })

    it("offers a retry when the network fails", async () => {
        vi.mocked(oapiClient.GET).mockRejectedValue(new TypeError("Failed to fetch"))
        renderPage("/cli?code=BDFG-HJKL")

        expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument()
    })

    it("tells an expired or used code apart from a failure", async () => {
        mockLoad({ loginStatus: 404 })
        renderPage("/cli?code=BDFG-HJKL")

        expect(await screen.findByText("This code is no longer valid")).toBeInTheDocument()
    })

    it("asks for the code when the link had none", async () => {
        renderPage("/cli")

        await userEvent.type(screen.getByRole("textbox", { name: "Code" }), "bdfg-hjkl")
        mockLoad()
        await userEvent.click(screen.getByRole("button", { name: "Continue" }))

        expect(await screen.findByText("BDFG-HJKL")).toBeInTheDocument()
        expect(oapiClient.GET).toHaveBeenCalledWith("/api/admin/cli-logins/{userCode}", {
            params: { path: { userCode: "bdfg-hjkl" } },
        })
    })
})
