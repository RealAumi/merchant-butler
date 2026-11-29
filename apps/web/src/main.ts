import { DevTools } from "@effect/ui-devtools";
import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer } from "effect";
import { App } from "./App.ts";
import "./styles.css";

function applyShellSize(): void {
  const viewport = window.visualViewport;
  const height = Math.round(viewport?.height ?? window.innerHeight);
  const width = Math.round(viewport?.width ?? window.innerWidth);
  const top = Math.round(viewport?.offsetTop ?? 0);
  const left = Math.round(viewport?.offsetLeft ?? 0);
  const root = document.documentElement;
  root.style.setProperty("--shell-h", `${height}px`);
  root.style.setProperty("--shell-w", `${width}px`);
  root.style.setProperty("--shell-top", `${top}px`);
  root.style.setProperty("--shell-left", `${left}px`);
  root.style.height = `${height}px`;
  document.body.style.height = `${height}px`;
  document.body.style.background = getComputedStyle(root).getPropertyValue("--bg") || "#f3f4f8";
  const app = document.getElementById("app");
  if (app) {
    app.style.top = `${top}px`;
    app.style.left = `${left}px`;
    app.style.width = `${width}px`;
    app.style.height = `${height}px`;
  }
}

applyShellSize();
window.addEventListener("resize", applyShellSize);
window.addEventListener("orientationchange", applyShellSize);
document.addEventListener("fullscreenchange", applyShellSize);
window.visualViewport?.addEventListener("resize", applyShellSize);
window.visualViewport?.addEventListener("scroll", applyShellSize);

const root = document.getElementById("app");
if (root === null) throw new Error("missing #app");

const showDevtools = new URLSearchParams(location.search).get("devtools") === "1";

const Main = BrowserHost.mount(App, {}, root).pipe(
  Layer.provide(showDevtools ? DevTools.layer({ position: "BottomRight" }) : Layer.empty),
);

Layer.launch(Main).pipe(Effect.runFork);
