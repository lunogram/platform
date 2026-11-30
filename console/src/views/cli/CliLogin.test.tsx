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

function renderPage(url: string) {
    const router = createMemoryRouter([{ path: "/cli", element: <CliLogin /> }], {
        initialEntries: [url],
    })
    render(<RouterProvider router={router} />)
}

function mockLoad(loginStatus: number) {
    vi.mocked(oapiClient.GET).mockImplementation((async (path: string) => {
        if (path === "/api/admin/projects") {
            return {
                data: { results: [{ id: "p1", name: "Acme" }], total: 1 },
                response: { status: 200 },
            }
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
        mockLoad(200)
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
        mockLoad(200)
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
        mockLoad(200)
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
        vi.mocked(oapiClient.GET).mockImplementation((async (
            path: string,
            init: { params: { query?: { offset?: number } } },
        ) => {
            if (path === "/api/admin/projects") {
                const offset = init.params.query?.offset ?? 0
                const results = offset === 0 ? page(0, 100) : page(100, 5)
                return { data: { results, total: 105 }, response: { status: 200 } }
            }
            return { data: login, response: { status: 200 } }
        }) as never)
        renderPage("/cli?code=BDFG-HJKL")

        await userEvent.click(await screen.findByRole("combobox"))
        expect(await screen.findByRole("option", { name: "Project 104" })).toBeInTheDocument()
    })

    it("offers a retry when the network fails", async () => {
        vi.mocked(oapiClient.GET).mockRejectedValue(new TypeError("Failed to fetch"))
        renderPage("/cli?code=BDFG-HJKL")

        expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument()
    })

    it("tells an expired or used code apart from a failure", async () => {
        mockLoad(404)
        renderPage("/cli?code=BDFG-HJKL")

        expect(await screen.findByText("This code is no longer valid")).toBeInTheDocument()
    })

    it("asks for the code when the link had none", async () => {
        renderPage("/cli")

        await userEvent.type(screen.getByRole("textbox", { name: "Code" }), "bdfg-hjkl")
        mockLoad(200)
        await userEvent.click(screen.getByRole("button", { name: "Continue" }))

        expect(await screen.findByText("BDFG-HJKL")).toBeInTheDocument()
        expect(oapiClient.GET).toHaveBeenCalledWith("/api/admin/cli-logins/{userCode}", {
            params: { path: { userCode: "bdfg-hjkl" } },
        })
    })
})
