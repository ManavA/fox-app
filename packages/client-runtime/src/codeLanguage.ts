const LANGUAGE_SIGNS: ReadonlyArray<readonly [language: string, pattern: RegExp]> = [
  ["diff", /^(?:diff --git |@@ -\d+(?:,\d+)? \+\d+)/m],
  ["xml", /^<\?xml\s/],
  [
    "html",
    /^(?:<!doctype html\b|<[a-z][\w-]*(?:\s+[\w:-]+(?:=["'][^"'<>]*["'])?)*\s*\/>|<([a-z][\w-]*)(?:\s+[^<>]*)?>[\s\S]*<\/\1\s*>)/i,
  ],
  [
    "powershell",
    /^(?:PS>\s*|(?:Get|Set|New|Remove|Select|Invoke|Write|Import|ConvertTo)-[A-Z][A-Za-z]+(?:\s|$))/,
  ],
  ["markdown", /^#{1,6} [^\n]+\n[\s\S]*?(?:^[-*+] |^\d+\. |^#{1,6} |^```)/m],
  [
    "kotlin",
    /^\s*(?:(?:suspend )?fun \w+\([^\n]*\)(?:\s*:\s*[^\n{]+)?\s*\{|(?:data|sealed) class \w+\()/m,
  ],
  ["java", /^\s*(?:public (?:final )?class \w+|import java\.)/m],
  ["fish", /^#![^\r\n]*\bfish(?:\s|$)/u],
  ["bash", /^#!.*\b(?:ba|z)?sh\b/],
  ["python", /^#!.*\bpython|^(?:def \w+\(.*\).*:|class \w+.*:|from [\w.]+ import |@\w+$)/m],
  [
    "swift",
    /^\s*(?:import (?:SwiftUI|UIKit|Foundation)\b|(?:struct|class) \w+: \w+ \{|func \w+\(.*\) (?:-> .+ )?\{)/m,
  ],
  ["rust", /^\s*(?:pub )?(?:fn \w+.*\{|impl\b.*\{|use \w+(?:::\w+)+|let mut )/m],
  ["go", /^(?:package \w+$|func (?:\(.+\) )?\w+\(.*\{)/m],
  ["sql", /^\s*(?:select\b[\s\S]+\bfrom\b|insert into\b|create table\b|update \w+ set\b)/i],
  [
    "typescript",
    /^\s*(?:(?:export |default |async )*(?:const|let|function|interface|type) [\w${[].*(?:[={(]|=>)|import .+ from ["']|\} from ["'])/m,
  ],
  [
    "bash",
    /^(?:\$\s+\S|(?:git (?:status|diff|log|show|add|commit|switch|fetch|push|pull|branch|restore)|(?:sudo|curl|ls|cat|mkdir|docker|brew|cargo|grep|rg|find|sed|awk|jq|head|tail|python3?|node)\s+(?:--?\w|[.~]?\/)|(?:npx|npm|pnpm|yarn|bun)\s+(?:run|test|install|build|exec)|export \w+=)\b)|^(?:find|cat|ls|cd)\s+\.(?:\s|$)/,
  ],
];

/** The language of a fence that names none, when its text leaves little doubt. */
export function guessFenceLanguage(code: string): string | null {
  const text = code.slice(0, 4_000).trim();
  if (/^[{[]/.test(text) && code.length <= 100_000) {
    try {
      JSON.parse(code);
      return "json";
    } catch {}
  }
  return LANGUAGE_SIGNS.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}
