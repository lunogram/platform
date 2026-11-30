import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { createMemoryRouter, RouterProvider } from "react-router"
import { describe, expect, it, vi } from "vitest"
import ErrorPage from "./ErrorPage"

describe("error page", () => {
    it("loads the page again on retry after its loader failed", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {})
        const loader = vi
            .fn()
            .mockRejectedValueOnce(new Error("network down"))
            .mockResolvedValue(null)
        const router = createMemoryRouter(
            [{ path: "/", loader, element: <p>campaign page</p>, errorElement: <ErrorPage /> }],
            { initialEntries: ["/"] },
        )
        render(<RouterProvider router={router} />)

        await userEvent.click(await screen.findByRole("button", { name: "Retry" }))

        expect(await screen.findByText("campaign page")).toBeTruthy()
    })
})
