import Papa from "papaparse";
import { z } from "zod";
export function readLeads(text: string) {
  const rows = Papa.parse<string[]>(text, {
    skipEmptyLines: "greedy",
    delimitersToGuess: [",", ";", "\t"],
  }).data;
  const columns = rows[0]?.map((cell) => cell.trim().toLowerCase()) ?? [];
  const email = columns.indexOf("email"),
    name = columns.indexOf("name");
  const names: Record<string, string> = {};
  let duplicates = 0,
    invalid = 0;
  const validator = z.string().email().max(254);
  for (const row of rows.slice(email >= 0 ? 1 : 0)) {
    const cells =
      email >= 0
        ? [row[email] || ""]
        : row.flatMap((value) => value.trim().split(/[;\s,]+/));
    for (const cell of cells) {
      const address = cell.toLowerCase().trim();
      if (!validator.safeParse(address).success) {
        invalid++;
        continue;
      }
      if (Object.hasOwn(names, address)) {
        duplicates++;
        continue;
      }
      names[address] =
        row[name]
          ?.trim()
          .replace(/[\r\n]+/g, " ")
          .slice(0, 120) || "";
    }
  }
  return { names, duplicates, invalid };
}
