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
