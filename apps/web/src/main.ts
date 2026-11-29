import { DevTools } from "@effect/ui-devtools";
import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer } from "effect";
import { App } from "./App.ts";

const root = document.getElementById("app");
if (root === null) throw new Error("missing #app");

const Main = BrowserHost.mount(App, {}, root).pipe(
  Layer.provide(import.meta.env.DEV ? DevTools.layer({ position: "BottomRight" }) : Layer.empty),
);

Layer.launch(Main).pipe(Effect.runFork);
