import { deepStrictEqual, ok, strictEqual } from "node:assert";
import React from "react";
import { compile, createTranslator, renderTemplate } from "./compiler.ts";

const props = {
  user: { email: "jane@example.com", data: { first_name: "Jane", age: 42, vip: true, none: null } },
  tags: ["a", "b"],
  campaign: { title: "Spring" },
  now: "2026-01-02T03:04:05Z",
  locale: "en",
};

const messages = {
  subject: "Welcome, {user.data.first_name}",
  stats: "{user.data.age} / {user.data.vip} / [{user.data.none}] / [{user.data.missing}] / [{campaign.title.length}]",
  manage: "Manage {url} or {other}.",
  literal: "{ user } {1abc} {}",
  plain: "Hello",
  event: { subject: "Welcome to {campaign.title}", cta: { label: "Open" } },
};

Deno.test("t fills placeholders from props", () => {
  const t = createTranslator(messages, props);
  strictEqual(t("subject"), "Welcome, Jane");
  strictEqual(t("stats"), "42 / true / [] / [] / []");
  strictEqual(t("literal"), "{ user } {1abc} {}");
  strictEqual(t("plain"), "Hello");
});

Deno.test("t walks nested groups", () => {
  const t = createTranslator(messages, props);
  strictEqual(t("event.subject"), "Welcome to Spring");
  strictEqual(t("event.cta.label"), "Open");
  strictEqual(t("event"), "event");
  strictEqual(t("event.cta"), "event.cta");
  strictEqual(t("event.missing"), "event.missing");
  strictEqual(t("plain.length"), "plain.length");
});

Deno.test("t prefers vars over props", () => {
  const t = createTranslator(messages, props);
  strictEqual(t("subject", { "user.data.first_name": "Joe" }), "Welcome, Joe");
  strictEqual(t("manage", { url: "here", other: 3 }), "Manage here or 3.");
  strictEqual(t("manage", { url: null }), "Manage  or .");
});

Deno.test("t renders arrays and plain objects as empty", () => {
  const t = createTranslator(messages, props);
  strictEqual(t("manage", { url: { a: 1 }, other: [1, 2] }), "Manage  or .");
  strictEqual(t("manage", { url: Object.create(null), other: [] }), "Manage  or .");
  strictEqual(createTranslator({ m: "[{user.data}] [{tags}] [{user}]" }, props)("m"), "[] [] []");

  // Other objects keep their text.
  const when = new Date(Date.UTC(2026, 0, 2, 3, 4, 5));
  strictEqual(t("manage", { url: when, other: new URL("https://example.com/p") }), `Manage ${String(when)} or https://example.com/p.`);
});

Deno.test("t returns the key when missing", () => {
  const t = createTranslator(messages, props);
  strictEqual(t("nope"), "nope");
  strictEqual(t("toString"), "toString");
  strictEqual(createTranslator({}, props)("subject"), "subject");
});

Deno.test("t returns parts with keyed elements", () => {
  const t = createTranslator(messages, props);
  const link = React.createElement("a", { href: "https://example.com" }, "here");
  const parts = t("manage", { url: link, other: "there" });

  ok(Array.isArray(parts));
  strictEqual(parts.length, 3);
  strictEqual(parts[0], "Manage ");
  ok(React.isValidElement(parts[1]));
  strictEqual((parts[1] as React.ReactElement).key, "1");
  deepStrictEqual((parts[1] as React.ReactElement).props, link.props);
  strictEqual(parts[2], " or there.");
});

Deno.test("renderTemplate passes t, messages and locale", async () => {
  const source = `
import { Html, Link, Text } from "@react-email/components";

export default function Email({ t, locale, messages }) {
  return (
    <Html lang={locale}>
      <Text>{t("subject")}</Text>
      <Text>{t("event.subject")}</Text>
      <Text>{t("manage", { url: <Link href="https://example.com/p">preferences</Link>, other: Object.keys(messages).length })}</Text>
      <Text>{t("absent")}</Text>
    </Html>
  );
}
`;

  const { html } = await renderTemplate(compile(source), { ...props, messages });
  ok(html.includes('lang="en"'), html);
  ok(html.includes("Welcome, Jane"), html);
  ok(html.includes("Welcome to Spring"), html);
  ok(html.includes('Manage <a href="https://example.com/p"'), html);
  ok(html.includes("preferences</a> or 6."), html);
  ok(html.includes("absent"), html);

  // Props without messages still get a working t.
  const bare = await renderTemplate(compile(source), props);
  ok(bare.html.includes("subject"), bare.html);
});
