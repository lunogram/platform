import { afterEach, describe, expect, it, vi } from "vitest"
import api, { client } from "./api"

describe("api.campaigns.templates.update", () => {
    afterEach(() => vi.restoreAllMocks())

    function patchBody() {
        return vi.mocked(client.patch).mock.calls[0][1]
    }

    // The server ignores a null sender; clearing only works with the nil UUID.
    it("sends a cleared sender as the nil UUID", async () => {
        vi.spyOn(client, "patch").mockResolvedValue({ data: {} })

        await api.campaigns.templates.update("p1", "c1", "t1", {
            data: { body: "Hi" },
            sender_identity_id: null,
        })

        expect(patchBody()).toEqual({
            data: { body: "Hi" },
            sender_identity_id: "00000000-0000-0000-0000-000000000000",
        })
    })

    it("leaves the sender out when it isn't changed", async () => {
        vi.spyOn(client, "patch").mockResolvedValue({ data: {} })

        await api.campaigns.templates.update("p1", "c1", "t1", { data: { body: "Hi" } })

        expect(patchBody()).toEqual({ data: { body: "Hi" } })
    })
})
