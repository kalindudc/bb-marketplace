import { isValidElement, type ReactNode } from "react";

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
