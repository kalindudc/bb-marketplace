import { isValidElement, type ReactNode } from "react";
import { expectPlainWords } from "../fixtures/plain-words.ts";

type PublicProps = { children?: ReactNode; hidden?: boolean; open?: boolean; "data-source"?: string;
  "aria-hidden"?: boolean | string; "aria-label"?: string; title?: string };

export function expectPublicMarkup(node: ReactNode) {
  function publicText(value: ReactNode): string[] {
    if (Array.isArray(value)) return value.flatMap(publicText);
    if (typeof value === "string" || typeof value === "number") return [String(value)];
    if (!isValidElement<PublicProps>(value)) return [];
    const { props, type } = value;
    if (typeof type === "function") return publicText((type as (p: PublicProps) => ReactNode)(props));
    if (props.hidden || props["aria-hidden"] === true || props["aria-hidden"] === "true" || props["data-source"] === "true") return [];
    const children = type === "details" && !props.open
      ? (Array.isArray(props.children) ? props.children : [props.children]).filter(child => isValidElement(child) && child.type === "summary")
      : props.children;
    return [...[props["aria-label"], props.title].filter((text): text is string => !!text), ...publicText(children)];
  }
  expectPlainWords(publicText(node));
}

type FixtureField = { tag: string; props: Record<string, unknown>; name: string };
const fieldTags = new Set(["article", "aside", "blockquote", "button", "dd", "div", "dt", "fieldset", "h1", "h2", "h3", "h4", "h5", "h6", "label", "legend", "li", "option", "p", "section", "summary", "td", "th"]);
const notation = {
  "internal identifier": /\b(?:(?:qst|thr)_[\w-]+|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?:\s+v\d+)?)\b/i,
  "JSON data": /\{\s*"[^"\n]+"\s*:/,
  "key=value telemetry": /(?:^|[\s|,;])[\w.-]+=(?=\S)/,
  "directive": /(?:^|\s)(?:::?[a-z][a-z-]+\s*\{|raven@tavern\b)|\[\[tavern[-:]|\banswer\s+[\da-f-]{36}\s+v\d+:/im,
};

export function assertPlainWords(node: ReactNode, exceptField: (field: FixtureField) => boolean = () => false): void {
  const leaks: string[] = [];
  const check = (field: FixtureField, value: string) => {
    if (exceptField(field)) return;
    for (const [kind, pattern] of Object.entries(notation)) {
      const match = value.match(pattern);
      if (match) leaks.push(`${field.tag} ${field.name}: ${kind} (${match[0].trim()})`);
    }
  };
  function scan(value: ReactNode): string {
    if (Array.isArray(value)) return value.map(scan).join("");
    if (typeof value === "string" || typeof value === "number") return String(value);
    if (!isValidElement<Record<string, unknown> & { children?: ReactNode }>(value)) return "";
    const { type, props } = value;
    if (typeof type === "function") return scan((type as (input: typeof props) => ReactNode)(props));
    if (typeof type !== "string") return scan(props.children);
    if (props.hidden || ["script", "style", "template"].includes(type)) return "";
    for (const name of ["aria-label", "aria-description", "title", "alt", "placeholder"]) {
      if (typeof props[name] === "string") check({ tag: type, props, name }, props[name]);
    }
    const field = { tag: type, props, name: "text" };
    if (type === "textarea" || exceptField(field)) return "";
    const children = type === "details" && !props.open
      ? (Array.isArray(props.children) ? props.children.flat(Infinity) : [props.children])
        .find(child => isValidElement(child) && child.type === "summary") : props.children;
    const copy = scan(children);
    if (fieldTags.has(type) || props.role === "status" || props.role === "alert" || props["aria-live"]) {
      check(field, copy);
      return "\n";
    }
    return copy;
  }
  check({ tag: "fixture", props: {}, name: "text" }, scan(node));
  if (leaks.length) throw new Error(`Use plain words in rendered copy:\n${leaks.join("\n")}`);
}

export function renderToStaticMarkup(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(renderToStaticMarkup).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (!isValidElement<{ children?: ReactNode }>(node)) return "";
  if (typeof node.type === "function") {
    const { type, props } = node;
    return renderToStaticMarkup((type as (value: typeof props) => ReactNode)(props));
  }
  const children = renderToStaticMarkup(node.props.children);
  if (typeof node.type !== "string") return children;
  const attributes = Object.entries(node.props).flatMap(([key, value]) => typeof value === "string" && key !== "children"
    ? [` ${key === "className" ? "class" : key}="${value}"`] : []).join("");
  return `<${node.type}${attributes}>${children}</${node.type}>`;
}
