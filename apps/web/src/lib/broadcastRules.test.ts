import { describe, expect, it } from "vite-plus/test";
import { broadcastRules, maskBroadcastPlainText } from "./broadcastRules";

const found = (text: string) => Array.from(text.matchAll(broadcastRules), ([match]) => match);

// The native Mac app has the same rules and examples in ScreenMask.swift and ScreenMaskTests.swift.
describe("broadcast rules", () => {
  it.each([
    "AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG+bPxRfiCY",
    "SECRET_KEY=abcdef123456",
    "SECRET_KEY_BASE=abcdef123456",
    "API_KEY=abcdef123",
    "CLIENT_SECRET=abcdef123456",
    "PRIVATE_KEY=abcdef123456",
    "secretKey: abcdef123456",
    "PASSWD=longpassword",
    "DB_PASSWORD=p@ss&w0rd!",
    "password=p@ssw0rd99",
    "password: hunter!2long-tail",
    'password": "two words, really"',
    "password = 'it is #1!'",
    "PASSWORD=CorrectHorse",
    "password: CorrectHorse",
    "password: correcthorse",
    "password: Stringent",
    "password: string!9",
    "token = correct.horse",
    "password: abc",
    "token := abcdef123456",
    "password = passwordField.stringValue",
    "token = getToken(1234567)",
    "TOKEN=$OTHER_TOKEN",
  ])("hides the named secret %s", (text) => {
    expect(found(`before ${text} after`)).toEqual([text]);
  });

  it.each([
    ["DATABASE_URL=postgres://u:longpassword@db/x", "://u:longpassword@"],
    ["redis://:p!ss:w0rd@cache:6379", "://:p!ss:w0rd@"],
    ["git clone https://kim:abc@code.example.org/a.git", "://kim:abc@"],
  ])("hides the password in %s", (text, part) => {
    expect(found(text)).toHaveLength(1);
    expect(found(text)[0]?.startsWith(part)).toBe(true);
  });

  it.each([
    "src/Foo.swift:10:5: error: bad",
    "12:34:56: started",
    "at 12:34:56 done",
    'echo "$1" $2',
    "echo 1 $2",
    "map { $0 + $1 }",
    "f($1, $2)",
    "func f(token: String) {}",
    "let token: String?",
    "let secret: Optional<String>",
    "token: [String], id: Int",
    "token: string;",
    "token: string | null",
    "token?: string|undefined",
    "password: any)",
    "token = null",
    "let passwd: Bool",
    "if password == other",
    "use crate::db;",
    "std::add(a)",
    "::: note",
    "Version 1.2.3.4",
    "v1.2.3.4",
    "Chrome/120.0.0.0",
    "999.1.1.1",
    "maxTokens: 200000",
    "http://localhost:3000/a@b",
  ])("leaves ordinary code readable: %s", (text) => {
    expect(found(text)).toEqual([]);
  });

  it("still hides the other forms", () => {
    expect(found("demo@example.org at 192.0.2.1 with sk-ant-api03-fakeSecret")).toHaveLength(3);
    expect(found("fe80::1 and 2001:db8:0:0:0:0:0:1")).toEqual(["fe80::1", "2001:db8:0:0:0:0:0:1"]);
    expect(found("Authorization: Bearer abc.def-ghi")).toEqual(["Bearer abc.def-ghi"]);
    expect(found("it costs $5 a month, $12, US$7 or $3.20")).toEqual([
      "$5",
      "$12",
      "US$7",
      "$3.20",
    ]);
    expect(found("$12.50 or 8.00 USD")).toEqual(["$12.50", "8.00 USD"]);
    expect(found("a4:83:e7:12:34:56")).toEqual(["a4:83:e7:12:34:56"]);
    expect(found("ping ::1 and host/192.0.2.1:80")).toEqual(["::1", "192.0.2.1"]);
  });

  it.each([
    ["Connected to ::dead", "Connected to •••"],
    ["Authorization: Bearer authExample123", "Authorization: •••"],
  ])("hides private text in %s", (text, masked) => {
    expect(maskBroadcastPlainText(text)).toBe(masked);
  });

  it("replaces what it finds in plain text", () => {
    expect(maskBroadcastPlainText("Mail kim@example.org from 192.0.2.1")).toBe("Mail ••• from •••");
    expect(maskBroadcastPlainText("Nothing here")).toBe("Nothing here");
  });
});
