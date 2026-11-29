import { DevTools } from "@effect/ui-devtools";
import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer } from "effect";
import { App } from "./App.ts";
import "./styles.css";

const root = document.getElementById("app");
if (root === null) throw new Error("missing #app");

const showDevtools = new URLSearchParams(location.search).get("devtools") === "1";

const Main = BrowserHost.mount(App, {}, root).pipe(
  Layer.provide(showDevtools ? DevTools.layer({ position: "BottomRight" }) : Layer.empty),
);

Layer.launch(Main).pipe(Effect.runFork);
