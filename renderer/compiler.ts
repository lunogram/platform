import { transform } from "sucrase";
import React from "react";
import { jsx, jsxs, Fragment } from "react/jsx-runtime";
import { render } from "@react-email/render";
import * as ReactEmailComponents from "@react-email/components";

/**
 * The scope available to user templates at runtime.
 * Includes JSX runtime functions and all @react-email/components exports.
 */
const REACT_EMAIL_SCOPE: Record<string, unknown> = {
  _jsx: jsx,
  _jsxs: jsxs,
  _Fragment: Fragment,
  React,
  ...ReactEmailComponents,
};

/**
 * Transpile and compile a React Email JSX source string into executable JS.
 *
 * The compiled output is a self-contained function body that:
 * 1. Receives the react-email scope + any tailwind config bindings as arguments
 * 2. Returns the default-exported React component
 *
 * The compiled string is stored and reused at render time with different props.
 */
export function compile(source: string): string {
  const transformed = transform(source, {
    transforms: ["jsx", "typescript"],
    jsxRuntime: "automatic",
    jsxImportSource: "react",
    production: true,
  });

  let code = transformed.code;

  // Detect tailwind.config imports before stripping
  const tailwindConfigBindings: string[] = [];
  const tailwindImportRe =
    /^import\s+(\w+)\s+from\s+['"].*tailwind\.config(?:\.ts|\.js|\.mjs)?['"];?\s*$/gm;
  let match: RegExpExecArray | null;
  while ((match = tailwindImportRe.exec(code)) !== null) {
    tailwindConfigBindings.push(match[1]);
  }

  // Strip import statements
  code = code.replace(
    /^import\s+[\s\S]*?from\s+['"].*?['"];?\s*$/gm,
    ""
  );
  code = code.replace(/^import\s+['"].*?['"];?\s*$/gm, "");

  // Replace default export with variable assignment
  code = code.replace(/export\s+default\s+/, "var __Component__ = ");

  // Remove named exports
  code = code.replace(
    /export\s+(?:const|let|var|function|class)\s+/g,
    "var "
  );

  // Return the compiled code with metadata about tailwind config bindings
  return JSON.stringify({
    code,
    tailwindConfigBindings,
  });
}

/**
 * Render a pre-compiled template with the given props.
 *
 * The compiledBundle is the JSON string returned by compile().
 * Props are passed to the component as its single argument.
 */
export async function renderTemplate(
  compiledBundle: string,
  props: Record<string, unknown>
): Promise<{ html: string; plainText: string }> {
  const { code, tailwindConfigBindings } = JSON.parse(compiledBundle);

  const scope: Record<string, unknown> = {
    ...REACT_EMAIL_SCOPE,
  };

  // Inject default tailwind config for any detected bindings
  if (tailwindConfigBindings.length > 0) {
    const defaultConfig = {
      presets: [ReactEmailComponents.pixelBasedPreset],
    };
    for (const binding of tailwindConfigBindings) {
      scope[binding] = defaultConfig;
    }
  }

  const scopeKeys = Object.keys(scope);
  const scopeValues = scopeKeys.map((k) => scope[k]);

  // Execute the compiled code to get the component constructor
  const fn = new Function(
    ...scopeKeys,
    `${code}\nreturn typeof __Component__ !== 'undefined' ? __Component__ : null;`
  );
  const Component = fn(...scopeValues) as React.ComponentType<
    Record<string, unknown>
  > | null;

  if (!Component) {
    throw new Error(
      "No default export found in compiled template."
    );
  }

  // Render with props. Templates translate with t(key, vars), built from the
  // resolved messages, nested in groups, the backend sends with the props.
  const messages = isRecord(props.messages) ? props.messages : {};
  const element = React.createElement(Component, {
    ...props,
    messages,
    t: createTranslator(messages, props),
  });
  const html = await render(element);
  const plainText = await render(element, { plainText: true });

  return { html, plainText };
}

/** Matches `{path}` placeholders; identical to the backend's pattern. */
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)\}/g;

/**
 * Translates a message key. Returns a string, or an array of strings and
 * React elements when a placeholder is filled with an element.
 */
export type Translate = (
  key: string,
  vars?: Record<string, unknown>,
) => string | Array<string | React.ReactElement>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Looks up a dot-separated path through plain objects; else undefined. */
function lookupPath(context: Record<string, unknown>, path: string): unknown {
  let current: unknown = context;
  for (const segment of path.split(".")) {
    if (!isRecord(current) || !Object.hasOwn(current, segment)) {
      return undefined;
    }
    current = current[segment];
  }
  return current;
}

/**
 * Builds t(key, vars) for a template. messages holds the resolved strings
 * nested in groups and key is a dot-separated path into them
 * (`t("event.subject")`); a missing path, or one that ends at a group,
 * returns the key itself. Each `{path}` placeholder takes vars[path] when
 * path is an own key of vars, else the dot-separated path looked up in
 * props. A React element becomes a part of the result; null, missing,
 * array and plain object values become "", as in the backend; any other
 * value (a Date, say) becomes String(value).
 */
export function createTranslator(
  messages: Record<string, unknown>,
  props: Record<string, unknown>,
): Translate {
  return (key, vars) => {
    const message = lookupPath(messages, key);
    if (typeof message !== "string") {
      return key;
    }

    const parts: Array<string | React.ReactElement> = [];
    let text = "";
    let last = 0;
    let hasElement = false;

    for (const match of message.matchAll(PLACEHOLDER)) {
      text += message.slice(last, match.index);
      last = match.index + match[0].length;

      const name = match[1];
      const value = vars && Object.hasOwn(vars, name)
        ? vars[name]
        : lookupPath(props, name);

      if (React.isValidElement(value)) {
        if (text) parts.push(text);
        text = "";
        parts.push(React.cloneElement(value, { key: String(parts.length) }));
        hasElement = true;
      } else {
        text += placeholderText(value);
      }
    }
    text += message.slice(last);

    if (!hasElement) {
      return text;
    }
    if (text) parts.push(text);
    return parts;
  };
}

/** The text of a placeholder value: arrays and plain objects have none. */
function placeholderText(value: unknown): string {
  if (value === null || value === undefined || Array.isArray(value)) return "";
  if (typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) return "";
  }
  return String(value);
}
