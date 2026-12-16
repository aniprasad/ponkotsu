#!/usr/bin/env node
/*
 * Drives the running app's pages over the Chrome DevTools Protocol (see docs/testing.md). Start Ponkotsu with
 * WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222, then:
 *
 *   node tools/cdp.mjs targets               list the pages
 *   node tools/cdp.mjs eval "<expression>"   evaluate in the overlay page (awaits promises) and print the JSON
 *   node tools/cdp.mjs logs [ms]             console messages and errors since the page loaded, plus any in the
 *                                            next ms (default 1000)
 *   node tools/cdp.mjs shot <file.png>       screenshot of the overlay page
 *
 * --settings targets the settings window instead. CDP_PORT changes the port, and CDP_MATCH (a regular expression
 * for the page's URL) points it at another page.
 */
import { writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const settings = args.includes("--settings");
const [command, arg] = args.filter((a) => a !== "--settings");
const port = process.env.CDP_PORT ?? "9222";
// The app's pages: dev builds serve them from localhost:1420, release builds from tauri.localhost.
const origin = new RegExp(process.env.CDP_MATCH ?? "^http://(localhost:1420|tauri\\.localhost)/");
const pages = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((t) => t.type === "page");
if (command === "targets") {
  for (const t of pages) console.log(`${t.title}  ${t.url}`);
  process.exit(0);
}
const page = pages.find((t) => origin.test(t.url) && t.url.includes("settings.html") === settings);
if (!page) {
  console.error(`no ${settings ? "settings" : "overlay"} page; pages: ${pages.map((t) => t.url).join(", ") || "none"}`);
  process.exit(2);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve, { once: true });
  ws.addEventListener("error", reject, { once: true });
});
let lastId = 0;
const pending = new Map();
const events = [];
ws.addEventListener("message", ({ data }) => {
  const message = JSON.parse(data);
  if (pending.has(message.id)) {
    pending.get(message.id)(message);
    pending.delete(message.id);
  } else if (message.method) events.push(message);
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    pending.set(++lastId, resolve);
    ws.send(JSON.stringify({ id: lastId, method, params }));
  });

if (command === "eval") {
  const { result } = await send("Runtime.evaluate", { expression: arg, awaitPromise: true, returnByValue: true });
  console.log(JSON.stringify(result.exceptionDetails ?? result.result.value, null, 1));
} else if (command === "logs") {
  // Enabling these domains replays what was logged before, then reports new entries as they come.
  await send("Runtime.enable");
  await send("Log.enable");
  await new Promise((resolve) => setTimeout(resolve, Number(arg ?? 1000)));
  for (const { method, params } of events) {
    if (method === "Runtime.consoleAPICalled") {
      console.log(`console.${params.type}: ${params.args.map((a) => a.value ?? a.description).join(" ")}`);
    } else if (method === "Runtime.exceptionThrown") {
      console.log(`exception: ${params.exceptionDetails.exception?.description ?? params.exceptionDetails.text}`);
    } else if (method === "Log.entryAdded") console.log(`log.${params.entry.level}: ${params.entry.text}`);
  }
  console.log(`(${events.filter((e) => e.method !== "Runtime.executionContextCreated").length} entries)`);
} else if (command === "shot") {
  const { result } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(arg, Buffer.from(result.data, "base64"));
  console.log(`saved ${arg}`);
} else {
  console.error("usage: node tools/cdp.mjs targets | eval <expression> | logs [ms] | shot <file.png> [--settings]");
  process.exitCode = 2;
}
ws.close();
