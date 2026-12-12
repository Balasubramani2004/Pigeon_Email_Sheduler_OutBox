export function personalize(text: string, name?: string | null) {
  return name == null
    ? text
    : text.replaceAll("{{name}}", () => name.trim() || "there");
}
